import { HttpClient, HttpHeaders, HttpParams } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";
import type { BankTransferReportRequest, PaymentResponse, ReceivablePaymentIntentResponse } from "../contracts/payment-command.contracts";
import type { PaymentHistoryPageResponse } from "../contracts/payment-history.contracts";

@Injectable({ providedIn: "root" })
export class NexaPaymentCommandsApi {
  private readonly http = inject(HttpClient);
  private readonly config = inject(NEXA_API_HTTP_CONFIGURATION);

  createReceivablePaymentIntent(receivableId: string, idempotencyKey: string) {
    if (!receivableId.trim() || !idempotencyKey.trim()) throw new Error("Receivable and retry identity are required.");
    return this.http.post<ReceivablePaymentIntentResponse>(
      `${this.config.apiBaseUrl}/receivables/${encodeURIComponent(receivableId)}/payment-intents`,
      null,
      { headers: new HttpHeaders({ "Idempotency-Key": idempotencyKey }) },
    );
  }

  getPayment(paymentId: string) {
    return this.http.get<PaymentResponse>(
      `${this.config.apiBaseUrl}/payments/${encodeURIComponent(paymentId)}`,
    );
  }

  reportBankTransfer(receivableId: string, request: BankTransferReportRequest, idempotencyKey: string) {
    if (!receivableId.trim() || !idempotencyKey.trim()) throw new Error("Receivable and retry identity are required.");
    return this.http.post<PaymentResponse>(
      `${this.config.apiBaseUrl}/receivables/${encodeURIComponent(receivableId)}/bank-transfer-payments`,
      request,
      { headers: new HttpHeaders({ "Idempotency-Key": idempotencyKey }) },
    );
  }

  listBankTransfers(status: "PROCESSING" | "FAILED" | "SUCCEEDED", page: number) {
    const params = new HttpParams()
      .set("method", "BANK_TRANSFER").set("status", status).set("page", page).set("size", 25);
    return this.http.get<PaymentHistoryPageResponse>(`${this.config.apiBaseUrl}/payments`, { params });
  }

  reviewBankTransfer(paymentId: string, review: BankTransferReview, idempotencyKey: string) {
    if (!paymentId.trim() || !idempotencyKey.trim()) throw new Error("Payment and retry identity are required.");
    return this.http.post<PaymentResponse>(
      `${this.config.apiBaseUrl}/payments/${encodeURIComponent(paymentId)}/bank-transfer/${review.action}`,
      review.action === "reject" ? { reason: review.reason } : null,
      { headers: new HttpHeaders({ "Idempotency-Key": idempotencyKey }) },
    );
  }
}

export type BankTransferReview =
  | { readonly action: "approve" | "reconcile" }
  | { readonly action: "reject"; readonly reason: string };
