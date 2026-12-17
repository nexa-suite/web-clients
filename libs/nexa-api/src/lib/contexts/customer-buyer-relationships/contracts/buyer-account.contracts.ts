/** Safe authenticated Buyer self response; server resolves the active relationship. */
export interface CurrentBuyerAccountResponse {
  readonly id: string;
  readonly code: string;
  readonly businessName: string;
  readonly commercialName: string | null;
  readonly countryCode: string;
  readonly taxType: string;
  readonly taxValue: string;
  readonly segment: string | null;
  readonly deliveryProfile: string | null;
  readonly paymentCondition: string | null;
  readonly status: string;
  readonly version: number;
  readonly accountType?: "BUSINESS" | "INDIVIDUAL";
}

export interface BuyerAddressResponse {
  readonly id: string;
  readonly clientAccountId: string;
  readonly label: string;
  readonly addressType: string;
  readonly line: string;
  readonly reference: string | null;
  readonly countryCode: string;
  readonly departmentCode: string | null;
  readonly provinceCode: string | null;
  readonly districtCode: string | null;
  readonly recipientName: string | null;
  readonly recipientPhone: string | null;
  readonly roadType: string | null;
  readonly streetName: string | null;
  readonly streetNumber: string | null;
  readonly interior: string | null;
  readonly postalCode: string | null;
  readonly receivingInstructions: string | null;
  readonly receivingHours: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
  readonly placeId: string | null;
  readonly source: string | null;
  readonly defaultAddress: boolean;
  readonly active: boolean;
  readonly version: number;
}

export type BuyerPersonalAddress = Omit<BuyerAddressResponse, "clientAccountId">;
export type BuyerPersonalAddressDetails = Omit<
  BuyerPersonalAddress, "id" | "label" | "defaultAddress" | "active" | "version"
>;
export type AddressReferenceResource = "departments" | "provinces" | "districts" | "road-types";
export interface AddressReferenceOption {
  readonly code: string;
  readonly label: string;
  readonly active: boolean;
}
