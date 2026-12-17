import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, convertToParamMap, provideRouter } from "@angular/router";
import { of } from "rxjs";
import { PORTAL_DELIVERY_MAP_CONFIGURATION, type PortalDeliveryMapConfiguration } from "../../../core/portal-delivery-map-configuration";
import { PortalSessionStore } from "../../tenant-access-governance/application/public-api";
import { BuyerDeliveriesStore } from "../application/buyer-deliveries.store";
import { BuyerDeliveriesPageComponent } from "./buyer-deliveries-page.component";
import { BuyerDeliveryDetailPageComponent } from "./buyer-delivery-detail-page.component";

describe("Buyer delivery presentation pages", () => {
  const lease = {
    epoch: 1,
    scope: {
      userId: "buyer-user",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      membershipId: "buyer-membership-1",
      surface: "PORTAL" as const,
    },
  };
  const deliveryId = "11111111-1111-4111-8111-111111111111";
  const mapConfiguration: PortalDeliveryMapConfiguration = {
    tileUrlTemplate: "https://tiles.example.test/{z}/{x}/{y}.png",
    attribution: "Test map",
    attributionUrl: null,
  };

  function sessionProvider(permissions: readonly string[]) {
    return {
      provide: PortalSessionStore,
      useValue: {
        state: signal({
          status: "authenticated",
          session: {
            surface: "PORTAL",
            user: { userId: "buyer-user" },
            tenant: { tenantId: "tenant-1" },
            workspace: { workspaceId: "workspace-1" },
            membership: {
              membershipId: "buyer-membership-1",
              roles: ["BUYER"],
              permissions,
            },
          },
        }),
        captureSessionLease: vi.fn(() => lease),
        isSessionLeaseCurrent: vi.fn(() => true),
      },
    };
  }

  it("renders unconfirmed refresh warning and filters deliveries on the current page", () => {
    const storeState = signal({
      lease,
      loading: false,
      error: null,
      refreshWarning: "Latest delivery refresh could not be confirmed. Showing the last confirmed supplier snapshot.",
      page: {
        items: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            salesOrderNumber: "SO-1001",
            status: "DISPATCHED",
            destination: "Lima",
            scheduledAt: "2026-10-20T14:00:00Z",
            dispatchedAt: "2026-10-20T13:00:00Z",
            deliveredAt: null,
            proofOfDeliveryStatus: null,
            updatedAt: "2026-10-20T14:00:00Z",
          },
          {
            id: "22222222-2222-4222-8222-222222222222",
            salesOrderNumber: "SO-2002",
            status: "DELIVERED",
            destination: "Callao",
            scheduledAt: null,
            dispatchedAt: null,
            deliveredAt: "2026-10-21T16:00:00Z",
            proofOfDeliveryStatus: "SEALED",
            updatedAt: "2026-10-21T16:00:00Z",
          },
        ],
        page: 0,
        size: 25,
        total: 2,
      },
      deliveryId: null,
      detail: null,
      events: [],
      liveLocation: null,
      liveTrackingTerminal: false,
    });

    TestBed.configureTestingModule({
      imports: [BuyerDeliveriesPageComponent],
      providers: [
        provideRouter([]),
        sessionProvider(["buyer.tracking.read"]),
        {
          provide: BuyerDeliveriesStore,
          useValue: {
            state: storeState,
            list: vi.fn().mockResolvedValue(undefined),
            refreshListForPolling: vi.fn(() => of(true)),
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(BuyerDeliveriesPageComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("Latest delivery refresh could not be confirmed");
    expect(fixture.nativeElement.textContent).toContain("Order SO-1001");
    expect(fixture.nativeElement.textContent).toContain("Order SO-2002");

    const input = fixture.nativeElement.querySelector('input[type="search"]') as HTMLInputElement;
    input.value = "SO-2002";
    input.dispatchEvent(new Event("input"));
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain("Order SO-1001");
    expect(fixture.nativeElement.textContent).toContain("Order SO-2002");
  });

  function createDetailFixture({
    status = "IN_TRANSIT",
    eventType = "DELIVERY_DISPATCHED",
    proofOfDeliveryStatus = "CAPTURED" as string | null,
    proofOfDeliveryId = null as string | null,
    receipts = [] as readonly import("@nexa/api").BuyerDeliveryReceiptResponse[],
    podDocuments = [] as readonly import("@nexa/api").BusinessDocumentResponse[],
    podDocumentsStatus = "idle" as "idle" | "loading" | "ready" | "error",
    location = null as import("@nexa/api").BuyerDeliveryLocationSample | null,
    configuration = null as PortalDeliveryMapConfiguration | null,
    permissions = ["buyer.tracking.read"],
  } = {}) {
    const storeState = signal({
      lease,
      loading: false,
      error: null,
      refreshWarning: null,
      page: null,
      deliveryId,
      detail: {
        id: deliveryId,
        salesOrderNumber: "SO-1001",
        status,
        destination: "Lima Cold Depot",
        scheduledAt: "2026-10-20T14:00:00Z",
        dispatchedAt: "2026-10-20T13:00:00Z",
        deliveredAt: null,
        proofOfDeliveryId,
        proofOfDeliveryStatus,
        updatedAt: "2026-10-20T15:00:00Z",
      },
      events: [{ type: eventType, occurredAt: "2026-10-20T13:00:00Z" }],
      receipts,
      receiptsError: false,
      podDocuments,
      podDocumentsStatus,
      liveLocation: location,
      liveLocationLoading: false,
      liveTrackingTerminal: false,
    });

    TestBed.configureTestingModule({
      imports: [BuyerDeliveryDetailPageComponent],
      providers: [
        provideRouter([]),
        sessionProvider(permissions),
        { provide: PORTAL_DELIVERY_MAP_CONFIGURATION, useValue: configuration },
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(convertToParamMap({ id: deliveryId })),
          },
        },
        {
          provide: BuyerDeliveriesStore,
          useValue: {
            state: storeState,
            detail: vi.fn().mockResolvedValue(undefined),
            refreshDetailForPolling: vi.fn(() => of(true)),
            clearDeliveryState: vi.fn(),
            clearForStaleScope: vi.fn(),
          },
        },
      ],
    });

    return TestBed.createComponent(BuyerDeliveryDetailPageComponent);
  }

  it("renders partial delivery, the last confirmed update and capability-gated links", async () => {
    const fixture = createDetailFixture({
      status: "PARTIALLY_DELIVERED",
      permissions: ["buyer.tracking.read", "buyer.order.read", "document.read"],
    });
    await fixture.whenStable();
    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("Partial delivery reported by the supplier");
    expect(text).toContain("Related documents");
    expect(text).toContain("Delivery Dispatched");
    expect(fixture.nativeElement.querySelector("header time")?.dateTime).toBe("2026-10-20T15:00:00Z");
    expect(fixture.nativeElement.querySelector('a[href="/orders"]')?.textContent).toBe("My orders");
  });

  it.each([
    ["ATTEMPT_FAILED", "A new attempt is possible."],
    ["ATTEMPT_REFUSED", "Delivery refused"],
    ["ATTEMPT_ABSENT", "No one was available to receive the order"],
  ])("explains %s without assuming a successful or closed delivery", async (eventType, message) => {
    const fixture = createDetailFixture({ status: "FAILED", eventType, proofOfDeliveryStatus: null });
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain(message);
    expect(fixture.nativeElement.textContent).not.toContain("This delivery is closed");
    expect(fixture.nativeElement.querySelector(".delivery-live-map")).toBeNull();
  });

  it("keeps delivery history visible without GPS or access to orders", async () => {
    const fixture = createDetailFixture({ configuration: mapConfiguration });
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector(".delivery-live-map")).toBeNull();
    expect(fixture.nativeElement.querySelector('a[href="/orders"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain("Live location is unavailable");
    expect(fixture.nativeElement.textContent).toContain("Delivery Dispatched");
  });

  it("falls back to recorded time and accuracy when a map tile fails", async () => {
    const location = {
      sampleId: "sample",
      latitude: -12.0464,
      longitude: -77.0428,
      accuracyMeters: 18,
      capturedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    };
    const fixture = createDetailFixture({ location, configuration: mapConfiguration });
    await fixture.whenStable();

    const tile = fixture.nativeElement.querySelector(".delivery-live-map img") as HTMLImageElement;
    expect(tile).toBeTruthy();
    tile.dispatchEvent(new Event("error"));
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector(".delivery-live-map")).toBeNull();
    expect(fixture.nativeElement.textContent).toContain("The map could not load");
    expect(fixture.nativeElement.textContent).toContain("accuracy ±18 m");
    expect(fixture.nativeElement.textContent).toContain("Delivery Dispatched");
  });

  it("hides the GPS sample at the display deadline without a polling response", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const location = {
      sampleId: "sample",
      latitude: -12.0464,
      longitude: -77.0428,
      accuracyMeters: 18,
      capturedAt: new Date(Date.now() - 119_000).toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    };

    try {
      const fixture = createDetailFixture({ location, configuration: mapConfiguration });
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector(".delivery-live-map")).toBeTruthy();

      await vi.advanceTimersByTimeAsync(1_000);
      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector(".delivery-live-map")).toBeNull();
      expect(fixture.nativeElement.textContent).not.toContain("accuracy ±18 m");
      expect(fixture.nativeElement.textContent).toContain("The last driver location is no longer current");
      expect(fixture.nativeElement.textContent).toContain("Delivery Dispatched");
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders PARTIAL delivery honesty, buyer receipts, and authorized sealed POD document link", async () => {
    const fixture = createDetailFixture({
      status: "PARTIAL",
      proofOfDeliveryStatus: "SEALED",
      proofOfDeliveryId: "pod-sealed-1",
      permissions: ["buyer.tracking.read", "buyer.order.read", "document.read"],
      receipts: [
        {
          id: "receipt-1",
          deliveryId,
          attemptId: "attempt-1",
          decision: "DISPUTED",
          driverDeliveredQuantity: 5,
          acceptedQuantity: 3,
          reason: "2 crates arrived damaged",
          occurredAt: "2026-10-20T16:00:00Z",
          recordedByMembershipId: "buyer-membership-1",
        },
      ],
      podDocumentsStatus: "ready",
      podDocuments: [
        {
          id: "doc-pod-99",
          clientAccountId: "acct-1",
          subjectType: "PROOF_OF_DELIVERY",
          subjectId: "pod-sealed-1",
          documentType: "POD_REPORT",
          documentNumber: "POD-2026-99",
          version: 1,
          status: "GENERATED",
          format: "PDF",
          storageObjectKey: null,
          checksumSha256: null,
          contentType: "application/pdf",
          byteSize: 1024,
          generatedAt: "2026-10-20T16:05:00Z",
          failureCode: null,
          failureDetail: null,
          createdAt: "2026-10-20T16:04:00Z",
          updatedAt: "2026-10-20T16:05:00Z",
          replacementOfDocumentId: null,
        },
      ],
    });
    await fixture.whenStable();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("Partial delivery reported by the supplier: this order is not completed yet");
    expect(text).toContain("Buyer receipt");
    expect(text).toContain("Discrepancy reported");
    expect(text).toContain("2 crates arrived damaged");
    expect(text).toContain("Proof of delivery document");
    const docLink = fixture.nativeElement.querySelector('a[href="/documents/doc-pod-99"]');
    expect(docLink?.textContent).toContain("Open proof of delivery");
    expect(fixture.nativeElement.querySelector("details.nexa-references")?.hasAttribute("open")).toBe(false);
  });

  it("shows honest pending status while a sealed POD document is still generating", async () => {
    const fixture = createDetailFixture({
      status: "DELIVERED",
      proofOfDeliveryStatus: "SEALED",
      proofOfDeliveryId: "pod-sealed-2",
      permissions: ["buyer.tracking.read", "document.read"],
      podDocumentsStatus: "ready",
      podDocuments: [],
    });
    await fixture.whenStable();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("Proof of delivery document");
    expect(text).toContain("still being generated");
    expect(fixture.nativeElement.textContent).toContain("Refresh document");
  });

  it("hides Proof of delivery document section when document.read is absent and shows PARTIAL honesty on deliveries list", async () => {
    const detailFixture = createDetailFixture({
      status: "DELIVERED",
      proofOfDeliveryStatus: "SEALED",
      proofOfDeliveryId: "pod-sealed-3",
      permissions: ["buyer.tracking.read"],
      podDocumentsStatus: "ready",
      podDocuments: [],
    });
    await detailFixture.whenStable();
    expect(detailFixture.nativeElement.querySelector('[data-testid="buyer-pod-document-section"]')).toBeNull();

    TestBed.resetTestingModule();
    const listStoreState = signal({
      lease,
      loading: false,
      error: null,
      refreshWarning: null,
      page: {
        items: [
          {
            id: "33333333-3333-4333-8333-333333333333",
            salesOrderNumber: "SO-3003",
            status: "PARTIAL",
            destination: "Lima",
            scheduledAt: null,
            dispatchedAt: "2026-10-20T13:00:00Z",
            deliveredAt: null,
            proofOfDeliveryStatus: null,
            updatedAt: "2026-10-20T14:00:00Z",
          },
        ],
        page: 0,
        size: 25,
        total: 1,
      },
      deliveryId: null,
      detail: null,
      events: [],
      receipts: [],
      receiptsError: false,
      podDocuments: [],
      podDocumentsStatus: "idle" as const,
      liveLocation: null,
      liveLocationLoading: false,
      liveTrackingTerminal: false,
    });
    TestBed.configureTestingModule({
      imports: [BuyerDeliveriesPageComponent],
      providers: [
        provideRouter([]),
        sessionProvider(["buyer.tracking.read"]),
        {
          provide: BuyerDeliveriesStore,
          useValue: {
            state: listStoreState,
            list: vi.fn().mockResolvedValue(undefined),
            refreshListForPolling: vi.fn(() => of(true)),
          },
        },
      ],
    });
    const listFixture = TestBed.createComponent(BuyerDeliveriesPageComponent);
    listFixture.detectChanges();
    expect(listFixture.nativeElement.textContent).toContain("Partial delivery: this order is not completed yet");
  });

  it("renders prominent map hero with live map, attribution link, destination, status, and last update", async () => {
    const location = {
      sampleId: "sample-live-1",
      latitude: -12.0464,
      longitude: -77.0428,
      accuracyMeters: 14,
      capturedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    };
    const attributedConfig: PortalDeliveryMapConfiguration = {
      tileUrlTemplate: "https://tiles.example.test/{z}/{x}/{y}.png",
      attribution: "© OpenStreetMap contributors",
      attributionUrl: "https://www.openstreetmap.org/copyright",
    };

    const fixture = createDetailFixture({
      status: "IN_TRANSIT",
      location,
      configuration: attributedConfig,
    });
    await fixture.whenStable();

    const hero = fixture.nativeElement.querySelector('[data-testid="delivery-map-hero"]') as HTMLElement | null;
    expect(hero).toBeTruthy();
    expect(hero?.querySelector(".delivery-live-map")).toBeTruthy();
    const attributionLink = hero?.querySelector('a[href="https://www.openstreetmap.org/copyright"]') as HTMLAnchorElement | null;
    expect(attributionLink?.textContent).toContain("© OpenStreetMap contributors");
    expect(hero?.textContent).toContain("Lima Cold Depot");
    expect(hero?.textContent).toContain("In Transit");
    expect(hero?.querySelector("header time")?.getAttribute("datetime")).toBe("2026-10-20T15:00:00Z");
  });

  it("hides live map and renders stale location fallback in hero when GPS sample is older than 120s", async () => {
    const staleLocation = {
      sampleId: "sample-stale-1",
      latitude: -12.0464,
      longitude: -77.0428,
      accuracyMeters: 22,
      capturedAt: new Date(Date.now() - 125_000).toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
    };

    const fixture = createDetailFixture({
      status: "IN_TRANSIT",
      location: staleLocation,
      configuration: mapConfiguration,
    });
    await fixture.whenStable();

    const hero = fixture.nativeElement.querySelector('[data-testid="delivery-map-hero"]') as HTMLElement | null;
    expect(hero).toBeTruthy();
    expect(hero?.querySelector(".delivery-live-map")).toBeNull();
    const staleNotice = hero?.querySelector('[data-testid="delivery-location-stale"]') as HTMLElement | null;
    expect(staleNotice).toBeTruthy();
    expect(staleNotice?.textContent).toContain("The last driver location is no longer current");
    expect(hero?.textContent).toContain("In Transit");
    expect(fixture.nativeElement.textContent).toContain("Delivery Dispatched");
  });

  it.each([
    { documentType: "POD_REPORT", hasProofLink: true },
    { documentType: "DELIVERY_NOTE", hasProofLink: false },
  ])("shows a proof of delivery link for $documentType: $hasProofLink", async ({ documentType, hasProofLink }) => {
    const fixture = createDetailFixture({
      status: "DELIVERED",
      proofOfDeliveryStatus: "SEALED",
      proofOfDeliveryId: "pod-sealed-hero-1",
      permissions: ["buyer.tracking.read", "document.read"],
      podDocumentsStatus: "ready",
      podDocuments: [
        {
          id: "doc-pod-hero-1",
          clientAccountId: "acct-1",
          subjectType: "PROOF_OF_DELIVERY",
          subjectId: "pod-sealed-hero-1",
          documentType,
          documentNumber: "POD-2026-101",
          version: 1,
          status: "GENERATED",
          format: "PDF",
          storageObjectKey: null,
          checksumSha256: null,
          contentType: "application/pdf",
          byteSize: 2048,
          generatedAt: "2026-10-20T16:05:00Z",
          failureCode: null,
          failureDetail: null,
          createdAt: "2026-10-20T16:04:00Z",
          updatedAt: "2026-10-20T16:05:00Z",
          replacementOfDocumentId: null,
        },
      ],
    });
    await fixture.whenStable();

    const hero = fixture.nativeElement.querySelector('[data-testid="delivery-map-hero"]') as HTMLElement | null;
    expect(hero).toBeTruthy();
    const heroPodLink = hero?.querySelector('a[href="/documents/doc-pod-hero-1"]') as HTMLAnchorElement | null;
    const documentSection = fixture.nativeElement.querySelector('[data-testid="buyer-pod-document-section"]') as HTMLElement;
    const sectionPodLink = documentSection.querySelector('a[href="/documents/doc-pod-hero-1"]');
    expect(Boolean(heroPodLink)).toBe(hasProofLink);
    expect(Boolean(sectionPodLink)).toBe(hasProofLink);
    if (hasProofLink) expect(heroPodLink?.textContent).toContain("Open proof of delivery");
  });
});
