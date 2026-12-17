import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { of, Subject, throwError } from "rxjs";
import {
  NexaApiError,
  NexaCommandRetryStore,
  NexaPaymentCommandsApi,
  type ReceivableResponse,
  type ReceivablePaymentIntentResponse,
} from "@nexa/api";
import { PortalSessionStore } from "../../tenant-access-governance/application/public-api";
import { BuyerReceivableCardStore } from "./buyer-receivable-card.store";

describe("Buyer overdue receivable card", () => {
  const overdue: ReceivableResponse = {
    id: "debt", clientAccountId: "client", number: "REC-01", subjectType: "SALES_ORDER",
    subjectId: "order", amount: 100, amountPaid: 25, remaining: 75, currency: "PEN",
    status: "OVERDUE", dueAt: "2026-01-01T00:00:00Z", version: 2,
  };
  const intent: ReceivablePaymentIntentResponse = {
    receivableId: overdue.id, paymentId: "payment", amount: 75, currency: overdue.currency,
    status: "REQUIRES_ACTION", publishableKey: "test", clientSecret: "test",
  };

  function setup() {
    const allowed = signal(true);
    const lease = { epoch: 1, scope: {
      userId: "buyer", membershipId: "membership", tenantId: "tenant", workspaceId: "workspace",
    } };
    const api = {
      createReceivablePaymentIntent: vi.fn(() => of(intent)),
      getPayment: vi.fn(() => of({
        id: intent.paymentId, receivableId: overdue.id, method: "CARD_STRIPE",
        status: "SUCCEEDED", amount: 75, currency: "PEN",
      })),
    };
    const saved = new Map<string, string>();
    TestBed.configureTestingModule({
      providers: [
        BuyerReceivableCardStore,
        { provide: NexaPaymentCommandsApi, useValue: api },
        { provide: NexaCommandRetryStore, useValue: {
          read: (key: string) => saved.get(key), remove: (key: string) => saved.delete(key),
          write: (key: string, value: string) => saved.set(key, value),
        } },
        { provide: PortalSessionStore, useValue: {
          captureSessionLease: () => lease, isSessionLeaseCurrent: () => allowed(),
          state: () => ({ status: "authenticated", session: {
            surface: "PORTAL", membership: { permissions: allowed() ? ["payment.create"] : [] },
          } }),
        } },
      ],
    });
    return { store: TestBed.inject(BuyerReceivableCardStore), api, saved, allowed };
  }

  it("uses the same key after a prolonged outage and settles only on server confirmation", async () => {
    const { store, api, saved } = setup();
    const offline = throwError(() => new NexaApiError("network", 0, null));
    api.createReceivablePaymentIntent.mockReturnValueOnce(offline);
    await store.begin(overdue);
    expect(store.state()?.error).toBeDefined();
    expect(saved.size).toBe(1);
    await store.begin(overdue);
    expect(api.createReceivablePaymentIntent.mock.calls[1]).toEqual(api.createReceivablePaymentIntent.mock.calls[0]);
    expect(store.state()?.checkout).toBeDefined();
    api.getPayment.mockReturnValueOnce(offline);
    await store.refreshStatus();
    expect(store.state()?.status).toBe("REQUIRES_ACTION");
    expect(store.state()?.checkout).toBeUndefined();
    expect(saved.size).toBe(1);
    await store.refreshStatus();
    expect(store.state()?.status).toBe("SUCCEEDED");
    expect(saved.size).toBe(0);
  });

  it("does not present stale checkout credentials after a partial payment", async () => {
    const { store, saved } = setup();
    await store.begin({ ...overdue, remaining: 50, amountPaid: 50 });
    expect(store.state()?.checkout).toBeUndefined();
    expect(store.state()?.error).toContain("amount changed");
    expect(saved.size).toBe(1);
  });

  it("keeps an unconfirmed payment pending if the status has a different currency", async () => {
    const { store, api, saved } = setup();
    await store.begin(overdue);
    api.getPayment.mockReturnValueOnce(of({
      id: "payment", receivableId: overdue.id, method: "CARD_STRIPE", currency: "USD",
      amount: 75, status: "SUCCEEDED",
    }));
    await store.refreshStatus();
    expect(store.state()?.status).not.toBe("SUCCEEDED");
    expect(store.state()?.error).toBeDefined();
    expect(saved.size).toBe(1);
  });

  it("ignores duplicate taps and late responses after revocation", async () => {
    const { store, api, allowed } = setup();
    const reply = new Subject<ReceivablePaymentIntentResponse>();
    api.createReceivablePaymentIntent.mockReturnValueOnce(reply);
    const first = store.begin(overdue);
    await store.begin(overdue);
    allowed.set(false);
    reply.next(intent);
    await first;
    expect(store.state()).toBeNull();
    expect(api.createReceivablePaymentIntent).toHaveBeenCalledOnce();
  });

  it("rejects closed or malformed receivables, including overdue balances of zero", async () => {
    const { store, api } = setup();
    for (const invalid of [{ remaining: 0 }, { remaining: Infinity }, { status: "VOID" }, { status: "PAID" }]) {
      await store.begin({ ...overdue, ...invalid });
    }
    expect(api.createReceivablePaymentIntent).not.toHaveBeenCalled();
  });
});
