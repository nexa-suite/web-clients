import { computed, inject, Injectable, signal } from "@angular/core";
import { firstValueFrom } from "rxjs";
import {
  NexaApiError,
  NexaCommandRetryStore,
  NexaPaymentCommandsApi,
  type ReceivablePaymentIntentResponse,
  type ReceivableResponse,
} from "@nexa/api";
import { PortalSessionStore, type PortalSessionLease } from "../../tenant-access-governance/application/public-api";

type CardState = {
  readonly lease: PortalSessionLease;
  readonly receivable: ReceivableResponse;
  readonly retryKey: string;
  readonly busy: boolean;
  readonly paymentId?: string;
  readonly status?: string;
  readonly amount?: number;
  readonly currency?: string;
  readonly checkout?: { readonly clientSecret: string; readonly publishableKey: string };
  readonly error?: string;
};

@Injectable()
export class BuyerReceivableCardStore {
  private readonly session = inject(PortalSessionStore);
  private readonly retries = inject(NexaCommandRetryStore);
  private readonly api = inject(NexaPaymentCommandsApi);
  private readonly snapshot = signal<CardState | null>(null);

  readonly canPay = computed(() => {
    const state = this.session.state();
    return state.status === "authenticated" && state.session.surface === "PORTAL" &&
      state.session.membership?.permissions?.includes("payment.create") === true;
  });

  readonly state = computed(() => {
    const value = this.snapshot();
    return value && this.canPay() && this.session.isSessionLeaseCurrent(value.lease) ? value : null;
  });

  clear(): void {
    this.snapshot.set(null);
  }

  canPayReceivable(receivable: ReceivableResponse): boolean {
    return this.canPay() && receivable.id.trim().length > 0 &&
      Number.isFinite(receivable.remaining) && receivable.remaining > 0 &&
      ["OPEN", "PARTIALLY_PAID", "OVERDUE"].includes(receivable.status);
  }

  async begin(receivable: ReceivableResponse): Promise<void> {
    const lease = this.session.captureSessionLease();
    if (!lease || !this.canPayReceivable(receivable) || this.state()?.busy) return;
    const { userId, tenantId, workspaceId, membershipId } = lease.scope;
    const retryKey = "nexa:buyer:receivable-card:" +
      [userId, tenantId, workspaceId, membershipId, receivable.id].map(encodeURIComponent).join(":");
    const request: CardState = { lease, receivable, retryKey, busy: true };
    this.snapshot.set(request);
    try {
      const key = this.retries.read(retryKey) ?? crypto.randomUUID();
      this.retries.write(retryKey, key);
      const intent = await firstValueFrom(this.api.createReceivablePaymentIntent(receivable.id, key));
      if (this.state() !== request) return;
      if (intent.receivableId !== receivable.id || !intent.paymentId ||
          !Number.isFinite(intent.amount) || intent.amount <= 0 || intent.currency !== receivable.currency) {
        throw new Error("Invalid payment intent");
      }
      const checkout = this.checkoutFor(intent);
      const balanceChanged = checkout && intent.amount !== receivable.remaining;
      this.snapshot.set({
        ...request, busy: false, paymentId: intent.paymentId, status: intent.status,
        amount: intent.amount, currency: intent.currency,
        checkout: balanceChanged ? undefined : checkout,
        error: balanceChanged ? "The payment amount changed. Refresh the balance before paying." : undefined,
      });
      this.clearFinalRetry(request, intent.status);
    } catch (cause) {
      this.handleError(request, cause, "Card payment could not be started. Check payment history or retry this payment.");
    }
  }

  async refreshStatus(): Promise<void> {
    const state = this.state();
    if (!state?.paymentId || state.busy) return;
    const request = { ...state, checkout: undefined, busy: true, error: undefined };
    this.snapshot.set(request);
    try {
      const payment = await firstValueFrom(this.api.getPayment(state.paymentId));
      if (this.state() !== request) return;
      if (payment.id !== state.paymentId || payment.receivableId !== state.receivable.id ||
          payment.method !== "CARD_STRIPE" || payment.currency !== state.currency ||
          payment.amount !== state.amount) throw new Error("Invalid payment status");
      this.snapshot.set({ ...request, busy: false, status: payment.status });
      this.clearFinalRetry(request, payment.status);
    } catch (cause) {
      this.handleError(request, cause, "Payment status is unavailable. Try checking it again.");
    }
  }

  private checkoutFor(intent: ReceivablePaymentIntentResponse): CardState["checkout"] {
    if (!["CREATED", "REQUIRES_ACTION"].includes(intent.status) ||
        !intent.clientSecret || !intent.publishableKey) return undefined;
    return { clientSecret: intent.clientSecret, publishableKey: intent.publishableKey };
  }

  private clearFinalRetry(state: CardState, status: string): void {
    if (["SUCCEEDED", "FAILED", "CANCELLED", "REFUNDED"].includes(status)) {
      this.retries.remove(state.retryKey);
    }
  }

  private handleError(request: CardState, cause: unknown, error: string): void {
    if (this.state() !== request) return;
    if (cause instanceof NexaApiError) {
      if (cause.kind === "unauthenticated") this.session.expireSessionIfCurrent(request.lease);
      if (cause.problem?.code === "ACCESS_CONTEXT_INVALID") this.session.invalidateContextIfCurrent(request.lease);
    }
    this.snapshot.set({ ...request, busy: false, checkout: undefined, error });
  }
}
