import { TestBed } from "@angular/core/testing";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { provideNexaHttp } from "../../../http/nexa-http";
import { NexaPaymentCommandsApi } from "./payment-commands-api";

describe("Payment command transport", () => {
  it("creates a card intent for the server-calculated balance and checks payment by its returned identity", () => {
    TestBed.configureTestingModule({ providers: [
      provideNexaHttp({ apiBaseUrl: "/api/v1", surface: "PORTAL" }), provideHttpClientTesting(),
    ] });
    const http = TestBed.inject(HttpTestingController);
    const api = TestBed.inject(NexaPaymentCommandsApi);
    api.createReceivablePaymentIntent("receivable/1", "retry-1").subscribe();
    const intent = http.expectOne("/api/v1/receivables/receivable%2F1/payment-intents");
    expect(intent.request.method).toBe("POST");
    expect(intent.request.headers.get("Idempotency-Key")).toBe("retry-1");
    expect(intent.request.body).toBeNull();
    intent.flush({ paymentId: "payment/1", status: "REQUIRES_ACTION" });

    api.getPayment("payment/1").subscribe();
    const payment = http.expectOne("/api/v1/payments/payment%2F1");
    expect(payment.request.method).toBe("GET");
    payment.flush({ id: "payment/1", status: "SUCCEEDED" });
    http.verify();
  });

  it("reports only reference and evidence with the stable key; amount and ownership stay server-derived", () => {
    TestBed.configureTestingModule({ providers: [provideNexaHttp({ apiBaseUrl: "/api/v1", surface: "PORTAL" }), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    TestBed.inject(NexaPaymentCommandsApi).reportBankTransfer("receivable/1", { reference: "TRANSFER-1", proofEvidenceId: null }, "retry-1").subscribe();
    const request = http.expectOne("/api/v1/receivables/receivable%2F1/bank-transfer-payments");
    expect(request.request.method).toBe("POST");
    expect(request.request.headers.get("Idempotency-Key")).toBe("retry-1");
    expect(request.request.body).toEqual({ reference: "TRANSFER-1", proofEvidenceId: null });
    request.flush({ status: "PROCESSING" });
    http.verify();
  });
});
