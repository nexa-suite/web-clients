import { HttpClient, HttpHeaders } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";

export interface OwnProfileDetails {
  readonly displayName: string;
  readonly phone: string | null;
  readonly preferredLanguage: string;
  readonly timezone: string;
}

export interface OwnProfileResponse extends OwnProfileDetails {
  readonly email: string;
  readonly version: number;
}

@Injectable({ providedIn: "root" })
export class NexaOwnProfileApi {
  private readonly http = inject(HttpClient);
  private readonly url = inject(NEXA_API_HTTP_CONFIGURATION).apiBaseUrl + "/me/profile";

  read() {
    return this.http.get<OwnProfileResponse>(this.url);
  }

  update(details: OwnProfileDetails, version: number) {
    if (!Number.isSafeInteger(version) || version < 0) throw new Error("A valid profile version is required.");
    return this.http.patch<OwnProfileResponse>(this.url, details, {
      headers: new HttpHeaders({ "If-Match": `"${version}"` }),
    });
  }
}
