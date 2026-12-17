import { CurrencyPipe, DatePipe } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from "@angular/core";
import {
  NexaApiError, NexaCommandRetryStore, NexaPaymentCommandsApi,
  type BankTransferReview, type PaymentHistoryPageResponse, type PaymentHistoryResponse,
} from "@nexa/api";
import { firstValueFrom } from "rxjs";
import { NexaButton, NexaStatusChip, NexaSurface } from "nexa-ui";
import { canAccessPlatformFeature, PLATFORM_ACCESS_RULES } from "../../../core/platform-access-policy";
import { PlatformSessionStore, type PlatformSessionLease } from "../../tenant-access-governance/application/public-api";

type TransferStatus = "PROCESSING" | "FAILED" | "SUCCEEDED";
interface TransferList {
  readonly lease: PlatformSessionLease;
  readonly status: TransferStatus;
  readonly page: PaymentHistoryPageResponse | null;
}

@Component({
  selector: "platform-bank-transfers-page",
  imports: [CurrencyPipe, DatePipe, NexaButton, NexaStatusChip, NexaSurface],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./platform-bank-transfers-page.component.html",
  styleUrl: "./platform-bank-transfers-page.component.scss",
})
export class PlatformBankTransfersPageComponent {
  private readonly sessions = inject(PlatformSessionStore);
  private readonly api = inject(NexaPaymentCommandsApi);
  private readonly retryStore = inject(NexaCommandRetryStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly snapshot = signal<TransferList | null>(null);
  private requestRevision = 0;

  protected readonly status = signal<TransferStatus>("PROCESSING");
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal("");
  protected readonly feedback = signal("");
  protected readonly selected = signal<{ payment: PaymentHistoryResponse; action: BankTransferReview["action"] } | null>(null);
  protected readonly reason = signal("");
  protected readonly list = computed(() => {
    const list = this.snapshot();
    return list && this.sessions.isSessionLeaseCurrent(list.lease) ? list : null;
  });
  protected readonly filters = [
    { value: "PROCESSING", label: "Pending review" },
    { value: "FAILED", label: "Rejected" },
    { value: "SUCCEEDED", label: "Confirmed" },
  ] as const;

  constructor() {
    effect(() => {
      const lease = this.authorizedLease();
      const epoch = lease?.epoch;
      untracked(() => {
        if (epoch !== undefined && this.snapshot()?.lease.epoch === epoch) return;
        this.requestRevision += 1;
        this.snapshot.set(null);
        this.selected.set(null);
        this.reason.set("");
        this.loading.set(false);
        this.saving.set(false);
        this.error.set("");
        this.feedback.set("");
        if (lease) void this.load(0);
      });
    });
  }

  protected selectFilter(status: TransferStatus): void {
    this.status.set(status);
    this.feedback.set("");
    void this.load(0);
  }

  protected async load(page: number): Promise<void> {
    const lease = this.authorizedLease();
    if (!lease || this.saving()) return;
    const status = this.status();
    const revision = ++this.requestRevision;
    const current = this.list();
    this.snapshot.set({ lease, status, page: current?.status === status ? current.page : null });
    this.selected.set(null);
    this.reason.set("");
    this.error.set("");
    this.loading.set(true);
    try {
      const result = await firstValueFrom(this.api.listBankTransfers(status, page));
      if (!this.isCurrent(lease, revision)) return;
      if (page > 0 && result.items.length === 0) {
        await this.load(Math.min(page - 1, Math.max(0, Math.ceil(result.total / result.size) - 1)));
        return;
      }
      this.snapshot.set({ lease, status, page: result });
    } catch (error) {
      if (!this.isCurrent(lease, revision)) return;
      if (this.handleAccessError(error, lease)) {
        this.snapshot.set({ lease, status, page: null });
      }
      this.error.set("Transfers could not be loaded. Refresh to try again.");
    } finally {
      if (this.isCurrent(lease, revision)) this.loading.set(false);
    }
  }

  protected select(payment: PaymentHistoryResponse, action: BankTransferReview["action"]): void {
    this.reason.set("");
    this.error.set("");
    this.feedback.set("");
    this.selected.set({ payment, action });
  }

  protected async confirm(): Promise<void> {
    const list = this.list();
    const selected = this.selected();
    const lease = this.authorizedLease();
    if (!list || !selected || !lease || list.lease.epoch !== lease.epoch || this.saving() || this.loading()) return;
    const reason = this.reason().trim();
    if (selected.action === "reject" && !reason) {
      this.error.set("Enter the reason for rejecting this transfer.");
      return;
    }
    const review: BankTransferReview = selected.action === "reject"
      ? { action: "reject", reason }
      : { action: selected.action };
    this.error.set("");
    this.saving.set(true);
    let resolved = false;
    try {
      const fingerprint = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(review)));
      if (this.destroyRef.destroyed || !this.sessions.isSessionLeaseCurrent(lease)) return;
      const digest = Array.from(new Uint8Array(fingerprint), (value) => value.toString(16).padStart(2, "0")).join("");
      const { userId, tenantId, workspaceId, membershipId } = lease.scope;
      const retrySlot = `nexa:platform:bank-transfer:${[
        userId, tenantId, workspaceId, membershipId, selected.payment.id, digest,
      ].map(encodeURIComponent).join(":")}`;
      const retryKey = this.retryStore.read(retrySlot) ?? crypto.randomUUID();
      this.retryStore.write(retrySlot, retryKey);
      const result = await firstValueFrom(this.api.reviewBankTransfer(selected.payment.id, review, retryKey));
      const expectedStatus = review.action === "reject" ? "FAILED" : "SUCCEEDED";
      if (result.id !== selected.payment.id || result.status !== expectedStatus) {
        throw new Error("Unexpected payment review response");
      }
      this.retryStore.remove(retrySlot);
      if (this.destroyRef.destroyed || !this.sessions.isSessionLeaseCurrent(lease)) return;
      this.feedback.set(expectedStatus === "SUCCEEDED" ? "Transfer confirmed by the server." : "Transfer rejected by the server.");
      resolved = true;
    } catch (error) {
      if (this.destroyRef.destroyed || !this.sessions.isSessionLeaseCurrent(lease)) return;
      if (this.handleAccessError(error, lease)) {
        this.snapshot.set({ ...list, page: null });
        this.selected.set(null);
      }
      this.error.set("The review could not be confirmed. Refresh its status or retry the same decision.");
    } finally {
      if (!this.destroyRef.destroyed && this.sessions.isSessionLeaseCurrent(lease)) this.saving.set(false);
    }
    if (resolved) await this.load(list.page?.page ?? 0);
  }

  private authorizedLease(): PlatformSessionLease | null {
    const state = this.sessions.state();
    return state.status === "authenticated" && canAccessPlatformFeature(state.session, PLATFORM_ACCESS_RULES.bankTransferReview)
      ? this.sessions.captureSessionLease()
      : null;
  }

  private isCurrent(lease: PlatformSessionLease, revision: number): boolean {
    return !this.destroyRef.destroyed && revision === this.requestRevision && this.sessions.isSessionLeaseCurrent(lease);
  }

  private handleAccessError(error: unknown, lease: PlatformSessionLease): boolean {
    if (!(error instanceof NexaApiError)) return false;
    if (error.kind === "unauthenticated") this.sessions.expireSessionIfCurrent(lease);
    if (error.problem?.code === "ACCESS_CONTEXT_INVALID") this.sessions.invalidateContextIfCurrent(lease);
    return error.kind === "unauthenticated" || error.kind === "forbidden";
  }
}
