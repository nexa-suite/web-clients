import { TestBed } from "@angular/core/testing";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { provideNexaHttp } from "../../../http/nexa-http";
import { NexaBuyerDeliveriesApi } from "./buyer-deliveries-api";

const deliveryId = "00000000-0000-4000-8000-000000000001";

describe("Buyer delivery query transport", () => {
  it("requests server-scoped Delivery pages without a Buyer or Tenant selector", () => {
    TestBed.configureTestingModule({ providers: [provideNexaHttp({ apiBaseUrl: "/api/v1", surface: "PORTAL" }), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    TestBed.inject(NexaBuyerDeliveriesApi).list(2).subscribe();
    const request = http.expectOne(req => req.url === "/api/v1/buyer/deliveries");
    expect(request.request.params.keys().sort()).toEqual(["page", "size"]);
    expect(request.request.params.get("page")).toBe("2");
    expect(request.request.params.get("size")).toBe("25");
    request.flush({ items: [], page: 2, size: 25, total: 0 });
    http.verify();
  });

  it("uses only the Buyer Delivery detail, event, and buyer-receipts routes", () => {
    TestBed.configureTestingModule({ providers: [provideNexaHttp({ apiBaseUrl: "/api/v1", surface: "PORTAL" }), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const api = TestBed.inject(NexaBuyerDeliveriesApi);
    let detailBody: unknown;
    let receiptsBody: unknown;
    api.detail(deliveryId).subscribe((body) => { detailBody = body; });
    api.events(deliveryId).subscribe();
    api.receipts(deliveryId).subscribe((body) => { receiptsBody = body; });
    const detail = http.expectOne(`/api/v1/buyer/deliveries/${deliveryId}`);
    const events = http.expectOne(`/api/v1/buyer/deliveries/${deliveryId}/events`);
    const receipts = http.expectOne(`/api/v1/buyer/deliveries/${deliveryId}/buyer-receipts`);
    expect(detail.request.method).toBe("GET");
    expect(events.request.method).toBe("GET");
    expect(receipts.request.method).toBe("GET");
    detail.flush({
      id: deliveryId,
      salesOrderNumber: "SO-0001",
      status: "DELIVERED",
      proofOfDeliveryId: "00000000-0000-4000-8000-000000000009",
      proofOfDeliveryStatus: "SEALED",
    });
    events.flush([{ type: "HANDED_OVER", occurredAt: "2026-10-09T12:00:00Z" }]);
    receipts.flush([
      {
        id: "00000000-0000-4000-8000-000000000010",
        deliveryId,
        attemptId: "00000000-0000-4000-8000-000000000011",
        decision: "ACCEPTED",
        driverDeliveredQuantity: 3,
        acceptedQuantity: 3,
        reason: null,
        occurredAt: "2026-10-09T13:00:00Z",
        recordedByMembershipId: "00000000-0000-4000-8000-000000000012",
      },
    ]);
    expect(detailBody).toMatchObject({ proofOfDeliveryId: "00000000-0000-4000-8000-000000000009" });
    expect(receiptsBody).toHaveLength(1);
    http.verify();
  });

  it("reads the authorized live-location projection for one delivery", () => {
    TestBed.configureTestingModule({ providers: [provideNexaHttp({ apiBaseUrl: "/api/v1", surface: "PORTAL" }), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    TestBed.inject(NexaBuyerDeliveriesApi).liveLocation(deliveryId).subscribe();
    const request = http.expectOne(`/api/v1/buyer/deliveries/${deliveryId}/live-location`);
    expect(request.request.method).toBe("GET");
    request.flush({
      deliveryId,
      location: {
        sampleId: "00000000-0000-4000-8000-000000000002",
        latitude: -12.0464,
        longitude: -77.0428,
        accuracyMeters: 5,
        capturedAt: "2026-10-09T12:00:00Z",
        expiresAt: "2026-10-09T12:15:00Z",
      },
    });
    http.verify();
  });

  it("rejects an identifier that cannot match the API UUID route", () => {
    TestBed.configureTestingModule({ providers: [provideNexaHttp({ apiBaseUrl: "/api/v1", surface: "PORTAL" }), provideHttpClientTesting()] });
    const http = TestBed.inject(HttpTestingController);
    const api = TestBed.inject(NexaBuyerDeliveriesApi);
    expect(() => api.detail("delivery/1")).toThrowError("A valid Delivery ID is required.");
    expect(() => api.events(" ")).toThrowError("A valid Delivery ID is required.");
    expect(() => api.receipts("invalid-id")).toThrowError("A valid Delivery ID is required.");
    http.verify();
  });
});
