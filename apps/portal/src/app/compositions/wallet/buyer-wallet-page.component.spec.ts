import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { PortalSessionStore } from "../../contexts/tenant-access-governance/application/public-api";
import {
  BuyerBankTransferStore,
  BuyerPaymentHistoryStore,
  BuyerReceivableCardStore,
  BuyerWalletStore,
} from "../../contexts/payments/application/public-api";
import {
  BuyerCreditStore,
  BuyerReceivablesStore,
} from "../../contexts/credit-receivables/application/public-api";
import { BuyerWalletPageComponent } from "./buyer-wallet-page.component";

describe("BuyerWalletPageComponent", () => {
  function setup(options: {
    canRead?: boolean;
    canReport?: boolean;
    transferState?: unknown;
    walletState?: unknown;
    receivablesState?: unknown;
    cardState?: unknown;
    paymentsState?: unknown;
    canReadDocuments?: boolean;
  } = {}) {
    const wallet = {
      canRead: signal(options.canRead ?? true),
      canRecharge: signal(false),
      state: signal(options.walletState ?? null),
      rechargeState: signal(null),
      load: vi.fn(),
      loadLastRecharge: vi.fn(),
      readRechargeStatus: vi.fn(),
      createRecharge: vi.fn(),
      retryRecharge: vi.fn(),
    };
    const credit = { load: vi.fn(), state: signal(null) };
    const receivables = { load: vi.fn(), state: signal(options.receivablesState ?? null) };
    const payments = { clear: vi.fn(), load: vi.fn(), state: signal(options.paymentsState ?? null) };
    const documentRead = signal(options.canReadDocuments ?? false);
    const session = () => ({
      surface: "PORTAL",
      user: { userId: "buyer-1" },
      tenant: { tenantId: "tenant-1" },
      workspace: { workspaceId: "workspace-1" },
      membership: {
        membershipId: "membership-1",
        roles: ["BUYER"],
        permissions: documentRead() ? ["payment.read", "document.read"] : ["payment.read"],
      },
    });
    const card = {
      clear: vi.fn(),
      state: signal(options.cardState ?? null),
      canPayReceivable: vi.fn(() => true),
      begin: vi.fn(),
      refreshStatus: vi.fn(),
    };
    const transfer = {
      canReport: signal(options.canReport ?? false),
      clear: vi.fn(),
      refreshPaymentStatus: vi.fn(),
      state: signal(options.transferState ?? null),
    };
    TestBed.configureTestingModule({
      imports: [BuyerWalletPageComponent],
      providers: [
        provideRouter([]),
        { provide: BuyerWalletStore, useValue: wallet },
        { provide: BuyerCreditStore, useValue: credit },
        { provide: BuyerReceivablesStore, useValue: receivables },
        { provide: BuyerPaymentHistoryStore, useValue: payments },
        { provide: BuyerBankTransferStore, useValue: transfer },
        { provide: PortalSessionStore, useValue: { session } },
      ],
    });
    TestBed.overrideComponent(BuyerWalletPageComponent, {
      set: { providers: [{ provide: BuyerReceivableCardStore, useValue: card }] },
    });
    const fixture = TestBed.createComponent(BuyerWalletPageComponent);
    fixture.detectChanges();
    return { fixture, transfer, wallet, receivables, credit, payments, card, documentRead };
  }

  it("links only confirmed payments to their receipt while the Buyer can read documents", () => {
    const paymentId = "123e4567-e89b-42d3-a456-426614174000";
    const payment = { id: paymentId, method: "CARD", status: "SUCCEEDED", amount: 30, currency: "PEN" };
    const { fixture, documentRead } = setup({
      canReadDocuments: true,
      paymentsState: {
        receivableId: "debt-1",
        data: {
          items: [payment, { ...payment, id: "pending", status: "PROCESSING" }],
          page: 0, size: 25, total: 2,
        },
      },
    });

    const links = () => fixture.nativeElement.querySelectorAll("#payment-heading ~ nexa-surface a");
    expect(links()).toHaveLength(1);
    expect(links()[0].textContent).toBe("View payment receipt");
    expect(links()[0].getAttribute("href")).toBe(`/documents/payment-receipts/${paymentId}`);

    documentRead.set(false);
    fixture.detectChanges();
    expect(links()).toHaveLength(0);
  });

  it("reloads overdue credit immediately when a retry returns a settled card payment", async () => {
    vi.stubGlobal("__NEXA_PORTAL_CONFIG__", { stripePublishableKey: "pk_test_fixture" });
    try {
      const receivable = { id: "debt-1", number: "REC-1", currency: "PEN", amount: 30, remaining: 30, status: "OVERDUE" };
      const { fixture, card, receivables, credit, payments } = setup({
        receivablesState: { data: { items: [receivable], page: 0, size: 25, total: 1 } },
      });
      card.begin.mockImplementation(async () => {
        card.state.set({ receivable, paymentId: "payment-1", status: "SUCCEEDED" });
      });
      const buttons = [...fixture.nativeElement.querySelectorAll("button")] as HTMLButtonElement[];
      buttons.find(button => button.textContent?.includes("Pay REC-1 by card"))!.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("Payment confirmed");
      expect(credit.load).toHaveBeenCalledTimes(2);
      expect(receivables.load).toHaveBeenLastCalledWith(0);
      expect(payments.load).toHaveBeenCalledWith("debt-1");
      expect(card.refreshStatus).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refreshes debt and payment history after the API confirms the card payment", async () => {
    const receivable = { id: "debt-1", number: "REC-1", currency: "PEN", amount: 30, remaining: 30 };
    const { fixture, card, receivables, credit, payments } = setup({
      cardState: { receivable, paymentId: "payment-1", status: "PROCESSING" },
      receivablesState: { data: { items: [receivable], page: 0, size: 25, total: 1 } },
    });
    card.refreshStatus.mockImplementation(async () => {
      card.state.set({ receivable, paymentId: "payment-1", status: "SUCCEEDED" });
    });
    const buttons = [...fixture.nativeElement.querySelectorAll("button")] as HTMLButtonElement[];
    const refresh = buttons.find((button) => button.textContent?.includes("Check card payment status"));
    expect(refresh).toBeDefined();
    expect(fixture.nativeElement.textContent).toContain("Waiting for provider confirmation");

    refresh?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("Payment confirmed");
    expect(receivables.load).toHaveBeenLastCalledWith(0);
    expect(credit.load).toHaveBeenCalledTimes(2);
    expect(payments.load).toHaveBeenCalledWith("debt-1");
  });

  it("shows a PEN debt due date in the commercial timezone", () => {
    const receivable = {
      id: "debt-1", number: "REC-1", currency: "PEN", amount: 30, remaining: 30,
      dueAt: "2026-12-16T04:59:59.999Z",
    };
    const { fixture } = setup({
      receivablesState: { data: { items: [receivable], page: 0, size: 25, total: 1 } },
    });
    expect(fixture.nativeElement.textContent).toContain("Dec 15, 2026");
  });

  it("updates remaining debt and payment history after the transfer is confirmed", async () => {
    const payment = { id: "transfer-1", receivableId: "debt-1", status: "PROCESSING", amount: 30, currency: "PEN" };
    const pending = { payment, receivableId: "debt-1", busy: false };
    const { fixture, transfer, receivables, credit, payments } = setup({
      canReport: true, transferState: pending,
    });
    expect(fixture.nativeElement.textContent).toContain("Pending review");
    expect(credit.load).toHaveBeenCalledTimes(1);
    transfer.refreshPaymentStatus.mockImplementation(async () => {
      const confirmed = { ...payment, status: "SUCCEEDED" };
      transfer.state.set({ ...pending, payment: confirmed });
      return confirmed;
    });

    const buttons = [...fixture.nativeElement.querySelectorAll("button")] as HTMLButtonElement[];
    const refresh = buttons.find((button) => button.textContent?.includes("Check transfer status"));
    expect(refresh).toBeDefined();
    refresh?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("Transfer confirmed.");
    expect(receivables.load).toHaveBeenLastCalledWith(0);
    expect(credit.load).toHaveBeenCalledTimes(2);
    expect(payments.load).toHaveBeenCalledWith("debt-1");
  });

  it("shows that the membership needs payment.read and does not request wallet data", () => {
    const { fixture, wallet } = setup({ canRead: false });

    expect(fixture.nativeElement.textContent).toContain(
      "Wallet balance requires the payment.read permission",
    );
    expect(wallet.load).not.toHaveBeenCalled();
  });

  it("shows an uninitialized wallet without rendering null balances as zero", () => {
    const { fixture } = setup({
      walletState: {
        status: "ready",
        lease: {},
        wallet: {
          status: "NOT_INITIALIZED",
          currency: "PEN",
          postedBalance: null,
          reservedBalance: null,
          availableBalance: null,
          movements: { items: [], page: 0, size: 25, total: 0 },
        },
      },
    });

    expect(fixture.nativeElement.textContent).toContain(
      "This wallet is not initialized.",
    );
    expect(fixture.nativeElement.textContent).not.toContain("PEN 0.00");
    expect(fixture.nativeElement.textContent).not.toContain("Available balance");
  });

  it("renders the API-provided active balances and movement facts", () => {
    const { fixture } = setup({
      walletState: {
        status: "ready",
        lease: {},
        wallet: {
          status: "ACTIVE",
          currency: "PEN",
          postedBalance: 100,
          reservedBalance: 20,
          availableBalance: 80,
          movements: {
            items: [
              {
                type: "CREDIT_POSTED",
                amountDelta: 100,
                occurredAt: "2026-10-09T12:00:00Z",
              },
            ],
            page: 0,
            size: 25,
            total: 1,
          },
        },
      },
    });

    expect(fixture.nativeElement.textContent).toContain("PEN 100.00");
    expect(fixture.nativeElement.textContent).toContain("PEN 20.00");
    expect(fixture.nativeElement.textContent).toContain("PEN 80.00");
    expect(fixture.nativeElement.textContent).toContain("CREDIT_POSTED");
  });

  it("labels a 503 capability state as unavailable without showing a balance", () => {
    const { fixture } = setup({
      walletState: {
        status: "unavailable",
        lease: {},
        message: "Wallet reading is currently unavailable. Try again later.",
      },
    });

    expect(fixture.nativeElement.textContent).toContain(
      "Wallet reading is currently unavailable",
    );
    expect(fixture.nativeElement.textContent).not.toContain("Available balance");
  });

  it("hides bank transfer reporting when payment.create is revoked", () => {
    const { fixture, transfer } = setup({
      canReport: true,
      transferState: {
        receivableId: "receivable-1",
        reference: "",
        busy: false,
        error: null,
        payment: null,
      },
    });

    expect(fixture.nativeElement.textContent).toContain("Report a bank transfer");
    transfer.canReport.set(false);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain("Report a bank transfer");
    expect(fixture.nativeElement.querySelector("#transfer-reference")).toBeNull();
  });
});
