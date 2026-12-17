import { HttpClient, HttpHeaders } from "@angular/common/http";
import { Injectable, inject } from "@angular/core";
import { Observable } from "rxjs";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";
import {
  CurrentBuyerAccountResponse,
  BuyerAddressResponse,
  AddressReferenceOption,
  AddressReferenceResource,
  BuyerPersonalAddress,
  BuyerPersonalAddressDetails,
} from "../contracts/buyer-account.contracts";

@Injectable({ providedIn: "root" })
export class NexaBuyerRelationshipsApi {
  private readonly http = inject(HttpClient);
  private readonly configuration = inject(NEXA_API_HTTP_CONFIGURATION);

  listAccountAddresses(
    accountId: string,
  ): Observable<readonly BuyerAddressResponse[]> {
    if (!accountId.trim())
      throw new Error("Current Buyer account is required.");
    return this.http.get<readonly BuyerAddressResponse[]>(
      `${this.configuration.apiBaseUrl}/client-accounts/${encodeURIComponent(accountId)}/addresses`,
    );
  }
  getCurrentAccount(): Observable<CurrentBuyerAccountResponse> {
    return this.http.get<CurrentBuyerAccountResponse>(
      `${this.configuration.apiBaseUrl}/client-accounts/me`,
    );
  }

  private get personalPath(): string {
    return `${this.configuration.apiBaseUrl}/buyer/addresses`;
  }

  listPersonalAddresses(): Observable<readonly BuyerPersonalAddress[]> {
    return this.http.get<readonly BuyerPersonalAddress[]>(this.personalPath);
  }

  savePersonalAddress(label: string, address: BuyerPersonalAddressDetails, current?: BuyerPersonalAddress) {
    const body = { label, address };
    return current
      ? this.http.patch<BuyerPersonalAddress>(this.personalAddressUrl(current), body, this.addressVersion(current))
      : this.http.post<BuyerPersonalAddress>(this.personalPath, { ...body, defaultAddress: false });
  }

  setPersonalAddressDefault(current: BuyerPersonalAddress) {
    return this.http.put<BuyerPersonalAddress>(
      this.personalAddressUrl(current) + "/default", null, this.addressVersion(current),
    );
  }

  removePersonalAddress(current: BuyerPersonalAddress) {
    return this.http.delete<BuyerPersonalAddress>(this.personalAddressUrl(current), this.addressVersion(current));
  }

  listAddressOptions(resource: AddressReferenceResource, parentCode?: string) {
    return this.http.get<readonly AddressReferenceOption[]>(
      `${this.configuration.apiBaseUrl}/reference/${resource}`,
      { params: parentCode ? { parentCode } : {} },
    );
  }

  private personalAddressUrl(current: BuyerPersonalAddress) {
    return `${this.personalPath}/${encodeURIComponent(current.id)}`;
  }

  private addressVersion(current: BuyerPersonalAddress) {
    return { headers: new HttpHeaders({ "If-Match": `"${current.version}"` }) };
  }
}
