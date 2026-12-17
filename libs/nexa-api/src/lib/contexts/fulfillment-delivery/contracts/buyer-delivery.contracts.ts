/** Buyer-safe Delivery projection; the API derives account scope from authority. */
export interface BuyerDeliveryResponse {
  readonly id: string;
  readonly salesOrderNumber: string;
  readonly salesOrderStatus?: string | null;
  readonly status: string;
  readonly destination: string | null;
  readonly scheduledAt: string | null;
  readonly dispatchedAt: string | null;
  readonly deliveredAt: string | null;
  readonly proofOfDeliveryId?: string | null;
  readonly proofOfDeliveryStatus: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}
export interface BuyerDeliveryPageResponse {
  readonly items: readonly BuyerDeliveryResponse[];
  readonly page: number;
  readonly size: number;
  readonly total: number;
}
export interface BuyerDeliveryEventResponse {
  readonly type: string;
  readonly occurredAt: string;
}

/** Buyer-confirmed receipt or reported discrepancy recorded for a Delivery attempt. */
export interface BuyerDeliveryReceiptResponse {
  readonly id: string;
  readonly deliveryId: string;
  readonly attemptId: string;
  readonly decision: "ACCEPTED" | "DISPUTED" | string;
  readonly driverDeliveredQuantity: number;
  readonly acceptedQuantity: number;
  readonly reason: string | null;
  readonly occurredAt: string;
  readonly recordedByMembershipId: string;
}

/** Current, server-authorized location sample for an active Buyer Delivery. */
export interface BuyerDeliveryLiveLocationResponse {
  readonly deliveryId: string;
  readonly location: BuyerDeliveryLocationSample | null;
}

export interface BuyerDeliveryLocationSample {
  readonly sampleId: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracyMeters: number;
  readonly capturedAt: string;
  readonly expiresAt: string;
}
