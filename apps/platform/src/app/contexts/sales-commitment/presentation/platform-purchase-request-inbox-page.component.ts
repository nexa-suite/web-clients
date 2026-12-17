import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from "@angular/core";
import { RouterLink } from "@angular/router";
import { NexaApiError, NexaSalesCommitmentApi } from "@nexa/api";
import type { PurchaseRequestPage, PurchaseRequestSummary } from "@nexa/api";
import { NexaButton, NexaLoadingSkeleton, NexaStatusChip, NexaSurface, type NexaStatusTone } from "nexa-ui";
import { firstValueFrom } from "rxjs";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";

type InboxState =
  | { readonly status: "loading"; readonly requests: null; readonly page: null; readonly totalPages: 0; readonly message: null }
  | { readonly status: "ready"; readonly requests: readonly PurchaseRequestSummary[]; readonly page: number; readonly totalPages: number; readonly message: null }
  | { readonly status: "error"; readonly requests: null; readonly page: null; readonly totalPages: 0; readonly message: string };

type PlatformLease = NonNullable<ReturnType<PlatformSessionStore["captureSessionLease"]>>;
const LOADING_STATE: InboxState = { status: "loading", requests: null, page: null, totalPages: 0, message: null };
const STALE_CONTEXT_STATE: InboxState = { status: "error", requests: null, page: null, totalPages: 0, message: "Your Platform context changed. Refresh after signing in to continue." };

@Component({
  selector: "platform-purchase-request-inbox-page",
  standalone: true,
  imports: [NexaButton, NexaLoadingSkeleton, NexaStatusChip, NexaSurface, RouterLink],
  templateUrl: "./platform-purchase-request-inbox-page.component.html",
  styleUrl: "./platform-sales-commitment-pages.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformPurchaseRequestInboxPageComponent implements OnInit {
  private readonly api = inject(NexaSalesCommitmentApi);
  private readonly sessions = inject(PlatformSessionStore);
  protected readonly supervisedInbox = computed(() => {
    const state = this.sessions.state();
    if (state.status !== "authenticated") return false;
    const { membership } = state.session;
    const roles = membership?.roles ?? [];
    const permissions = membership?.permissions ?? [];
    return roles.includes("BUSINESS_OPERATIONS_MANAGER")
      && permissions.includes("sales.purchase_request.supervised.read")
      && !(roles.includes("COMPANY_OWNER") && permissions.includes("sales.purchase_request.read"));
  });
  private revision = 0;
  private readonly snapshot = signal<{ readonly state: InboxState; readonly lease: PlatformLease | null }>({ state: LOADING_STATE, lease: null });
  protected readonly state = computed(() => {
    const current = this.snapshot();
    if (!current.lease) return current.state.status === "error" ? current.state : LOADING_STATE;
    return this.sessions.isSessionLeaseCurrent(current.lease) ? current.state : STALE_CONTEXT_STATE;
  });
  private pageIndex = 0;

  ngOnInit(): void { void this.load(0); }
  protected async refresh(): Promise<void> {
    if (this.state().status === "loading") return;
    await this.load(0);
  }
  protected async retry(): Promise<void> {
    if (this.state().status !== "error") return;
    await this.load(this.pageIndex);
  }
  protected async changePage(offset: number): Promise<void> {
    const current = this.state();
    if (current.status !== "ready") return;
    const next = current.page + offset;
    if (next < 0 || next >= current.totalPages) return;
    await this.load(next);
  }

  protected statusTone(status: string): NexaStatusTone {
    switch (status) {
      case "SUBMITTED":
        return "info";
      case "CHANGES_PROPOSED":
        return "warning";
      case "CONVERTED":
        return "success";
      case "REJECTED":
        return "danger";
      default:
        return "neutral";
    }
  }

  private async load(page: number): Promise<void> {
    const revision = ++this.revision;
    const lease = this.sessions.captureSessionLease();
    this.pageIndex = page;
    if (!lease) {
      this.write({ status: "error", requests: null, page: null, totalPages: 0, message: "A current Platform context is required to load the Sales inbox." }, null);
      return;
    }
    this.write(LOADING_STATE, lease);
    try {
      const query = { page, size: 50, sort: "createdAt,desc" };
      const pages = this.supervisedInbox()
        ? [await firstValueFrom(this.api.listPurchaseRequests(query))]
        : await Promise.all([
          firstValueFrom(this.api.listPurchaseRequests({ ...query, status: "SUBMITTED" })),
          firstValueFrom(this.api.listPurchaseRequests({ ...query, status: "CHANGES_PROPOSED" })),
        ]);
      if (revision !== this.revision || !this.sessions.isSessionLeaseCurrent(lease)) return;
      this.write({
        status: "ready",
        requests: pages.flatMap((result) => result.items),
        page,
        totalPages: Math.max(...pages.map(pageCount)),
        message: null,
      }, lease);
    } catch (error: unknown) {
      if (revision !== this.revision || !this.sessions.isSessionLeaseCurrent(lease)) return;
      const forbidden = error instanceof NexaApiError && error.kind === "forbidden";
      this.write({
        status: "error",
        requests: null,
        page: null,
        totalPages: 0,
        message: forbidden
          ? "Purchase requests are unavailable in your current workspace."
          : "Purchase requests could not be loaded. Try again.",
      }, lease);
    }
  }

  private write(state: InboxState, lease: PlatformLease | null): void {
    this.snapshot.set({ state, lease });
  }
}

function pageCount(page: PurchaseRequestPage): number {
  return Math.max(1, Math.ceil(page.total / Math.max(page.size, 1)));
}
