import {
  Component,
  provideZonelessChangeDetection,
  signal,
} from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, provideRouter } from "@angular/router";
import { NexaApiError, NexaCommandRetryStore } from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import { PlatformFulfillmentWorkbenchStore } from "../application/platform-fulfillment-workbench.store";
import type { PlatformSessionState } from "../../tenant-access-governance/application/public-api";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";
import {
  NexaFulfillmentDeliveryApi,
  NexaFulfillmentReadinessApi,
} from "@nexa/api";
import { PlatformFulfillmentDeliveryComponent } from "./platform-fulfillment-delivery.component";

@Component({ standalone: true, template: "<p>Sign in route</p>" })
class SignInRouteStubComponent {}

describe("PlatformFulfillmentDeliveryComponent", () => {
  const lease = {
    epoch: 2,
    scope: {
      userId: "user-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      membershipId: "membership-1",
      surface: "PLATFORM" as const,
    },
  };
  const candidates = {
    items: [
      {
        id: "order-1",
        number: "SO-1001",
        clientAccountId: "client-1",
        status: "AWAITING_INVENTORY_RESERVATION",
        version: 4,
        lines: [
          {
            catalogItemId: "item-1",
            itemName: "Apples",
            quantity: 3,
            unit: "crate",
          },
        ],
      },
    ],
    page: 0,
    size: 25,
    total: 1,
  };
  const order = {
    id: "order-1",
    number: "SO-1001",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientAccountId: "client-1",
    createdByMembershipId: "membership-1",
    buyerMembershipId: "buyer-1",
    sourcePurchaseRequestId: null,
    priority: "NORMAL",
    requestedDeliveryDate: "2026-10-10",
    deliverySnapshot: null,
    paymentOption: "CREDIT",
    notes: null,
    currency: "PEN",
    total: 100,
    status: "CONFIRMED",
    createdAt: "2026-10-09T10:00:00Z",
    updatedAt: "2026-10-09T10:00:00Z",
    confirmedAt: "2026-10-09T10:00:00Z",
    rejectedAt: null,
    cancelledAt: null,
    rejectionReason: null,
    version: 4,
    lines: [
      {
        catalogItemId: "item-1",
        itemName: "Apples",
        presentation: "Crate",
        quantity: 3,
        unit: "crate",
        unitPriceAmount: 33.33,
        unitPriceCurrency: "PEN",
        lineSubtotal: 100,
        skuId: "sku-1",
        familyId: null,
        skuCode: "APL",
        familyCode: null,
      },
    ],
    originType: "DIRECT_ORDER",
    commercialCommitmentId: "commitment-1",
  };
  const work = {
    items: [
      {
        fulfillmentId: "fulfillment-1",
        salesOrderId: "order-1",
        status: "ALLOCATED",
        version: 1,
        physicalAllocationId: "allocation-1",
        allocationVersion: 1,
        lineCount: 1,
      },
    ],
    page: 0,
    size: 25,
    totalItems: 1,
    asOf: "2026-10-09T10:00:00Z",
  };
  const readiness = {
    items: [
      {
        subjectKind: "PREPARED_FULFILLMENT",
        fulfillmentId: "fulfillment-1",
        fulfillmentVersion: 1,
        fulfillmentStatus: "ALLOCATED",
        physicalAllocationId: "allocation-1",
        physicalAllocationStatus: "ALLOCATED",
        physicalAllocationVersion: 1,
        deliveryId: "delivery-1",
        deliveryStatus: "PLANNED",
        deliveryVersion: 1,
        windowStart: null,
        windowEnd: null,
        windowSource: null,
        allocationComplete: true,
        pickingComplete: false,
        pickingEvidenceComplete: false,
        ready: false,
        reasons: ["PICKING_INCOMPLETE"],
        lines: [],
        asOf: "2026-10-09T10:00:00Z",
      },
    ],
    page: 0,
    size: 25,
    totalItems: 1,
    asOf: "2026-10-09T10:00:00Z",
  };
  let listOrderFulfillmentCandidates: ReturnType<typeof vi.fn>;
  let listFulfillmentWork: ReturnType<typeof vi.fn>;
  let listDispatchReadiness: ReturnType<typeof vi.fn>;
  let getDispatchReadiness: ReturnType<typeof vi.fn>;
  let getSalesOrder: ReturnType<typeof vi.fn>;
  let getFulfillment: ReturnType<typeof vi.fn>;
  let getPhysicalAllocation: ReturnType<typeof vi.fn>;
  let getDelivery: ReturnType<typeof vi.fn>;
  let listDispatchDriverIncidents: ReturnType<typeof vi.fn>;
  let startFulfillment: ReturnType<typeof vi.fn>;
  let retryValues: Map<string, string>;
  let commandRetryRead: ReturnType<typeof vi.fn>;
  let commandRetryWrite: ReturnType<typeof vi.fn>;
  let commandRetryRemove: ReturnType<typeof vi.fn>;
  let sessionState: ReturnType<typeof signal<PlatformSessionState>>;
  let activeEpoch: number;

  beforeEach(async () => {
    retryValues = new Map();
    commandRetryRead = vi.fn((key: string) => retryValues.get(key) ?? null);
    commandRetryWrite = vi.fn((key: string, value: string) =>
      retryValues.set(key, value),
    );
    commandRetryRemove = vi.fn((key: string) => retryValues.delete(key));
    vi.stubGlobal("crypto", {
      randomUUID: vi.fn(() => "123e4567-e89b-42d3-a456-426614174000"),
      subtle: {
        digest: vi.fn(async () => new Uint8Array(32).buffer),
      },
    });
    listOrderFulfillmentCandidates = vi.fn(() => of(candidates));
    listFulfillmentWork = vi.fn(() => of(work));
    listDispatchReadiness = vi.fn(() => of(readiness));
    getDispatchReadiness = vi.fn(() => of(readiness.items[0]));
    getSalesOrder = vi.fn(() => of({ body: order, etag: '"4"' }));
    getFulfillment = vi.fn(() =>
      of({ body: { id: "fulfillment-1", status: "ALLOCATED" }, etag: '"1"' }),
    );
    getPhysicalAllocation = vi.fn(() =>
      of({
        body: {
          allocationId: "allocation-1",
          status: "ALLOCATED",
          version: 1,
          asOf: "2026-10-09T10:00:00Z",
          lines: [],
        },
        etag: '"1"',
      }),
    );
    listDispatchDriverIncidents = vi.fn(() => of([]));
    getDelivery = vi.fn(() => of({
      body: {
        id: "delivery-1",
        fulfillmentId: "fulfillment-1",
        status: "DISPATCHED",
        version: 1,
        attempts: [],
      },
      etag: '"1"',
    }));
    startFulfillment = vi.fn(() =>
      of({
        body: {
          id: "fulfillment-2",
          salesOrderId: "order-1",
          status: "ALLOCATED",
          version: 1,
        },
      }),
    );
    sessionState = signal<PlatformSessionState>({
      status: "authenticated",
      session: {
        membership: { permissions: ["fulfillment.manage", "sales.order.read", "dispatch.read"] },
      },
    });
    activeEpoch = lease.epoch;
    await TestBed.configureTestingModule({
      imports: [PlatformFulfillmentDeliveryComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: "sign-in", component: SignInRouteStubComponent },
        ]),
        {
          provide: NexaFulfillmentReadinessApi,
          useValue: {
            listOrderFulfillmentCandidates,
            listFulfillmentWork,
            listDispatchReadiness,
            getDispatchReadiness,
            getSalesOrder,
            getFulfillment,
            getPhysicalAllocation,
          },
        },
        {
          provide: NexaFulfillmentDeliveryApi,
          useValue: {
            startFulfillment,
            getDelivery,
            listDispatchDriverIncidents,
            getCurrentPod: () => of(null),
            getCurrentDriverAssignment: () => of(null),
            getCurrentOutgoingGoodsCheck: () => of(null),
            getCurrentDispatchOutgoingGoodsCheckSummary: () => of(null),
            listDispatchAssignees: () => of([]),
            listContinuations: () => of([]),
          },
        },
        {
          provide: NexaCommandRetryStore,
          useValue: {
            read: commandRetryRead,
            write: commandRetryWrite,
            remove: commandRetryRemove,
          },
        },
        {
          provide: PlatformSessionStore,
          useValue: {
            state: sessionState,
            captureSessionLease: vi.fn(() => lease),
            isSessionLeaseCurrent: vi.fn(
              (candidate: typeof lease) => candidate.epoch === activeEpoch,
            ),
            expireSessionIfCurrent: vi.fn(() => true),
            invalidateContextIfCurrent: vi.fn(() => true),
          },
        },
      ],
    }).compileComponents();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows confirmed-order candidates beside warehouse work and dispatch readiness", () => {
    const fixture = TestBed.createComponent(
      PlatformFulfillmentDeliveryComponent,
    );
    fixture.detectChanges();

    expect(listOrderFulfillmentCandidates).toHaveBeenCalledOnce();
    expect(listFulfillmentWork).toHaveBeenCalledOnce();
    expect(listDispatchReadiness).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.textContent).toContain("SO-1001");
    expect(fixture.nativeElement.textContent).toContain("Warehouse work");
    expect(fixture.nativeElement.textContent).toContain("Dispatch readiness");
    expect(fixture.nativeElement.textContent).toContain("Some items still need picking.");
  });

  it("keeps warehouse and dispatch pages independent and returns to the last available page after a refresh", () => {
    let total = 26;
    listFulfillmentWork.mockImplementation((page: number) => of({
      ...work, page, totalItems: total,
      items: page * 25 >= total ? [] : [{ ...work.items[0], orderNumber: `SO-W${page}` }],
    }));
    listDispatchReadiness.mockImplementation((page: number) => of({
      ...readiness, page, totalItems: 26,
      items: [{ ...readiness.items[0], orderNumber: `SO-D${page}`, customerName: "Buyer A" }],
    }));
    const fixture = TestBed.createComponent(PlatformFulfillmentDeliveryComponent);
    fixture.detectChanges();
    const next = (label: string) => {
      const nav: HTMLElement = fixture.nativeElement.querySelector(`nav[aria-label="${label}"]`);
      Array.from(nav.querySelectorAll("button")).find(button => button.textContent.includes("Next"))!.click();
      fixture.detectChanges();
    };
    next("Warehouse work pages");
    expect(fixture.nativeElement.textContent).toContain("Order SO-W1");
    expect(listDispatchReadiness).toHaveBeenCalledTimes(1);
    next("Dispatch readiness pages");
    expect(fixture.nativeElement.textContent).toContain("Order SO-D1");
    expect(fixture.nativeElement.textContent).toContain("Buyer A");

    total = 1;
    fixture.debugElement.injector.get(PlatformFulfillmentWorkbenchStore).refreshBoardsForPolling(lease).subscribe();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Order SO-W0");
    expect(fixture.nativeElement.querySelector('nav[aria-label="Warehouse work pages"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain("Order SO-D1");
  });

  it("discards an earlier poll when the operator moves to another warehouse page", () => {
    const firstPage = { ...work, page: 0, totalItems: 26 };
    const latePoll = new Subject<typeof firstPage>();
    listFulfillmentWork.mockReturnValueOnce(of(firstPage)).mockReturnValueOnce(latePoll)
      .mockReturnValueOnce(of({ ...firstPage, page: 1 }));
    const fixture = TestBed.createComponent(PlatformFulfillmentDeliveryComponent);
    fixture.detectChanges();
    const store = fixture.debugElement.injector.get(PlatformFulfillmentWorkbenchStore);
    store.refreshBoardsForPolling(lease).subscribe();
    store.changeQueuePage("warehouseWork", 1);
    latePoll.next(firstPage);
    latePoll.complete();
    expect(store.state().warehouseWork).toMatchObject({ status: "ready", value: { page: 1 } });
  });

  it("refreshes Delivery status and attempt history without closing the dispatch inspection", () => {
    sessionState.set({
      status: "authenticated",
      session: { membership: { permissions: ["dispatch.read"] } },
    });
    const dispatched = {
      ...readiness.items[0],
      fulfillmentStatus: "HANDED_OVER",
      deliveryStatus: "DISPATCHED",
    };
    listDispatchReadiness.mockReturnValue(of({ ...readiness, items: [dispatched] }));
    getFulfillment.mockReturnValue(of({
      body: {
        id: "fulfillment-1",
        physicalAllocationId: "allocation-1",
        status: "HANDED_OVER",
        version: 1,
      },
      etag: '"1"',
    }));
    const fixture = TestBed.createComponent(PlatformFulfillmentDeliveryComponent);
    fixture.detectChanges();
    fixture.nativeElement.querySelector(".dispatch-readiness button").click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector(".dispatch-detail").textContent)
      .toContain("Dispatched");
    expect(fixture.nativeElement.querySelector(".dispatch-detail").textContent)
      .toContain("No delivery attempt outcomes have been recorded.");
    expect(fixture.nativeElement.querySelector(".dispatch-detail").textContent)
      .toContain("No Driver incidents have been recorded for this delivery.");
    expect(listDispatchDriverIncidents).toHaveBeenCalledWith("delivery-1");

    const pendingIncidents = new Subject<never>();
    listDispatchDriverIncidents.mockReturnValueOnce(pendingIncidents).mockReturnValueOnce(of([
      {
        id: "incident-1",
        type: "ACCESS_BLOCKED",
        severity: "BLOCKING",
        recordedAt: "2026-10-09T11:20:00Z",
      },
    ]));

    getDispatchReadiness.mockReturnValueOnce(of({
      ...dispatched,
      deliveryStatus: "IN_TRANSIT",
      deliveryVersion: 2,
    }));
    getDelivery.mockReturnValueOnce(of({
      body: {
        id: "delivery-1",
        fulfillmentId: "fulfillment-1",
        status: "IN_TRANSIT",
        version: 2,
        attempts: [
          {
            id: "attempt-2",
            attemptNumber: 2,
            outcome: "ABSENT",
            status: "REJECTED",
            failureReason: "No one was available to receive the delivery.",
            notes: null,
            attemptedAt: "2026-10-09T11:15:00Z",
          },
          {
            id: "attempt-1",
            attemptNumber: 1,
            outcome: null,
            status: "FAILED",
            failureReason: "Receiving entrance closed",
            notes: "The buyer asked to try again in the afternoon.",
            attemptedAt: null,
          },
        ],
      },
      etag: '"2"',
    }));
    const refresh = fixture.nativeElement.querySelector(".dispatch-detail button");
    expect(refresh.textContent.trim()).toBe("Refresh dispatch details");
    refresh.click();
    fixture.detectChanges();

    expect(getDispatchReadiness).toHaveBeenCalledWith("fulfillment-1");
    const detail = fixture.nativeElement.querySelector(".dispatch-detail");
    expect(detail.textContent).toContain("In Transit");
    expect(detail.querySelector(".dispatch-checklist").textContent).not.toContain("Dispatched");
    const attempts: NodeListOf<HTMLLIElement> = detail.querySelectorAll(".dispatch-attempts li");
    expect(attempts).toHaveLength(2);
    expect(attempts[0].textContent).toContain("Attempt 2");
    expect(attempts[0].textContent).toContain("Absent");
    expect(attempts[0].querySelector("time")?.dateTime).toBe("2026-10-09T11:15:00Z");
    expect(attempts[1].textContent).toContain("Attempt 1");
    expect(attempts[1].textContent).toContain("Failed");
    expect(attempts[1].textContent).toContain("Receiving entrance closed");
    expect(attempts[1].textContent).toContain("The buyer asked to try again in the afternoon.");
    expect(attempts[1].querySelector("time")).toBeNull();
    expect(detail.textContent).toContain("Loading Driver incidents");
    pendingIncidents.error(new NexaApiError("network", 0, null));
    fixture.detectChanges();
    const incidents = detail.querySelector('section[aria-labelledby="driver-incidents-title"]');
    expect(incidents.textContent).toContain("Driver incidents could not be loaded.");
    expect(attempts[1].isConnected).toBe(true);
    incidents.querySelector("button").click();
    fixture.detectChanges();

    expect(incidents.textContent).toContain("Access Blocked");
    expect(incidents.textContent).toContain("Blocking");
    expect(incidents.querySelector("time").dateTime).toBe("2026-10-09T11:20:00Z");
    expect(getDelivery).toHaveBeenCalledTimes(2);
    expect(listDispatchReadiness).toHaveBeenCalledOnce();
  });

  it("reuses the same scoped retry key after an uncertain start failure", async () => {
    startFulfillment
      .mockReturnValueOnce(
        throwError(() => new NexaApiError("network", 0, null)),
      )
      .mockReturnValueOnce(
        of({
          body: {
            id: "fulfillment-2",
            salesOrderId: "order-1",
            status: "ALLOCATED",
            version: 1,
          },
        }),
      );
    const fixture = TestBed.createComponent(
      PlatformFulfillmentDeliveryComponent,
    );
    fixture.detectChanges();
    const orderButton = fixture.nativeElement.querySelector(
      ".fulfillment-list__row",
    ) as HTMLButtonElement;
    orderButton.click();
    fixture.detectChanges();

    const startButtons = fixture.nativeElement.querySelectorAll(
      "nexa-button",
    ) as NodeListOf<HTMLElement>;
    const startButton = Array.from(startButtons).find((button) =>
      button.textContent?.includes("Start fulfillment"),
    ) as HTMLElement;
    startButton.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const retryButton = Array.from(
      fixture.nativeElement.querySelectorAll("nexa-button") as NodeListOf<HTMLElement>,
    ).find((button) => button.textContent?.includes("Retry preparation"));
    expect(retryButton).toBeDefined();
    retryButton?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(startFulfillment).toHaveBeenCalledTimes(2);
    expect(startFulfillment).toHaveBeenNthCalledWith(
      1,
      "order-1",
      '"4"',
      "123e4567-e89b-42d3-a456-426614174000",
    );
    expect(startFulfillment).toHaveBeenNthCalledWith(
      2,
      "order-1",
      '"4"',
      "123e4567-e89b-42d3-a456-426614174000",
    );
    expect(commandRetryWrite).toHaveBeenCalledOnce();
    expect(commandRetryWrite).toHaveBeenCalledWith(
      `nexa:platform:fulfillment-command:user-1:tenant-1:workspace-1:membership-1:order-1:fulfillment-start:${"0".repeat(64)}`,
      "123e4567-e89b-42d3-a456-426614174000",
    );
    expect(commandRetryRemove).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.textContent).toContain(
      "Warehouse preparation started for order SO-1001",
    );
    expect(listFulfillmentWork).toHaveBeenCalledTimes(2);
  });

  it("does not offer start when the API session omits fulfillment.manage", () => {
    sessionState.set({
      status: "authenticated",
      session: {
        membership: {
          permissions: ["fulfillment.read", "sales.order.read"],
        },
      },
    });
    const fixture = TestBed.createComponent(
      PlatformFulfillmentDeliveryComponent,
    );
    fixture.detectChanges();
    const orderButton = fixture.nativeElement.querySelector(
      ".fulfillment-list__row",
    ) as HTMLButtonElement;
    orderButton.click();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      "Your role can view this order.",
    );
    expect(fixture.nativeElement.textContent).not.toContain(
      "Start fulfillment",
    );
    expect(startFulfillment).not.toHaveBeenCalled();
  });

  it("starts confirmed candidates using their safe version when Sales detail is outside the read scope", async () => {
    sessionState.set({
      status: "authenticated",
      session: {
        membership: { permissions: ["fulfillment.read", "fulfillment.manage"] },
      },
    });
    const fixture = TestBed.createComponent(
      PlatformFulfillmentDeliveryComponent,
    );
    fixture.detectChanges();
    const orderButton = fixture.nativeElement.querySelector(
      ".fulfillment-list__row",
    ) as HTMLButtonElement;
    orderButton.click();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("SO-1001");
    expect(fixture.nativeElement.textContent).toContain(
      "Fulfillment readiness",
    );
    expect(fixture.nativeElement.textContent).toContain(
      "AWAITING_INVENTORY_RESERVATION",
    );
    expect(fixture.nativeElement.textContent).not.toContain(
      "This order is no longer confirmed",
    );
    expect(fixture.nativeElement.textContent).toContain(
      "Your role can view the items listed for preparation.",
    );
    expect(getSalesOrder).not.toHaveBeenCalled();
    const startButtons = fixture.nativeElement.querySelectorAll(
      "nexa-button",
    ) as NodeListOf<HTMLElement>;
    const startButton = Array.from(startButtons).find((button) =>
      button.textContent?.includes("Start fulfillment"),
    ) as HTMLElement;
    startButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(startFulfillment).toHaveBeenCalledOnce();
    expect(startFulfillment).toHaveBeenCalledWith(
      "order-1",
      '"4"',
      "123e4567-e89b-42d3-a456-426614174000",
    );
  });

  it("keeps final rejected quantities separate from accepted stock after fulfillment closes", async () => {
    getFulfillment.mockReturnValueOnce(of({
      body: {
        id: "fulfillment-1", salesOrderId: "order-1", physicalAllocationId: "allocation-1", status: "COMPLETED", version: 6,
        lines: [
          { catalogItemId: "CAT-0002", unit: "UNIT", deliveredQuantity: 4, rejectedQuantity: 2, cancelledQuantity: 0 },
          { catalogItemId: "CAT-0003", unit: "KG", deliveredQuantity: 0, rejectedQuantity: 0, cancelledQuantity: 0.5 },
          { catalogItemId: "CAT-0004", unit: "UNIT", deliveredQuantity: 1, rejectedQuantity: 0, cancelledQuantity: 0 },
        ],
      },
      etag: '"6"',
    }));
    getPhysicalAllocation.mockReturnValueOnce(of({
      body: { allocationId: "allocation-1", version: 5, lines: [] },
      etag: '"5"',
    }));
    const fixture = TestBed.createComponent(PlatformFulfillmentDeliveryComponent);
    fixture.detectChanges();
    const inspect = Array.from(fixture.nativeElement.querySelectorAll("nexa-button") as NodeListOf<HTMLElement>)
      .find(button => button.textContent?.trim() === "Inspect");
    inspect?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const banner = fixture.nativeElement.querySelector('[data-testid="warehouse-handoff-banner"]');
    expect(banner?.textContent).toContain("Keep them separate");
    expect(banner?.textContent).toContain("CAT-0002 · 2 UNIT");
    expect(banner?.textContent).toContain("CAT-0003 · 0.5 KG");
    expect(banner?.textContent).not.toContain("CAT-0004");
  });

  it("displays fulfillment stage progress, allocated physical lines with lot/warehouse, and dispatch coordination steps", async () => {
    getFulfillment.mockReturnValueOnce(
      of({
        body: {
          id: "fulfillment-1",
          salesOrderId: "order-1",
          status: "ALLOCATED",
          version: 1,
          physicalAllocationId: "allocation-1",
          lines: [],
        },
        etag: '"1"',
      }),
    );
    getPhysicalAllocation.mockReturnValueOnce(
      of({
        body: {
          allocationId: "allocation-1",
          status: "ALLOCATED",
          version: 1,
          asOf: "2026-10-09T10:00:00Z",
          lines: [
            {
              physicalAllocationLineId: "alloc-line-1",
              skuId: "sku-1",
              catalogItemId: "CAT-0002",
              unit: "UNIT",
              remainingQuantity: 3,
              lotId: "LOT-COLD-01",
              warehouseId: "WH-COLD-01",
            },
          ],
        },
        etag: '"1"',
      }),
    );
    const fixture = TestBed.createComponent(
      PlatformFulfillmentDeliveryComponent,
    );
    fixture.detectChanges();

    const inspectButton = Array.from(
      fixture.nativeElement.querySelectorAll("nexa-button") as NodeListOf<HTMLElement>,
    ).find((button) => button.textContent?.trim() === "Inspect") as HTMLElement;
    inspectButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const inspection = fixture.nativeElement.querySelector(
      ".fulfillment-inspection",
    ) as HTMLElement;
    expect(inspection.textContent).toContain("Allocated lines & lots");
    expect(inspection.textContent).toContain("CAT-0002");
    expect(inspection.textContent).toContain("LOT-COLD-01");
    expect(inspection.textContent).toContain("WH-COLD-01");
    expect(
      inspection.querySelector('.fulfillment-stages__step[aria-current="step"]')?.textContent?.trim(),
    ).toBe("Allocated");
    const handoffBanner = inspection.querySelector('[data-testid="warehouse-handoff-banner"]');
    expect(handoffBanner?.textContent).toContain("Warehouse");
    expect(handoffBanner?.textContent).toContain("Start picking");
  });

  it("opens the exact dispatch from the dashboard link with current readiness", () => {
    const id = "0ee0167b-a92a-40c7-8c89-c0d50ad1d72e";
    vi.spyOn(TestBed.inject(ActivatedRoute).snapshot.queryParamMap, "get")
      .mockImplementation((name) => name === "dispatch" ? id : null);
    sessionState.set({
      status: "authenticated",
      session: { membership: { permissions: ["dispatch.read"] } },
    });
    getDispatchReadiness.mockReturnValue(of({
      ...readiness.items[0],
      fulfillmentId: id,
      orderNumber: "SO-2040",
      deliveryId: null,
      deliveryStatus: null,
      deliveryVersion: null,
    }));
    getFulfillment.mockReturnValue(of({
      body: { id, status: "ALLOCATED", physicalAllocationId: "allocation-1", version: 1 },
      etag: '"1"',
    }));

    const fixture = TestBed.createComponent(PlatformFulfillmentDeliveryComponent);
    fixture.detectChanges();

    expect(getDispatchReadiness).toHaveBeenCalledExactlyOnceWith(id);
    expect(fixture.nativeElement.querySelector(".dispatch-detail")?.textContent).toContain("SO-2040");
  });

  it("keeps warehouse refresh and polling independent of a dispatch grant", () => {
    sessionState.set({
      status: "authenticated",
      session: { membership: { permissions: ["fulfillment.read", "fulfillment.manage"] } },
    });
    vi.spyOn(TestBed.inject(ActivatedRoute).snapshot.queryParamMap, "get")
      .mockReturnValue("0ee0167b-a92a-40c7-8c89-c0d50ad1d72e");

    const fixture = TestBed.createComponent(PlatformFulfillmentDeliveryComponent);
    fixture.detectChanges();

    const store = fixture.debugElement.injector.get(PlatformFulfillmentWorkbenchStore);
    store.refreshBoards(lease);
    store.refreshBoardsForPolling(lease).subscribe();
    fixture.detectChanges();
    expect(listFulfillmentWork).toHaveBeenCalledTimes(3);
    expect(store.state().warehouseWork.status).toBe("ready");
    expect(fixture.nativeElement.textContent).not.toContain("Dispatch readiness");
    expect(listDispatchReadiness).not.toHaveBeenCalled();
    expect(getDispatchReadiness).not.toHaveBeenCalled();
  });

  it("shows explicit handoff prerequisites with responsible actors and partial-delivery warning in Dispatch inspection", () => {
    sessionState.set({
      status: "authenticated",
      session: {
        membership: {
          permissions: ["dispatch.read", "dispatch.schedule", "dispatch.assign", "dispatch.complete", "logistics.read"],
        },
      },
    });
    const readyFulfillment = {
      ...readiness.items[0],
      orderNumber: "SO-2040",
      customerName: "Fresh Market",
      fulfillmentStatus: "READY_FOR_DISPATCH",
      deliveryId: null,
      deliveryStatus: null,
      deliveryVersion: null,
      windowStart: null,
      windowEnd: null,
      ready: true,
      reasons: [],
    };
    listDispatchReadiness.mockReturnValueOnce(of({ ...readiness, items: [readyFulfillment] }));
    getFulfillment.mockReturnValueOnce(
      of({
        body: {
          id: "fulfillment-1",
          physicalAllocationId: "allocation-1",
          status: "READY_FOR_DISPATCH",
          version: 1,
          lines: [],
        },
        etag: '"1"',
      }),
    );

    const fixture = TestBed.createComponent(PlatformFulfillmentDeliveryComponent);
    fixture.detectChanges();
    fixture.nativeElement.querySelector(".dispatch-readiness button").click();
    fixture.detectChanges();

    const banner = fixture.nativeElement.querySelector('[data-testid="dispatch-handoff-banner"]');
    expect(banner?.textContent).toContain("Dispatch");
    expect(banner?.textContent).toContain("Plan delivery window");
    expect(banner?.textContent).toContain("Assign driver");
    expect(banner?.textContent).toContain("Warehouse:");
    expect(banner?.textContent).toContain("Record outgoing goods check");

    // Now refresh to a PARTIAL delivery outcome and verify order-not-completed honesty.
    getDispatchReadiness.mockReturnValueOnce(
      of({
        ...readyFulfillment,
        fulfillmentStatus: "HANDED_OVER",
        fulfillmentVersion: 2,
        deliveryId: "delivery-1",
        deliveryStatus: "PARTIAL",
        deliveryVersion: 2,
      }),
    );
    getFulfillment.mockReturnValueOnce(
      of({
        body: {
          id: "fulfillment-1",
          physicalAllocationId: "allocation-1",
          status: "HANDED_OVER",
          version: 2,
          deliveryId: "delivery-1",
          deliveryStatus: "PARTIAL",
          deliveryVersion: 2,
          lines: [],
        },
        etag: '"2"',
      }),
    );
    getDelivery.mockReturnValueOnce(
      of({
        body: {
          id: "delivery-1",
          fulfillmentId: "fulfillment-1",
          status: "PARTIAL",
          version: 2,
          attempts: [],
        },
        etag: '"2"',
      }),
    );
    const refreshBtn = fixture.nativeElement.querySelector(".dispatch-detail button");
    refreshBtn.click();
    fixture.detectChanges();

    const detail = fixture.nativeElement.querySelector(".dispatch-detail");
    expect(detail.textContent).toContain("Delivery is partial—this order is not completed");
    expect(detail.textContent).toContain("Partial delivery recorded: this order is not completed");
  });

  it("shows both Retry the same command and Reload current work on network error in Warehouse inspection", async () => {
    const startPicking = vi.fn(() => throwError(() => new NexaApiError("network", 0, null)));
    TestBed.overrideProvider(NexaFulfillmentDeliveryApi, {
      useValue: {
        startFulfillment,
        startPicking,
        getDelivery,
        getCurrentPod: () => of(null),
        getCurrentDriverAssignment: () => of(null),
        getCurrentOutgoingGoodsCheck: () => of(null),
        getCurrentDispatchOutgoingGoodsCheckSummary: () => of(null),
      },
    });
    getFulfillment.mockReturnValueOnce(
      of({
        body: {
          id: "fulfillment-1",
          salesOrderId: "order-1",
          status: "ALLOCATED",
          version: 1,
          physicalAllocationId: "allocation-1",
          lines: [],
        },
        etag: '"1"',
      }),
    );

    const fixture = TestBed.createComponent(PlatformFulfillmentDeliveryComponent);
    fixture.detectChanges();

    const inspectButton = Array.from(
      fixture.nativeElement.querySelectorAll("nexa-button") as NodeListOf<HTMLElement>,
    ).find((button) => button.textContent?.trim() === "Inspect") as HTMLElement;
    inspectButton.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const startPickingBtn = Array.from(
      fixture.nativeElement.querySelectorAll(".fulfillment-inspection nexa-button") as NodeListOf<HTMLElement>,
    ).find((button) => button.textContent?.trim() === "Start picking") as HTMLElement;
    startPickingBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const alert = fixture.nativeElement.querySelector('.fulfillment-inspection [role="alert"]');
    expect(alert?.textContent).toContain("Retry the same command");
    expect(alert?.textContent).toContain("Reload current work");
  });
});
