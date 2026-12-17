import { HttpClient } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";
import type { AuditPageResponse } from "../contracts/audit-viewer.contracts";

const DEFAULT_AUDIT_LIMIT = 10;
const MIN_AUDIT_LIMIT = 1;
const MAX_AUDIT_LIMIT = 100;

@Injectable({ providedIn: "root" })
export class NexaAuditViewerApi {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = inject(NEXA_API_HTTP_CONFIGURATION).apiBaseUrl;
  private readonly url = this.baseUrl + "/audit-logs";

  list(limit = DEFAULT_AUDIT_LIMIT) {
    const normalized = Number.isFinite(limit)
      ? Math.trunc(limit)
      : DEFAULT_AUDIT_LIMIT;
    const clampedLimit = Math.min(
      MAX_AUDIT_LIMIT,
      Math.max(MIN_AUDIT_LIMIT, normalized),
    );
    return this.http.get<AuditPageResponse>(this.url, {
      params: { limit: clampedLimit },
    });
  }
}
