import { DestroyRef, Injectable, effect, inject, signal, untracked } from "@angular/core";
import {
  NexaApiError,
  NexaWarehouseInventoryApi,
  type ReceiveWarehouseDeliveryReturnRequest,
  type WarehouseDeliveryReturnCandidate,
  type WarehouseDeliveryReturnDecision,
  type WarehouseDeliveryReturnPage,
  type WarehouseDeliveryReturnReceipt,
  type WarehouseDeliveryReturnStatus,
} from "@nexa/api";
import { firstValueFrom } from "rxjs";
import { PlatformSessionStore, type PlatformSessionLease } from "../../tenant-access-governance/application/public-api";

const PAGE_SIZE = 25;
const DISPOSITION_STATUS: Record<WarehouseDeliveryReturnDecision, WarehouseDeliveryReturnStatus> = {
  RELEASE: "RELEASED",
  WASTE: "WASTED",
  RETURN_TO_SUPPLIER: "RETURNED_TO_SUPPLIER",
};

type ReturnCommand =
  | { readonly type: "receive"; readonly key: string; readonly body: ReceiveWarehouseDeliveryReturnRequest }
  | {
      readonly type: "dispose";
      readonly key: string;
      readonly id: string;
      readonly version: number;
      readonly body: { readonly decision: WarehouseDeliveryReturnDecision; readonly reason: string };
    };

