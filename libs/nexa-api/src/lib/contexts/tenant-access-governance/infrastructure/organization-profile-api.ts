import { HttpClient } from "@angular/common/http";
import { Injectable, inject, signal } from "@angular/core";
import { tap } from "rxjs";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";

export interface OrganizationBrand {
  readonly displayName: string;
  readonly logoPngBase64: string | null;
}

export interface OrganizationLegalAddress {
  readonly countryCode: string;
  readonly addressLine: string;
  readonly departmentCode?: string | null;
  readonly provinceCode?: string | null;
  readonly districtCode?: string | null;
  readonly roadType?: string | null;
  readonly streetName?: string | null;
  readonly streetNumber?: string | null;
  readonly interior?: string | null;
  readonly postalCode?: string | null;
  readonly reference?: string | null;
}

export interface OrganizationProfile extends OrganizationBrand {
  readonly legalName: string;
  readonly businessIdentifier: string | null;
  readonly operationCategory: string;
  readonly ruc: string | null;
  readonly legalAddress: OrganizationLegalAddress | null;
  readonly version: number;
}

export function organizationLogoSource(brand: OrganizationBrand | null): string | null {
  const logo = brand?.logoPngBase64;
  return logo && logo.length <= 87_384 && /^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/u.test(logo)
    ? "data:image/png;base64," + logo
    : null;
}

@Injectable({ providedIn: "root" })
export class NexaOrganizationProfileApi {
  private readonly http = inject(HttpClient);
  private readonly url = inject(NEXA_API_HTTP_CONFIGURATION).apiBaseUrl + "/organization";
  private readonly revision = signal(0);
  readonly brandRevision = this.revision.asReadonly();

  brand() {
    return this.http.get<OrganizationBrand>(this.url + "/brand");
  }

  profile() {
    return this.http.get<OrganizationProfile>(this.url);
  }

  update(profile: Omit<OrganizationProfile, "version">, version: number) {
    return this.http.patch<OrganizationProfile>(this.url, profile, { headers: { "If-Match": `"${version}"` } })
      .pipe(tap(() => this.revision.update(current => current + 1)));
  }
}
