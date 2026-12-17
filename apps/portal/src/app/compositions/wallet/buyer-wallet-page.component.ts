import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, OnDestroy, signal } from "@angular/core";
import { DatePipe, DecimalPipe, DOCUMENT } from "@angular/common";
import { RouterLink } from "@angular/router";
import { NexaButton, NexaSurface, startForegroundRefresh } from "nexa-ui";
import { from, map, NEVER } from "rxjs";
import type { ReceivableResponse } from "@nexa/api";
import { readPortalStripePublishableKey } from "../../core/portal-runtime-config";
import { canAccessPortalFeature, PORTAL_ACCESS_RULES } from "../../core/portal-access-policy";
import { PortalSessionStore } from "../../contexts/tenant-access-governance/application/public-api";
import { BuyerWalletStripeCheckoutComponent } from "./buyer-wallet-stripe-checkout.component";
import {
  BuyerReceivablesStore,
  BuyerCreditStore,
} from "../../contexts/credit-receivables/application/public-api";
import {
  BuyerPaymentHistoryStore,
  BuyerBankTransferStore,
  BuyerReceivableCardStore,
  BuyerWalletStore,
} from "../../contexts/payments/application/public-api";
@Component({
  selector: "portal-buyer-wallet",
  imports: [DatePipe, DecimalPipe, NexaButton, NexaSurface, RouterLink, BuyerWalletStripeCheckoutComponent],
  providers: [BuyerReceivableCardStore],
  templateUrl: "./buyer-wallet-page.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BuyerWalletPageComponent implements OnDestroy {
  protected readonly rechargeAmount = signal("50.00");
  protected readonly stripeCheckout = signal<{
    readonly rechargeId: string;
    readonly clientSecret: string;
    readonly publishableKey: string;
  } | null>(null);
  protected readonly stripePublishableKey = readPortalStripePublishableKey();
  protected readonly card = inject(BuyerReceivableCardStore);
  protected readonly credit = inject(BuyerCreditStore);
  protected readonly receivables = inject(BuyerReceivablesStore);
  protected readonly payments = inject(BuyerPaymentHistoryStore);
  protected readonly transfer = inject(BuyerBankTransferStore);
  protected readonly wallet = inject(BuyerWalletStore);
  private readonly session = inject(PortalSessionStore);
  protected readonly canReadDocuments = computed(() =>
    canAccessPortalFeature(this.session.session(), PORTAL_ACCESS_RULES.documents),
  );
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private readonly pendingTransferId = computed(() => {
    const payment = this.transfer.state()?.payment;
    return payment?.status === "PROCESSING" && this.transfer.canReport() ? payment.id : null;
  });
  private disposed = false;
  constructor() {
    effect((onCleanup) => {
      const id = this.pendingTransferId();
      if (!id || !this.wallet.canRead()) return;
      const refresh = startForegroundRefresh({
        document: this.document,
        destroyRef: this.destroyRef,
        stopWhen: NEVER,
        intervalMs: 15_000,
        refresh: () => from(this.checkBankTransfer()).pipe(
          map(() => this.pendingTransferId() === id),
        ),
      });
      onCleanup(() => refresh?.unsubscribe());
    });
    effect(() => {
      const checkout = this.stripeCheckout();
      const recharge = this.wallet.rechargeState();
      if (recharge?.status === "error" && recharge.operation === "create" && recharge.retryAllowed) {
        this.rechargeAmount.set(recharge.amount.toFixed(2));
      }
      if (
        checkout &&
        (!this.wallet.canRecharge() || !recharge || recharge.status !== "pending" || recharge.recharge.id !== checkout.rechargeId)
      ) {
        this.stripeCheckout.set(null);
      }
    });
    this.payments.clear();
    if (!this.transfer.state()?.payment) this.transfer.clear();
    if (this.wallet.canRead()) {
      void this.credit.load();
      void this.receivables.load();
      void this.wallet.load();
    }
    if (this.wallet.canRecharge()) void this.wallet.loadLastRecharge();
  }
  ngOnDestroy(): void {
    this.disposed = true;
    this.stripeCheckout.set(null);
    this.card.clear();
  }
  protected refresh(): void {
    if (!this.wallet.canRead()) return;
    const history = this.payments.state();
    if (history) void this.payments.load(history.receivableId, history.data?.page ?? 0);
    void this.receivables.load(this.receivables.state()?.data?.page ?? 0);
    void this.credit.load();
    void this.checkBankTransfer();
    void this.wallet.load(this.walletPage());
    void this.wallet.readRechargeStatus();
  }

  protected async createRecharge(): Promise<void> {
    const amount = Number(this.rechargeAmount().trim().replace(",", "."));
    const intent = await this.wallet.createRecharge(amount);
    const currentRecharge = this.wallet.rechargeState();
    if (
      !intent ||
      this.disposed ||
      !this.wallet.canRecharge() ||
      (currentRecharge?.status !== "pending" && currentRecharge?.status !== "final") ||
      currentRecharge.recharge.id !== intent.id
    ) return;
    if (
      intent.provider.toLowerCase() === "stripe" &&
      intent.status === "AWAITING_PAYMENT" &&
      typeof intent.clientSecret === "string" &&
      intent.clientSecret.length > 0 &&
      this.stripePublishableKey
    ) {
      this.stripeCheckout.set({
        rechargeId: intent.id,
        clientSecret: intent.clientSecret,
        publishableKey: this.stripePublishableKey,
      });
      return;
    }
    this.stripeCheckout.set(null);
  }

  protected paymentSubmitted(): void {
    const checkout = this.stripeCheckout();
    this.stripeCheckout.set(null);
    if (checkout && this.wallet.canRead()) void this.wallet.readRechargeStatus(checkout.rechargeId);
  }

  protected async beginCardPayment(item: ReceivableResponse): Promise<void> {
    await this.card.begin(item);
    // An idempotent replay after a disconnect can already be settled.
    await this.refreshConfirmedCard(item.id);
  }

  protected async checkReceivablePayment(): Promise<void> {
    const id = this.card.state()?.receivable.id;
    if (!id) return;
    await this.card.refreshStatus();
    await this.refreshConfirmedCard(id);
  }

  private async refreshConfirmedCard(id: string): Promise<void> {
    const card = this.card.state();
    if (this.disposed || card?.receivable.id !== id || card.error || !this.wallet.canRead()) return;
    if (["SUCCEEDED", "REFUNDED", "PARTIALLY_REFUNDED"].includes(card.status ?? "")) {
      await this.refreshSettledReceivable(id);
    }
  }

  protected async submitBankTransfer(): Promise<void> {
    await this.transfer.submit();
    const payment = this.transfer.state()?.payment;
    if (!this.disposed && payment?.status === "SUCCEEDED" && this.wallet.canRead()) {
      await this.refreshSettledReceivable(payment.receivableId);
    }
  }

  protected async checkBankTransfer(): Promise<void> {
    if (!this.wallet.canRead()) return;
    const payment = await this.transfer.refreshPaymentStatus();
    if (this.disposed || !payment || this.transfer.state()?.payment !== payment) return;
    if (payment.status === "SUCCEEDED") {
      await this.refreshSettledReceivable(payment.receivableId);
    } else if (this.payments.state()?.receivableId === payment.receivableId) {
      await this.payments.load(payment.receivableId);
    }
  }

  private async refreshSettledReceivable(receivableId: string): Promise<void> {
    await Promise.all([
      this.credit.load(),
      this.receivables.load(this.receivables.state()?.data?.page ?? 0),
      this.payments.load(receivableId),
    ]);
  }

  protected cardStatusLabel(status: string | undefined): string {
    switch (status) {
      case "CREATED":
      case "REQUIRES_ACTION": return "Waiting for payment";
      case "PROCESSING": return "Waiting for provider confirmation";
      case "SUCCEEDED": return "Payment confirmed";
      case "FAILED": return "Payment failed";
      case "CANCELLED": return "Payment cancelled";
      case "REFUNDED": return "Payment refunded";
      case "PARTIALLY_REFUNDED": return "Payment partially refunded";
      default: return "Payment status unavailable";
    }
  }

  protected statusLabel(status: string): string {
    switch (status) {
      case "PREPARING": return "Preparing payment";
      case "AWAITING_PAYMENT": return "Awaiting provider confirmation";
      case "SUCCEEDED": return "Confirmed by payment provider";
      case "FAILED": return "Payment failed";
      case "CANCELLED": return "Payment cancelled";
      case "REJECTED": return "Payment rejected";
      default: return "Status unavailable";
    }
  }
  protected walletPageBy(delta: number): void {
    const page = this.walletPage() + delta;
    if (page >= 0) void this.wallet.load(page);
  }
  protected paymentPageBy(delta: number): void {
    const state = this.payments.state();
    if (!state?.data) return;
    void this.payments.load(state.receivableId, state.data.page + delta);
  }
  protected pageBy(delta: number): void {
    this.payments.clear();
    void this.receivables.load(
      (this.receivables.state()?.data?.page ?? 0) + delta,
    );
  }
  private walletPage(): number {
    const state = this.wallet.state();
    return state?.status === "ready" ? state.wallet.movements.page : 0;
  }
}