@Injectable()
export class PlatformDeliveryReturnsStore {
  private readonly api = inject(NexaWarehouseInventoryApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly destroyRef = inject(DestroyRef);
  private activeEpoch: number | null = null;

  readonly result = signal<WarehouseDeliveryReturnPage | null>(null);
  readonly page = signal(0);
  readonly reading = signal(false);
  readonly sending = signal(false);
  readonly pending = signal<ReturnCommand | null>(null);
  readonly error = signal("");
  readonly notice = signal("");

  constructor() {
    effect(() => {
      const lease = this.sessions.captureSessionLease();
      const epoch = lease && this.hasPermission("inventory.read") ? lease.epoch : null;
      if (epoch === this.activeEpoch) return;
      this.activeEpoch = epoch;
      this.result.set(null);
      this.page.set(0);
      this.reading.set(false);
      this.sending.set(false);
      this.pending.set(null);
      this.error.set("");
      this.notice.set("");
      if (epoch !== null) untracked(() => void this.load(0));
    });
  }

  hasPermission(permission: string): boolean {
    const state = this.sessions.state();
    return state.status === "authenticated" && state.session.membership?.permissions?.includes(permission) === true;
  }

  canDecide(receipt: WarehouseDeliveryReturnReceipt, decision: WarehouseDeliveryReturnDecision): boolean {
    return receipt.status === "HOLD" && (decision === "RELEASE"
      ? receipt.releaseAllowed && this.hasPermission("inventory.release")
      : this.hasPermission("inventory.waste"));
  }

  async load(page = this.page()): Promise<void> {
    const lease = this.sessions.captureSessionLease();
    if (!lease || !this.current(lease) || this.reading() || this.sending() || this.pending() || page < 0) return;
    this.error.set("");
    this.reading.set(true);
    try {
      const result = await firstValueFrom(this.api.listDeliveryReturns(page, PAGE_SIZE));
      if (!this.current(lease)) return;
      this.result.set(result);
      this.page.set(page);
    } catch {
      if (!this.current(lease)) return;
      this.result.set(null);
      this.error.set("Delivery returns could not be loaded. Refresh to try again.");
    } finally {
      if (this.current(lease)) this.reading.set(false);
    }
  }

  receive(candidate: WarehouseDeliveryReturnCandidate, inputQuantity: string, inputReason: string): Promise<boolean> {
    const reason = inputReason.trim();
    const quantity = Number(inputQuantity);
    if (!/^\d+(?:\.\d{1,4})?$/.test(inputQuantity.trim()) ||
        quantity <= 0 || quantity > candidate.maximumQuantity || !validReason(reason)) {
      this.error.set("Enter the quantity physically received, within the listed maximum, and describe its condition.");
      return Promise.resolve(false);
    }
    return this.send({
      type: "receive", key: crypto.randomUUID(),
      body: { attemptId: candidate.attemptId, allocationLineId: candidate.allocationLineId, quantity, reason },
    });
  }

  dispose(receipt: WarehouseDeliveryReturnReceipt, decision: WarehouseDeliveryReturnDecision,
    inputReason: string): Promise<boolean> {
    const reason = inputReason.trim();
    if (!this.canDecide(receipt, decision) || !validReason(reason)) {
      this.error.set("Select a permitted decision and enter inspection notes.");
      return Promise.resolve(false);
    }
    return this.send({
      type: "dispose", key: crypto.randomUUID(), id: receipt.id, version: receipt.version, body: { decision, reason },
    });
  }

  async retry(): Promise<boolean> {
    const pending = this.pending();
    return pending ? this.send(pending) : false;
  }

  private async send(command: ReturnCommand): Promise<boolean> {
    const lease = this.sessions.captureSessionLease();
    const permission = command.type === "receive" ? "inventory.receive"
      : command.body.decision === "RELEASE" ? "inventory.release" : "inventory.waste";
    if (!lease || !this.current(lease) || !this.hasPermission(permission) || this.sending() ||
        this.reading() || (this.pending() && this.pending() !== command)) return false;
    this.pending.set(command);
    this.sending.set(true);
    this.error.set("");
    this.notice.set("");
    let confirmed = false;
    try {
      const receipt = command.type === "receive"
        ? await firstValueFrom(this.api.receiveDeliveryReturn(command.body, command.key))
        : await firstValueFrom(this.api.disposeDeliveryReturn(command.id, command.version, command.body, command.key));
      if (!this.current(lease)) return false;
      if (command.type === "receive"
        ? !receipt.id || receipt.attemptId !== command.body.attemptId ||
          receipt.allocationLineId !== command.body.allocationLineId || receipt.quantity !== command.body.quantity
        : receipt.id !== command.id || receipt.status !== DISPOSITION_STATUS[command.body.decision] ||
          receipt.version <= command.version) {
        throw new Error("Unexpected return receipt.");
      }
      confirmed = true;
      this.pending.set(null);
      this.notice.set(command.type === "receive" && receipt.status === "HOLD"
        ? "Receipt recorded in HOLD." : "Return record updated.");
    } catch (error: unknown) {
      if (!this.current(lease)) return false;
      if (error instanceof NexaApiError &&
          (error.kind === "validation" || error.kind === "conflict" || error.kind === "precondition" ||
            error.kind === "forbidden" || error.kind === "not-found")) {
        this.pending.set(null);
        this.result.set(null);
        const code = error.problem?.code;
        if (code === "DELIVERY_RETURN_RELEASE_BLOCKED") {
          this.error.set("This receipt stays in HOLD. Refresh returns and review the available decisions.");
        } else if (code === "DELIVERY_RETURN_QUANTITY_EXCEEDED") {
          this.error.set("The quantity exceeds what remains pending for this lot. Refresh returns before receiving it.");
        } else {
          this.error.set("The server rejected the change. Refresh returns and review the current quantity and status.");
        }
      } else {
        this.error.set("The server did not confirm the outcome. Retry the same operation to avoid duplicate entries.");
      }
    } finally {
      if (this.current(lease)) this.sending.set(false);
    }
    if (confirmed) await this.load(0);
    return confirmed && this.current(lease);
  }

  private current(lease: PlatformSessionLease): boolean {
    return !this.destroyRef.destroyed && this.activeEpoch === lease.epoch &&
      this.sessions.isSessionLeaseCurrent(lease) && this.hasPermission("inventory.read");
  }
}

function validReason(reason: string): boolean {
  return reason.length > 0 && reason.length <= 500;
}
