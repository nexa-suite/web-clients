import {
  Component,
  provideZonelessChangeDetection,
  signal,
  type WritableSignal,
} from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { NEXA_API_HTTP_CONFIGURATION, NexaApiError, NexaFulfillmentReadinessApi, NexaLogisticsApi, NexaWarehouseInventoryApi, type SessionResponse } from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import type { PlatformSessionLease } from "../../contexts/tenant-access-governance/application/public-api";
import { PlatformSessionStore } from "../../contexts/tenant-access-governance/application/public-api";
import { PlatformOperationsOverviewComponent } from "./operations-overview.component";

@Component({ standalone: true, template: "<p>Sign in route</p>" })
class SignInRouteStubComponent {}

describe("PlatformOperationsOverviewComponent", () => {
  const response = {
    readyForOperations: 1,
    preparing: 2,
    assigned: 3,
    scheduled: 4,
    readyForRoute: 5,
    inRoute: 6,
    incidents: 7,
    deliveredToday: 8,
    temperatureAlerts: 9,
    podPending: 10,
    reservationsReady: 11,
  };
  const lease: PlatformSessionLease = {
    epoch: 3,
    scope: {
      userId: "user-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      membershipId: "membership-1",
      surface: "PLATFORM",
    },
  };
  let getOperationsDashboard: ReturnType<typeof vi.fn>;
  let captureSessionLease: ReturnType<typeof vi.fn>;
  let isSessionLeaseCurrent: ReturnType<typeof vi.fn>;
  let expireSessionIfCurrent: ReturnType<typeof vi.fn>;
  let invalidateContextIfCurrent: ReturnType<typeof vi.fn>;
  let sessionState: WritableSignal<{ readonly status: string; readonly session?: SessionResponse }>;
  let listLots: ReturnType<typeof vi.fn>;
  let listWarehouses: ReturnType<typeof vi.fn>;
  let listOrderFulfillmentCandidates: ReturnType<typeof vi.fn>;
  let listFulfillmentWork: ReturnType<typeof vi.fn>;
  let listDispatchReadiness: ReturnType<typeof vi.fn>;
  let activeEpoch: number;

  beforeEach(async () => {
    getOperationsDashboard = vi.fn(() => of(response));
    listLots = vi.fn(() => of({
      items: [
        {
          id: "lot-1",
          warehouseId: "wh-1",
          zoneId: "z-1",
          catalogItemId: "cat-1",
          batchNumber: "LOT-2026-A",
          expirationDate: "2026-12-10",
          receivedAt: "2026-11-01T00:00:00Z",
          onHand: 12,
          reserved: 12,
          available: 0,
          unit: "kg",
          status: "AVAILABLE",
          version: 1,
          skuId: null,
          productionDate: null,
        },
      ],
      page: 0,
      size: 100,
      total: 1,
    }));
    listWarehouses = vi.fn(() => of({ items: [{ id: "wh-1", code: "WH-01", name: "Cold Hub", status: "ACTIVE", version: 1 }], page: 0, size: 50, total: 1 }));
    listOrderFulfillmentCandidates = vi.fn(() => of({
      items: [{ id: "ord-1", number: "SO-1001", clientAccountId: "c-1", status: "CONFIRMED", version: 1, lines: [{ catalogItemId: "cat-1", itemName: "Salmon", quantity: 4, unit: "kg" }] }],
      page: 0,
      size: 8,
      total: 1,
    }));
    listFulfillmentWork = vi.fn(() => of({
      items: [],
      page: 0,
      size: 8,
      totalItems: 0,
      asOf: "2026-12-02T12:00:00Z",
    }));
    listDispatchReadiness = vi.fn(() => of({
      items: [
        {
          orderNumber: "SO-2001",
          customerName: "Mercado Central",
          priority: "NORMAL",
          subjectKind: "SALES_ORDER",
          fulfillmentId: "ful-1",
          fulfillmentVersion: 1,
          fulfillmentStatus: "STAGED",
          physicalAllocationId: "pa-1",
          physicalAllocationStatus: "RESERVED",
          physicalAllocationVersion: 1,
          deliveryId: "del-1",
          deliveryStatus: "READY_FOR_ROUTE",
          deliveryVersion: 1,
          windowStart: "2026-12-02T15:00:00Z",
          windowEnd: "2026-12-02T17:00:00Z",
          windowSource: "SCHEDULED",
          allocationComplete: true,
          pickingComplete: true,
          pickingEvidenceComplete: true,
          ready: true,
          reasons: [],
          lines: [],
          asOf: "2026-12-02T12:00:00Z",
        },
      ],
      page: 0,
      size: 8,
      totalItems: 1,
      asOf: "2026-12-02T12:00:00Z",
    }));
    sessionState = signal({ status: "authenticated" });
    activeEpoch = lease.epoch;
    captureSessionLease = vi.fn(() =>
      sessionState().status === "authenticated"
        ? { ...lease, epoch: activeEpoch }
        : null,
    );
    isSessionLeaseCurrent = vi.fn(
      (candidate: PlatformSessionLease) =>
        sessionState().status === "authenticated" &&
        candidate.epoch === activeEpoch,
    );
    expireSessionIfCurrent = vi.fn(() => true);
    invalidateContextIfCurrent = vi.fn(() => true);
    await TestBed.configureTestingModule({
      imports: [PlatformOperationsOverviewComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([
          { path: "sign-in", component: SignInRouteStubComponent },
        ]),
        {
          provide: NEXA_API_HTTP_CONFIGURATION,
          useValue: { apiBaseUrl: "http://test.local/api/v1" },
        },
        { provide: NexaLogisticsApi, useValue: { getOperationsDashboard } },
        { provide: NexaWarehouseInventoryApi, useValue: { listLots, listWarehouses } },
        {
          provide: NexaFulfillmentReadinessApi,
          useValue: { listOrderFulfillmentCandidates, listFulfillmentWork, listDispatchReadiness },
        },
        {
          provide: PlatformSessionStore,
          useValue: {
            state: sessionState,
            captureSessionLease,
            isSessionLeaseCurrent,
            expireSessionIfCurrent,
            invalidateContextIfCurrent,
          },
        },
      ],
    }).compileComponents();
  });

  it("loads the server metrics as a read-only presentation projection", () => {
    const fixture = TestBed.createComponent(
      PlatformOperationsOverviewComponent,
    );
    fixture.detectChanges();

    expect(captureSessionLease).toHaveBeenCalledOnce();
    expect(getOperationsDashboard).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.textContent).toContain("Operations overview");
    expect(fixture.nativeElement.textContent).toContain("Ready for operations");
    expect(fixture.nativeElement.textContent).toContain(
      "Proof of delivery pending",
    );
    expect(fixture.nativeElement.textContent).toContain("11");
    expect(
      fixture.nativeElement.querySelectorAll(".operations-overview__metric"),
    ).toHaveLength(11);
    expect(fixture.nativeElement.querySelectorAll("button")).toHaveLength(1);
  });

  it("shows an ordinary forbidden state without exposing server detail or invalidating context", () => {
    getOperationsDashboard.mockReturnValueOnce(
      throwError(
        () =>
          new NexaApiError("forbidden", 403, {
            code: "OPERATION_NOT_ALLOWED",
            detail: "permission role internals must not reach the page",
          }),
      ),
    );
    const fixture = TestBed.createComponent(
      PlatformOperationsOverviewComponent,
    );
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      "not available for the current business context",
    );
    expect(fixture.nativeElement.textContent).not.toContain(
      "permission role internals",
    );
    expect(
      fixture.nativeElement.querySelector('[role="alert"]'),
    ).not.toBeNull();
    expect(invalidateContextIfCurrent).not.toHaveBeenCalled();
    expect(TestBed.inject(Router).url).not.toContain("/sign-in");
    expect(fixture.nativeElement.querySelectorAll("button")).toHaveLength(0);
  });

  it("expires only the captured session after an unauthorized read", async () => {
    getOperationsDashboard.mockReturnValueOnce(
      throwError(
        () =>
          new NexaApiError("unauthenticated", 401, {
            detail: "expired bearer",
          }),
      ),
    );
    const fixture = TestBed.createComponent(
      PlatformOperationsOverviewComponent,
    );
    fixture.detectChanges();
    await fixture.whenStable();

    expect(expireSessionIfCurrent).toHaveBeenCalledWith(lease);
    expect(TestBed.inject(Router).url).toContain("/sign-in");
    expect(fixture.nativeElement.textContent).not.toContain("expired bearer");
  });

  it("invalidates the captured context only for ACCESS_CONTEXT_INVALID", async () => {
    getOperationsDashboard.mockReturnValueOnce(
      throwError(
        () =>
          new NexaApiError("forbidden", 403, {
            code: "ACCESS_CONTEXT_INVALID",
          }),
      ),
    );
    const fixture = TestBed.createComponent(
      PlatformOperationsOverviewComponent,
    );
    fixture.detectChanges();
    await fixture.whenStable();

    expect(invalidateContextIfCurrent).toHaveBeenCalledWith(lease);
    expect(expireSessionIfCurrent).not.toHaveBeenCalled();
    expect(TestBed.inject(Router).url).toContain("/sign-in");
  });

  it("discards a late successful response after the active session changes", () => {
    const pending = new Subject<typeof response>();
    getOperationsDashboard.mockReturnValueOnce(pending.asObservable());
    const fixture = TestBed.createComponent(
      PlatformOperationsOverviewComponent,
    );
    fixture.detectChanges();
    isSessionLeaseCurrent.mockReturnValue(false);

    pending.next(response);
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelectorAll(".operations-overview__metric"),
    ).toHaveLength(0);
    expect(fixture.nativeElement.textContent).toContain(
      "The active session changed",
    );
  });

  it("clears ready metrics immediately when the session lease changes", () => {
    const fixture = TestBed.createComponent(
      PlatformOperationsOverviewComponent,
    );
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelectorAll(".operations-overview__metric"),
    ).toHaveLength(11);

    sessionState.set({ status: "selecting-context" });
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelectorAll(".operations-overview__metric"),
    ).toHaveLength(0);
    expect(fixture.nativeElement.textContent).toContain(
      "The active session changed",
    );
    expect(fixture.nativeElement.textContent).not.toContain(
      "Ready for operations",
    );

    sessionState.set({ status: "authenticated" });
    activeEpoch++;
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelectorAll(".operations-overview__metric"),
    ).toHaveLength(0);
    expect(
      fixture.nativeElement.querySelector("button")?.textContent,
    ).toContain("Try again");

    (
      fixture.nativeElement.querySelector("button") as HTMLButtonElement
    ).click();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelectorAll(".operations-overview__metric"),
    ).toHaveLength(11);

    sessionState.set({ status: "signing-out" });
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelectorAll(".operations-overview__metric"),
    ).toHaveLength(0);
    expect(fixture.nativeElement.textContent).toContain(
      "The active session changed",
    );
  });

  it("does not let a stale 401 expire a newer session", async () => {
    const pending = new Subject<typeof response>();
    getOperationsDashboard.mockReturnValueOnce(pending.asObservable());
    const fixture = TestBed.createComponent(
      PlatformOperationsOverviewComponent,
    );
    fixture.detectChanges();
    isSessionLeaseCurrent.mockReturnValue(false);

    pending.error(
      new NexaApiError("unauthenticated", 401, { detail: "stale response" }),
    );
    await fixture.whenStable();

    expect(expireSessionIfCurrent).not.toHaveBeenCalled();
    expect(TestBed.inject(Router).url).not.toContain("/sign-in");
    expect(fixture.nativeElement.textContent).toContain(
      "The active session changed",
    );
  });

  it("fails closed without dispatching when the API session has no complete scope", () => {
    captureSessionLease.mockReturnValue(null);
    const fixture = TestBed.createComponent(
      PlatformOperationsOverviewComponent,
    );
    fixture.detectChanges();

    expect(getOperationsDashboard).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain(
      "complete current Platform context is required",
    );
  });

  it("retries only the safe dashboard read after a recoverable failure", () => {
    getOperationsDashboard
      .mockReturnValueOnce(
        throwError(() => new NexaApiError("network", 0, null)),
      )
      .mockReturnValueOnce(of(response));
    const fixture = TestBed.createComponent(
      PlatformOperationsOverviewComponent,
    );
    fixture.detectChanges();
    const retry = fixture.nativeElement.querySelector(
      "button",
    ) as HTMLButtonElement;
    retry.click();
    fixture.detectChanges();

    expect(getOperationsDashboard).toHaveBeenCalledTimes(2);
    expect(
      fixture.nativeElement.querySelectorAll(".operations-overview__metric"),
    ).toHaveLength(11);
  });

  it("renders separated Warehouse overview without calling dispatch metrics endpoint", () => {
    sessionState.set({
      status: "authenticated",
      session: {
        surface: "PLATFORM",
        user: { userId: "wh-user", displayName: "Warehouse Op" },
        tenant: { tenantId: "tenant-1", tenantSlug: "t1" },
        workspace: { workspaceId: "ws-1", workspaceSlug: "w1" },
        membership: {
          membershipId: "mem-wh",
          roles: ["WAREHOUSE"],
          permissions: ["inventory.read", "warehouse.read", "fulfillment.read"],
        },
      },
    });

    const fixture = TestBed.createComponent(PlatformOperationsOverviewComponent);
    fixture.detectChanges();

    expect(getOperationsDashboard).not.toHaveBeenCalled();
    expect(listDispatchReadiness).not.toHaveBeenCalled();
    expect(listLots).toHaveBeenCalledOnce();
    expect(listOrderFulfillmentCandidates).toHaveBeenCalledOnce();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain("Warehouse preparation queue");
    expect(text).toContain("Warehouse · Stock & preparation");
    expect(text).toContain("Critical & blocked stock");
    expect(text).toContain("FEFO lots");
    expect(text).toContain("SO-1001");
    expect(text).toContain("LOT-2026-A");
    expect(fixture.nativeElement.querySelectorAll(".operations-kpi-card")).toHaveLength(4);
    expect(fixture.nativeElement.querySelector('a[href="/inventory"]')).not.toBeNull();
  });

  it("renders Dispatch readiness board alongside the 11 server metrics without duplicate dispatch clutter", () => {
    sessionState.set({
      status: "authenticated",
      session: {
        surface: "PLATFORM",
        user: { userId: "dp-user", displayName: "Dispatch Op" },
        tenant: { tenantId: "tenant-1", tenantSlug: "t1" },
        workspace: { workspaceId: "ws-1", workspaceSlug: "w1" },
        membership: {
          membershipId: "mem-dp",
          roles: ["DISPATCH"],
          permissions: ["logistics.read", "dispatch.read", "fulfillment.read"],
        },
      },
    });

    const fixture = TestBed.createComponent(PlatformOperationsOverviewComponent);
    fixture.detectChanges();

    expect(getOperationsDashboard).toHaveBeenCalledOnce();
    expect(listDispatchReadiness).toHaveBeenCalledOnce();
    expect(listLots).not.toHaveBeenCalled();
    const text = fixture.nativeElement.textContent;
    expect(text).toContain("Dispatch readiness queue");
    expect(text).toContain("Dispatch · Active shift");
    expect(text).toContain("Operational status by stage");
    expect(text).toContain("SO-2001");
    expect(text).toContain("Mercado Central");
    expect(text).not.toContain("Server projection breakdown");
    expect(text).not.toContain("Server operations projection");
    expect(fixture.nativeElement.querySelectorAll(".operations-kpi-card")).toHaveLength(4);
    expect(fixture.nativeElement.querySelectorAll(".operations-overview__metric")).toHaveLength(11);
    expect(fixture.nativeElement.querySelectorAll("button")).toHaveLength(1);
    expect(
      fixture.nativeElement.querySelector('[data-testid="operations-quick-actions"]'),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-testid="operations-action-banner"] a'),
    ).toBeNull();
    const headerPrimaryCtas = fixture.nativeElement.querySelectorAll(
      '.operations-overview__actions a[href="/fulfillment-delivery"]',
    );
    expect(headerPrimaryCtas).toHaveLength(1);
    expect(headerPrimaryCtas[0].textContent).toContain("Open dispatch board");
    expect(
      fixture.nativeElement.querySelectorAll(
        '[data-testid="operations-attention-section"] .operations-panel__head a',
      ),
    ).toHaveLength(0);
    const scopeNote = fixture.nativeElement.querySelector(
      '[data-testid="operations-dispatch-scope-note"]',
    ) as HTMLElement | null;
    expect(scopeNote?.textContent).toContain(
      "Lot stock levels and FEFO expiry alerts are managed in the Warehouse view.",
    );
    expect(scopeNote?.textContent).not.toContain("inventory.read");
    const routeNote = fixture.nativeElement.querySelector(
      '[data-testid="operations-route-note"]',
    ) as HTMLElement | null;
    expect(routeNote?.textContent).toContain(
      "Proof of delivery verification is integrated inside Fulfillment.",
    );
    expect(routeNote?.textContent).not.toContain("standalone operational analytics route");
  });

  it("keeps dispatch metrics visible while the queue loads, fails and recovers", () => {
    const pending = new Subject();
    listDispatchReadiness.mockReturnValueOnce(pending);
    const fixture = TestBed.createComponent(PlatformOperationsOverviewComponent);
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;

    expect(page.textContent).toContain("Loading orders");
    expect(page.textContent).not.toContain("No active items");

    pending.error(new Error("Network unavailable"));
    fixture.detectChanges();

    expect(page.textContent).toContain("Some orders could not be loaded");
    expect(page.textContent).not.toContain("No active items");
    expect(page.querySelector('[data-testid="operations-kpi-grid"]')).not.toBeNull();

    Array.from(page.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("Retry queue"))!.click();
    fixture.detectChanges();
    expect(page.textContent).toContain("SO-2001");
    expect(page.textContent).not.toContain("Some orders could not be loaded");
  });

  it("prioritizes attention orders first with explicit missing steps in Dispatch mode", () => {
    listDispatchReadiness.mockReturnValueOnce(
      of({
        items: [
          {
            orderNumber: "SO-READY-1",
            customerName: "Cliente Listo",
            priority: "HIGH",
            subjectKind: "SALES_ORDER",
            fulfillmentId: "ful-ready",
            fulfillmentVersion: 1,
            fulfillmentStatus: "STAGED",
            physicalAllocationId: "pa-1",
            physicalAllocationStatus: "RESERVED",
            physicalAllocationVersion: 1,
            deliveryId: "del-1",
            deliveryStatus: "READY_FOR_ROUTE",
            deliveryVersion: 1,
            windowStart: "2026-12-02T15:00:00Z",
            windowEnd: "2026-12-02T17:00:00Z",
            windowSource: "SCHEDULED",
            allocationComplete: true,
            pickingComplete: true,
            pickingEvidenceComplete: true,
            ready: true,
            reasons: [],
            lines: [],
            asOf: "2026-12-02T12:00:00Z",
          },
          {
            orderNumber: "SO-ATTN-1",
            customerName: "Cliente Bloqueado",
            priority: "NORMAL",
            subjectKind: "SALES_ORDER",
            fulfillmentId: "ful-attn",
            fulfillmentVersion: 1,
            fulfillmentStatus: "PICKING",
            physicalAllocationId: "pa-2",
            physicalAllocationStatus: "RESERVED",
            physicalAllocationVersion: 1,
            deliveryId: null,
            deliveryStatus: null,
            deliveryVersion: null,
            windowStart: null,
            windowEnd: null,
            windowSource: null,
            allocationComplete: false,
            pickingComplete: false,
            pickingEvidenceComplete: false,
            ready: false,
            reasons: ["PHYSICAL_ALLOCATION_NOT_CURRENT", "PICKING_EVIDENCE_INCOMPLETE"],
            lines: [],
            asOf: "2026-12-02T12:00:00Z",
          },
        ],
        page: 0,
        size: 8,
        totalItems: 2,
        asOf: "2026-12-02T12:00:00Z",
      }),
    );

    sessionState.set({
      status: "authenticated",
      session: {
        surface: "PLATFORM",
        user: { userId: "dp-user", displayName: "Dispatch Op" },
        tenant: { tenantId: "tenant-1", tenantSlug: "t1" },
        workspace: { workspaceId: "ws-1", workspaceSlug: "w1" },
        membership: {
          membershipId: "mem-dp",
          roles: ["DISPATCH"],
          permissions: ["logistics.read", "dispatch.read", "fulfillment.read"],
        },
      },
    });

    const fixture = TestBed.createComponent(PlatformOperationsOverviewComponent);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain("Dispatch attention queue");
    expect(text).toContain("Missing to advance");

    const rows = Array.from(
      fixture.nativeElement.querySelectorAll(
        '[data-testid="operations-attention-section"] tbody tr',
      ),
    ) as HTMLElement[];
    expect(rows).toHaveLength(2);
    expect(rows[0].classList.contains("operations-row--attention")).toBe(true);
    expect(rows[0].textContent).toContain("SO-ATTN-1");
    expect(rows[0].textContent).toContain("Update physical stock allocation");
    expect(rows[0].textContent).toContain("Complete warehouse picking evidence");
    expect(rows[0].textContent).toContain("Schedule delivery window");

    expect(rows[1].classList.contains("operations-row--attention")).toBe(false);
    expect(rows[1].textContent).toContain("SO-READY-1");
    expect(rows[1].textContent).toContain("Ready for route");
  });
});
