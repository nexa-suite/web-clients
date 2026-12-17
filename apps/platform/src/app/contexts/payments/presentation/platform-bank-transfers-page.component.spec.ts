import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { NexaCommandRetryStore, NexaPaymentCommandsApi, type PaymentHistoryResponse } from "@nexa/api";
import { of, throwError } from "rxjs";
import {
  PlatformSessionStore, type PlatformSessionLease, type PlatformSessionState,
} from "../../tenant-access-governance/application/public-api";
import { PlatformBankTransfersPageComponent } from "./platform-bank-transfers-page.component";

const lease: PlatformSessionLease = {
  epoch: 1,
  scope: { userId: "user", tenantId: "tenant", workspaceId: "workspace", membershipId: "member", surface: "PLATFORM" },
};
const payment: PaymentHistoryResponse = {
  id: "payment", receivableId: "receivable", receivableNumber: "AR-1",
  clientAccountId: "customer", method: "BANK_TRANSFER", status: "PROCESSING",
  amount: 9, currency: "PEN", reference: "TRANSFER-1", reviewReason: null,
  createdAt: "2026-11-01T12:00:00Z", completedAt: null,
};
const retryKey = "123e4567-e89b-42d3-a456-426614174020";

describe("Platform bank transfers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    TestBed.inject(NexaCommandRetryStore)
      .remove(`nexa:platform:bank-transfer:user:tenant:workspace:member:payment:${"05".repeat(32)}`);
  });

  async function render(permissions: string[] = ["payment.reconcile"]) {
    const state = signal<PlatformSessionState>({
      status: "authenticated",
      session: {
        surface: "PLATFORM",
        user: { userId: lease.scope.userId },
        tenant: { tenantId: lease.scope.tenantId },
        workspace: { workspaceId: lease.scope.workspaceId },
        membership: { membershipId: lease.scope.membershipId, roles: ["PAYMENTS_CUSTOM"], permissions },
      },
    });
    const listBankTransfers = vi.fn(() => of({ items: [payment], page: 0, size: 25, total: 1 }));
    const reviewBankTransfer = vi.fn().mockReturnValueOnce(throwError(() => new Error("Lost response")))
      .mockReturnValue(of({ ...payment, status: "SUCCEEDED" }));
    TestBed.configureTestingModule({ providers: [
      { provide: NexaPaymentCommandsApi, useValue: { listBankTransfers, reviewBankTransfer } },
      { provide: PlatformSessionStore, useValue: {
        state,
        captureSessionLease: () => lease,
        isSessionLeaseCurrent: () => state().status === "authenticated",
      } },
    ] });
    vi.stubGlobal("crypto", {
      subtle: { digest: vi.fn(async () => new Uint8Array(32).fill(5).buffer) },
      randomUUID: vi.fn(() => retryKey),
    });
    const fixture = TestBed.createComponent(PlatformBankTransfersPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const click = (label: string) => {
      const button = Array.from(element.querySelectorAll("button")).find((item) => item.textContent?.trim() === label);
      expect(button).toBeDefined();
      button?.click();
      fixture.detectChanges();
    };
    return { state, fixture, element, click, listBankTransfers, reviewBankTransfer };
  }

  it("requires explicit confirmation and reuses the retry key after a lost response", async () => {
    const { element, fixture, click, reviewBankTransfer } = await render();
    expect(element.textContent).toContain("TRANSFER-1");
    click("Review approval");
    expect(reviewBankTransfer).not.toHaveBeenCalled();
    click("Confirm transfer");
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain("The review could not be confirmed");
    });
    click("Confirm transfer");
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain("Transfer confirmed by the server");
    });
    expect(reviewBankTransfer.mock.calls).toEqual([
      [payment.id, { action: "approve" }, retryKey],
      [payment.id, { action: "approve" }, retryKey],
    ]);
    expect(crypto.randomUUID).toHaveBeenCalledTimes(1);
  });

  it("keeps transfer data unavailable for a role without the reconciliation capability", async () => {
    const { element, listBankTransfers, reviewBankTransfer } = await render(["payment.read"]);
    expect(listBankTransfers).not.toHaveBeenCalled();
    expect(reviewBankTransfer).not.toHaveBeenCalled();
    expect(element.textContent).not.toContain("TRANSFER-1");
  });
});
