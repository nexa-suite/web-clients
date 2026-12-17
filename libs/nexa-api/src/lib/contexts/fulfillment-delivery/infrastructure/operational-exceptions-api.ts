import { HttpClient, HttpHeaders } from "@angular/common/http";
import { Injectable, inject } from "@angular/core";
import { Observable, map } from "rxjs";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";
import {
  NEXA_OPERATIONAL_EXCEPTIONS_API_PATH,
  type OperationalExceptionAssignee,
  type OperationalExceptionAssignmentRequest,
  type OperationalExceptionFollowUpRequest,
  type OperationalExceptionMutationResult,
  type OperationalExceptionReasonRequest,
  type OperationalExceptionSnapshot,
} from "../contracts/operational-exceptions.contracts";
import type { FulfillmentResourceResponseFor } from "../contracts/fulfillment-delivery.contracts";

/** Coordination transport for BOM operational exceptions; never changes Delivery or stock outcomes. */
@Injectable({ providedIn: "root" })
export class NexaOperationalExceptionsApi {
  private readonly http = inject(HttpClient);
  private readonly configuration = inject(NEXA_API_HTTP_CONFIGURATION);

  list(): Observable<OperationalExceptionSnapshot> {
    return this.http.get<OperationalExceptionSnapshot>(
      `${this.configuration.apiBaseUrl}${NEXA_OPERATIONAL_EXCEPTIONS_API_PATH}`,
    );
  }

  listAssignees(exceptionId: string): Observable<readonly OperationalExceptionAssignee[]> {
    return this.http.get<readonly OperationalExceptionAssignee[]>(
      `${this.exceptionPath(exceptionId)}/assignees`,
    );
  }

  claim(
    exceptionId: string,
    etag: string,
    idempotencyKey: string,
    request: OperationalExceptionReasonRequest,
  ): Observable<FulfillmentResourceResponseFor<OperationalExceptionMutationResult>> {
    return this.mutate(`${this.exceptionPath(exceptionId)}/claims`, etag, idempotencyKey, request);
  }

  assign(
    exceptionId: string,
    etag: string,
    idempotencyKey: string,
    request: OperationalExceptionAssignmentRequest,
  ): Observable<FulfillmentResourceResponseFor<OperationalExceptionMutationResult>> {
    return this.mutate(`${this.exceptionPath(exceptionId)}/assignments`, etag, idempotencyKey, request);
  }

  followUp(
    exceptionId: string,
    etag: string,
    idempotencyKey: string,
    request: OperationalExceptionFollowUpRequest,
  ): Observable<FulfillmentResourceResponseFor<OperationalExceptionMutationResult>> {
    return this.mutate(`${this.exceptionPath(exceptionId)}/follow-ups`, etag, idempotencyKey, request);
  }

  resolve(
    exceptionId: string,
    etag: string,
    idempotencyKey: string,
    request: OperationalExceptionReasonRequest,
  ): Observable<FulfillmentResourceResponseFor<OperationalExceptionMutationResult>> {
    return this.mutate(`${this.exceptionPath(exceptionId)}/resolutions`, etag, idempotencyKey, request);
  }

  close(
    exceptionId: string,
    etag: string,
    idempotencyKey: string,
    request: OperationalExceptionReasonRequest,
  ): Observable<FulfillmentResourceResponseFor<OperationalExceptionMutationResult>> {
    return this.mutate(`${this.exceptionPath(exceptionId)}/closures`, etag, idempotencyKey, request);
  }

  private mutate(
    url: string,
    etag: string,
    idempotencyKey: string,
    body: unknown,
  ): Observable<FulfillmentResourceResponseFor<OperationalExceptionMutationResult>> {
    if (!etag.trim()) {
      throw new Error("A current Delivery ETag is required for operational exception coordination.");
    }
    if (!idempotencyKey.trim() || idempotencyKey.length > 160) {
      throw new Error("A valid operational exception Idempotency-Key is required.");
    }
    const headers = new HttpHeaders({
      "If-Match": etag,
      "Idempotency-Key": idempotencyKey,
    });
    return this.http
      .post<OperationalExceptionMutationResult>(url, body, { headers, observe: "response" })
      .pipe(
        map((response) => {
          if (!response.body) {
            throw new Error("Operational exception coordination response body is missing.");
          }
          return { body: response.body, etag: response.headers.get("ETag") };
        }),
      );
  }

  private exceptionPath(exceptionId: string): string {
    const trimmed = exceptionId.trim();
    if (!trimmed) throw new Error("Operational exception ID is required.");
    return `${this.configuration.apiBaseUrl}${NEXA_OPERATIONAL_EXCEPTIONS_API_PATH}/${encodeURIComponent(trimmed)}`;
  }
}
