import { HttpClient } from "@angular/common/http";
import { Injectable, inject } from "@angular/core";
import { Observable } from "rxjs";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";

export interface BuyerSalesMessage {
  readonly id: string;
  readonly clientAccountId: string;
  readonly buyerMembershipId: string;
  readonly senderMembershipId: string;
  readonly senderKind: "BUYER" | "SALES";
  readonly body: string;
  readonly createdAt: string;
}

export interface BuyerSalesMessagePage {
  readonly items: readonly BuyerSalesMessage[];
  readonly nextAfterMessageId: string | null;
  readonly hasMore: boolean;
}

@Injectable({ providedIn: "root" })
export class NexaBuyerSalesMessagesApi {
  private readonly http = inject(HttpClient);
  private readonly configuration = inject(NEXA_API_HTTP_CONFIGURATION);

  listBuyer(afterMessageId?: string): Observable<BuyerSalesMessagePage> {
    return this.list("/buyer/messages", afterMessageId);
  }

  sendBuyer(body: string, idempotencyKey: string): Observable<BuyerSalesMessage> {
    return this.send("/buyer/messages", { body }, idempotencyKey);
  }

  listForAccount(clientAccountId: string, afterMessageId?: string): Observable<BuyerSalesMessagePage> {
    return this.list(this.accountPath(clientAccountId), afterMessageId);
  }

  sendForAccount(
    clientAccountId: string,
    recipientBuyerMembershipId: string,
    body: string,
    idempotencyKey: string,
  ): Observable<BuyerSalesMessage> {
    return this.send(this.accountPath(clientAccountId), { recipientBuyerMembershipId, body }, idempotencyKey);
  }

  private list(path: string, afterMessageId?: string): Observable<BuyerSalesMessagePage> {
    return this.http.get<BuyerSalesMessagePage>(this.configuration.apiBaseUrl + path, {
      params: afterMessageId ? { afterMessageId } : {},
    });
  }

  private send(path: string, body: object, idempotencyKey: string): Observable<BuyerSalesMessage> {
    return this.http.post<BuyerSalesMessage>(this.configuration.apiBaseUrl + path, body, {
      headers: { "Idempotency-Key": idempotencyKey },
    });
  }

  private accountPath(clientAccountId: string): string {
    return `/client-accounts/${encodeURIComponent(clientAccountId)}/messages`;
  }
}
