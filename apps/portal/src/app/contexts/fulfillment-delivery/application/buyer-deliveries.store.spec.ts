import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { firstValueFrom, of, Subject, throwError, type Observable } from "rxjs";
import {
  NexaApiError,
  NexaBusinessDocumentsApi,
  NexaBuyerDeliveriesApi,
  type BusinessDocumentPageResponse,
  type BuyerDeliveryLiveLocationResponse,
  type BuyerDeliveryPageResponse,
  type BuyerDeliveryReceiptResponse,
} from "@nexa/api";
import { PortalSessionStore, type PortalSessionLease } from "../../tenant-access-governance/application/public-api";
import { BuyerDeliveriesStore } from "./buyer-deliveries.store";

describe("Buyer deliveries authority fencing", () => {
  const lease: PortalSessionLease = { epoch: 1, scope: { userId: "buyer", tenantId: "tenant", workspaceId: "workspace", membershipId: "member", surface: "PORTAL" } };
  const page: BuyerDeliveryPageResponse = { items: [], page: 0, size: 25, total: 0 };
  const delivery = {
    id: "00000000-0000-4000-8000-000000000001",
    salesOrderNumber: "SO-0001",
    status: "DISPATCHED",
    destination: "Sucursal principal",
    scheduledAt: null,
    dispatchedAt: "2026-10-09T12:00:00Z",
    deliveredAt: null,
    proofOfDeliveryStatus: null,
    version: 3,
    createdAt: "2026-10-09T11:00:00Z",
    updatedAt: "2026-10-09T12:05:00Z",
  };
  const liveLocation: BuyerDeliveryLiveLocationResponse = {
    deliveryId: "00000000-0000-4000-8000-000000000001",
    location: {
      sampleId: "00000000-0000-4000-8000-000000000002",
      latitude: -12.0464,
      longitude: -77.0428,
      accuracyMeters: 5,
      capturedAt: "2026-10-09T12:00:00Z",
      expiresAt: "2099-10-09T12:15:00Z",
    },
  };
  const history = [{ type: "HANDED_OVER", occurredAt: "2026-10-09T12:00:00Z" }];
  let active: ReturnType<typeof signal<boolean>>;
  let list: ReturnType<typeof vi.fn>;
  let detail: ReturnType<typeof vi.fn>;
  let events: ReturnType<typeof vi.fn>;
  let readLiveLocation: ReturnType<typeof vi.fn>;
  let expire: ReturnType<typeof vi.fn>;
  let invalidate: ReturnType<typeof vi.fn>;
  let store: BuyerDeliveriesStore;
  beforeEach(() => {
    active = signal(true);
    list = vi.fn(() => of(page));
    detail = vi.fn(() => of(delivery));
    events = vi.fn(() => of(history));
    readLiveLocation = vi.fn(() => of(liveLocation));
    expire = vi.fn();
    invalidate = vi.fn();
    TestBed.configureTestingModule({ providers: [
      { provide: NexaBuyerDeliveriesApi, useValue: { list, detail, events, liveLocation: readLiveLocation } },
      { provide: PortalSessionStore, useValue: { captureSessionLease: () => active() ? lease : null, isSessionLeaseCurrent: () => active(), expireSessionIfCurrent: expire, invalidateContextIfCurrent: invalidate } },
    ] });
    store = TestBed.inject(BuyerDeliveriesStore);
  });
  it("loads the API detail and Buyer-safe history for the selected delivery", async () => {
    await store.detail(delivery.id);
    expect(detail).toHaveBeenCalledWith(delivery.id);
    expect(events).toHaveBeenCalledWith(delivery.id);
    expect(readLiveLocation).toHaveBeenCalledWith(delivery.id);
    expect(store.state()?.detail?.status).toBe("DISPATCHED");
    expect(store.state()?.detail?.proofOfDeliveryStatus).toBeNull();
    expect(store.state()?.events).toEqual(history);
    expect(store.state()?.liveLocation?.sampleId).toBe(liveLocation.location?.sampleId);
  });
  it("does not request a live location outside dispatched or in-transit status", async () => {
    detail.mockReturnValueOnce(of({ ...delivery, status: "SCHEDULED" }));

    await store.detail(delivery.id);

    expect(readLiveLocation).not.toHaveBeenCalled();
    expect(store.state()?.liveLocation).toBeNull();
  });

  it("shows confirmed delivery information while live location is still pending", async () => {
    const response = new Subject<BuyerDeliveryLiveLocationResponse>();
    readLiveLocation.mockReturnValueOnce(response);

    const pending = store.detail(delivery.id);
    await vi.waitFor(() => expect(store.state()?.liveLocationLoading).toBe(true));
    expect(store.state()?.detail?.status).toBe("DISPATCHED");
    expect(store.state()?.events).toEqual(history);
    expect(store.state()?.loading).toBe(false);

    await expect(firstValueFrom(store.refreshDetailForPolling(delivery.id, lease))).resolves.toBe(true);
    expect(readLiveLocation).toHaveBeenCalledTimes(1);
    response.error(new Error("Temporary network interruption"));
    await pending;
    expect(store.state()?.detail?.status).toBe("DISPATCHED");
    expect(store.state()?.refreshWarning).toBeTruthy();
    expect(store.state()?.liveLocationLoading).toBe(false);
  });
  it("masks loaded delivery facts when authority changes", async () => {
    await store.detail(delivery.id);
    active.set(false);
    expect(store.state()).toBeNull();
  });
  it("ignores a previous page that completes after a newer query", async () => {
    const previous = new Subject<BuyerDeliveryPageResponse>();
    list.mockReturnValueOnce(previous);
    const pending = store.list(0);
    list.mockReturnValueOnce(of({ ...page, page: 1 }));
    await store.list(1);
    previous.next(page);
    await pending;
    expect(store.state()?.page?.page).toBe(1);
  });
  it("does not expire a replacement session after a stale response", async () => {
    const response = new Subject<BuyerDeliveryPageResponse>();
    list.mockReturnValue(response);
    const pending = store.list();
    active.set(false);
    response.error(new NexaApiError("unauthenticated", 401, null));
    await pending;
    expect(expire).not.toHaveBeenCalled();
    expect(store.state()).toBeNull();
  });
  it("invalidates only the captured context on ACCESS_CONTEXT_INVALID", async () => {
    list.mockReturnValue(throwError(() => new NexaApiError("forbidden", 403, { code: "ACCESS_CONTEXT_INVALID" })));
    await store.list();
    expect(invalidate).toHaveBeenCalledWith(lease);
    expect(expire).not.toHaveBeenCalled();
  });

  it("keeps the session active when the server denies the tracking capability", async () => {
    detail.mockReturnValue(throwError(() => new NexaApiError("forbidden", 403, { code: "permission_denied" })));
    await store.detail(delivery.id);
    expect(store.state()?.error).toContain("current Buyer context");
    expect(active()).toBe(true);
    expect(expire).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("clears delivery data and stops polling after the server denies read access", async () => {
    await store.list();
    list.mockReturnValueOnce(throwError(() => new NexaApiError("forbidden", 403, { code: "permission_denied" })));

    await expect(firstValueFrom(store.refreshListForPolling(lease))).resolves.toBe(false);

    expect(store.state()?.page).toBeNull();
    expect(store.state()?.detail).toBeNull();
    expect(store.state()?.error).toContain("cannot read delivery information");
    expect(active()).toBe(true);
    expect(expire).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("erases location and stops its endpoint polling after terminal 404", async () => {
    await store.detail(delivery.id);
    readLiveLocation.mockReturnValueOnce(throwError(() => new NexaApiError("not-found", 404, { code: "DELIVERY_NOT_FOUND" })));

    await expect(firstValueFrom(store.refreshDetailForPolling(delivery.id, lease))).resolves.toBe(true);

    expect(store.state()?.liveLocation).toBeNull();
    expect(store.state()?.liveTrackingTerminal).toBe(true);
    const callCount = readLiveLocation.mock.calls.length;
    await expect(firstValueFrom(store.refreshDetailForPolling(delivery.id, lease))).resolves.toBe(true);
    expect(readLiveLocation).toHaveBeenCalledTimes(callCount);
  });

  it("publishes refreshed delivery facts while polling GPS is pending or unavailable", async () => {
    await store.detail(delivery.id);
    const locationResponse = new Subject<BuyerDeliveryLiveLocationResponse>();
    const updatedDelivery = { ...delivery, status: "IN_TRANSIT", updatedAt: "2026-10-09T12:10:00Z" };
    const updatedHistory = [...history, { type: "ARRIVAL_RECORDED", occurredAt: updatedDelivery.updatedAt }];
    detail.mockReturnValueOnce(of(updatedDelivery));
    events.mockReturnValueOnce(of(updatedHistory));
    readLiveLocation.mockReturnValueOnce(locationResponse);

    const refresh = firstValueFrom(store.refreshDetailForPolling(delivery.id, lease));
    expect(store.state()?.detail).toEqual(updatedDelivery);
    expect(store.state()?.events).toEqual(updatedHistory);

    await store.detail(delivery.id);
    expect(detail).toHaveBeenCalledTimes(2);
    locationResponse.error(new Error("Temporary GPS interruption"));

    await expect(refresh).resolves.toBe(true);
    expect(store.state()?.detail).toEqual(updatedDelivery);
    expect(store.state()?.refreshWarning).toContain("Live location could not be refreshed");
  });

  it("keeps the last confirmed snapshot after a manual delivery refresh fails", async () => {
    await store.detail(delivery.id);
    detail.mockReturnValueOnce(throwError(() => new Error("The network is unavailable")));

    await store.detail(delivery.id);

    expect(store.state()?.detail).toEqual(delivery);
    expect(store.state()?.events).toEqual(history);
    expect(store.state()?.refreshWarning).toContain("Latest delivery refresh could not be confirmed");
  });

  it("erases all delivery data and stops polling when the Buyer detail becomes 404", async () => {
    await store.detail(delivery.id);
    detail.mockReturnValueOnce(throwError(() => new NexaApiError("not-found", 404, { code: "DELIVERY_NOT_FOUND" })));

    await expect(firstValueFrom(store.refreshDetailForPolling(delivery.id, lease))).resolves.toBe(false);

    expect(store.state()?.detail).toBeNull();
    expect(store.state()?.events).toEqual([]);
    expect(store.state()?.liveLocation).toBeNull();
    expect(store.state()?.error).toContain("no longer available");
  });

  it("clears live location and stops polling if delivery leaves active status", async () => {
    await store.detail(delivery.id);
    detail.mockReturnValueOnce(of({ ...delivery, status: "DELIVERED" }));

    await expect(firstValueFrom(store.refreshDetailForPolling(delivery.id, lease))).resolves.toBe(true);

    expect(store.state()?.detail?.status).toBe("DELIVERED");
    expect(store.state()?.liveLocation).toBeNull();
    expect(store.state()?.liveTrackingTerminal).toBe(true);
    const callCount = readLiveLocation.mock.calls.length;
    await firstValueFrom(store.refreshDetailForPolling(delivery.id, lease));
    expect(readLiveLocation).toHaveBeenCalledTimes(callCount);
  });

  it("clears authorized data when polling live location receives 403", async () => {
    await store.detail(delivery.id);
    readLiveLocation.mockReturnValueOnce(throwError(() => new NexaApiError("forbidden", 403, { code: "permission_denied" })));

    await expect(firstValueFrom(store.refreshDetailForPolling(delivery.id, lease))).resolves.toBe(false);

    expect(store.state()?.detail).toBeNull();
    expect(store.state()?.liveLocation).toBeNull();
    expect(store.state()?.error).toContain("cannot read delivery information");
    expect(active()).toBe(true);
  });

  it("expires Buyer scope and erases delivery location after polling live location receives 401", async () => {
    await store.detail(delivery.id);
    readLiveLocation.mockReturnValueOnce(throwError(() => new NexaApiError("unauthenticated", 401, null)));

    await expect(firstValueFrom(store.refreshDetailForPolling(delivery.id, lease))).resolves.toBe(false);

    expect(expire).toHaveBeenCalledWith(lease);
    expect(store.state()).toBeNull();
  });

  it("erases an in-flight delivery state when its session scope changes", async () => {
    await store.detail(delivery.id);
    active.set(false);

    store.clearForStaleScope(lease);

    expect(store.state()).toBeNull();
  });

  it("treats an active delivery with no server sample as no map location", async () => {
    readLiveLocation.mockReturnValueOnce(of({ deliveryId: delivery.id, location: null }));

    await store.detail(delivery.id);

    expect(store.state()?.liveLocation).toBeNull();
    expect(store.state()?.liveTrackingTerminal).toBe(false);
  });

  it("does not retain another delivery's location or an expired sample", async () => {
    readLiveLocation.mockReturnValueOnce(of({ ...liveLocation, deliveryId: "00000000-0000-4000-8000-000000000099" }));
    await store.detail(delivery.id);
    expect(store.state()?.liveLocation).toBeNull();
    expect(store.state()?.liveTrackingTerminal).toBe(true);

    detail.mockReturnValueOnce(of(delivery));
    readLiveLocation.mockReturnValueOnce(of({
      deliveryId: delivery.id,
      location: { ...liveLocation.location!, expiresAt: "2020-01-01T00:00:00Z" },
    }));
    await store.detail(delivery.id);
    expect(store.state()?.liveLocation).toBeNull();
    expect(store.state()?.liveTrackingTerminal).toBe(false);
  });

  it("expires and clears the captured Buyer session when polling receives 401", async () => {
    await store.list();
    list.mockReturnValueOnce(throwError(() => new NexaApiError("unauthenticated", 401, null)));

    await expect(firstValueFrom(store.refreshListForPolling(lease))).resolves.toBe(false);

    expect(expire).toHaveBeenCalledWith(lease);
    expect(store.state()).toBeNull();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it("fetches buyer receipts and authorized POD documents for a sealed delivery and degrades gracefully when receipts fail", async () => {
    const podId = "00000000-0000-4000-8000-000000000088";
    const sampleReceipts: readonly BuyerDeliveryReceiptResponse[] = [
      {
        id: "receipt-1",
        deliveryId: delivery.id,
        attemptId: "attempt-1",
        decision: "ACCEPTED",
        driverDeliveredQuantity: 4,
        acceptedQuantity: 4,
        reason: null,
        occurredAt: "2026-10-09T14:00:00Z",
        recordedByMembershipId: "member",
      },
    ];
    const receiptsMock = vi.fn(() => of(sampleReceipts));
    const listDocuments = vi.fn((): Observable<BusinessDocumentPageResponse> =>
      of({
        items: [
          {
            id: "doc-pod-1",
            subjectType: "PROOF_OF_DELIVERY",
            subjectId: podId,
            documentType: "POD_REPORT",
            documentNumber: "POD-001",
            clientAccountId: "acct-1",
            version: 1,
            format: "PDF",
            status: "GENERATED",
            storageObjectKey: null,
            checksumSha256: null,
            contentType: "application/pdf",
            byteSize: 1024,
            generatedAt: "2026-10-09T14:05:00Z",
            failureCode: null,
            failureDetail: null,
            createdAt: "2026-10-09T14:04:00Z",
            updatedAt: "2026-10-09T14:05:00Z",
            replacementOfDocumentId: null,
          },
        ],
        page: 0,
        size: 25,
        total: 1,
      }),
    );

    const sealedDelivery = {
      ...delivery,
      status: "DELIVERED",
      proofOfDeliveryId: podId,
      proofOfDeliveryStatus: "SEALED",
    };
    const readDetail = vi.fn(() => of(sealedDelivery));

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: NexaBuyerDeliveriesApi,
          useValue: {
            list,
            detail: readDetail,
            events,
            receipts: receiptsMock,
            liveLocation: readLiveLocation,
          },
        },
        { provide: NexaBusinessDocumentsApi, useValue: { list: listDocuments } },
        {
          provide: PortalSessionStore,
          useValue: {
            state: signal({
              status: "authenticated",
              session: {
                surface: "PORTAL",
                user: { userId: "buyer" },
                tenant: { tenantId: "tenant" },
                workspace: { workspaceId: "workspace" },
                membership: {
                  membershipId: "member",
                  roles: ["BUYER"],
                  permissions: ["buyer.tracking.read", "document.read"],
                },
              },
            }),
            captureSessionLease: () => lease,
            isSessionLeaseCurrent: () => true,
            expireSessionIfCurrent: expire,
            invalidateContextIfCurrent: invalidate,
          },
        },
      ],
    });
    const sealedStore = TestBed.inject(BuyerDeliveriesStore);
    await sealedStore.detail(delivery.id);

    expect(receiptsMock).toHaveBeenCalledWith(delivery.id);
    expect(listDocuments).toHaveBeenCalledWith({
      page: 0,
      size: 25,
      subjectType: "PROOF_OF_DELIVERY",
      subjectId: podId,
    });
    expect(sealedStore.state()?.receipts).toEqual(sampleReceipts);
    expect(sealedStore.state()?.podDocumentsStatus).toBe("ready");
    expect(sealedStore.state()?.podDocuments[0]?.id).toBe("doc-pod-1");

    const replacementPodId = "00000000-0000-4000-8000-000000000089";
    const replacementDocuments = new Subject<BusinessDocumentPageResponse>();
    readDetail.mockReturnValueOnce(of({ ...sealedDelivery, proofOfDeliveryId: replacementPodId }));
    listDocuments.mockReturnValueOnce(replacementDocuments);
    const refresh = firstValueFrom(sealedStore.refreshDetailForPolling(delivery.id, lease));

    expect(sealedStore.state()?.detail?.proofOfDeliveryId).toBe(replacementPodId);
    expect(sealedStore.state()?.podDocuments).toEqual([]);
    expect(sealedStore.state()?.podDocumentsStatus).toBe("loading");
    replacementDocuments.next({ items: [], page: 0, size: 25, total: 0 });
    replacementDocuments.complete();
    await expect(refresh).resolves.toBe(true);

    // Failing receipts must not break delivery detail or history.
    receiptsMock.mockReturnValueOnce(throwError(() => new Error("temporary failure")));
    sealedStore.clearDeliveryState(delivery.id);
    await sealedStore.detail(delivery.id);
    expect(sealedStore.state()?.detail?.status).toBe("DELIVERED");
    expect(sealedStore.state()?.events).toEqual(history);
    expect(sealedStore.state()?.receiptsError).toBe(true);
    expect(sealedStore.state()?.error).toBeNull();
  });
});
