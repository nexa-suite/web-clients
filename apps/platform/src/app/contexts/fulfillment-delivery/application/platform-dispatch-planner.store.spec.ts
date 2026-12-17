import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { NexaApiError, NexaCommandRetryStore } from "@nexa/api";
import type {
  DispatchAssigneeResponse,
  DispatchDriverIncidentSummary,
  DispatchOutgoingGoodsCheckSummaryResponse,
  DispatchReadinessResponse,
  DriverAssignmentResponse,
  FulfillmentDeliveryResponse,
  FulfillmentPodResponse,
  FulfillmentResponse,
  PhysicalAllocationResponse,
} from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import type { PlatformSessionState } from "../../tenant-access-governance/application/public-api";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";
import { NexaFulfillmentDeliveryApi, NexaFulfillmentReadinessApi } from "@nexa/api";
import { PlatformDispatchPlannerStore } from "./platform-dispatch-planner.store";

const fulfillmentId = "fulfillment-1";
const allocationId = "allocation-1";
const allocationLineId = "allocation-line-1";
const driverId = "driver-membership-1";

describe("PlatformDispatchPlannerStore", () => {
  const lease = {
    epoch: 1,
    scope: {
      userId: "user-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      membershipId: "membership-1",
      surface: "PLATFORM" as const,
    },
  };
  let sessionState: ReturnType<typeof signal<PlatformSessionState>>;
  let activeEpoch: number;
  let reads: {
    getDispatchReadiness: ReturnType<typeof vi.fn>;
    getFulfillment: ReturnType<typeof vi.fn>;
    getPhysicalAllocation: ReturnType<typeof vi.fn>;
  };
  let commands: {
    getCurrentDriverAssignment: ReturnType<typeof vi.fn>;
    getCurrentDispatchOutgoingGoodsCheckSummary: ReturnType<typeof vi.fn>;
    getDelivery: ReturnType<typeof vi.fn>;
    listDispatchDriverIncidents: ReturnType<typeof vi.fn>;
    getCurrentPod: ReturnType<typeof vi.fn>;
    listDispatchAssignees: ReturnType<typeof vi.fn>;
    assignDriver: ReturnType<typeof vi.fn>;
    planDispatchWindow: ReturnType<typeof vi.fn>;
    dispatch: ReturnType<typeof vi.fn>;
    sealPod: ReturnType<typeof vi.fn>;
  };
  let retryValues: Map<string, string>;
  let retryWrite: ReturnType<typeof vi.fn>;
  let retryRemove: ReturnType<typeof vi.fn>;
  let store: PlatformDispatchPlannerStore;

  beforeEach(() => {
    retryValues = new Map();
    retryWrite = vi.fn((key: string, value: string) => retryValues.set(key, value));
    retryRemove = vi.fn((key: string) => retryValues.delete(key));
    vi.stubGlobal("crypto", {
      randomUUID: vi.fn(() => "123e4567-e89b-42d3-a456-426614174000"),
      subtle: {
        digest: vi.fn(async () => new Uint8Array(32).buffer),
      },
    });
    sessionState = signal<PlatformSessionState>({
      status: "authenticated",
      session: {
        membership: {
          permissions: [
            "dispatch.read",
            "dispatch.assign",
            "dispatch.schedule",
            "logistics.read",
            "dispatch.complete",
          ],
        },
      },
    });
    activeEpoch = lease.epoch;
    reads = {
      getDispatchReadiness: vi.fn(() => of(readiness())),
      getFulfillment: vi.fn(() =>
        of({ body: fulfillment("READY_FOR_DISPATCH", 5), etag: '"5"' }),
      ),
      getPhysicalAllocation: vi.fn(() =>
        of({ body: allocation(), etag: '"7"' }),
      ),
    };
    commands = {
      getCurrentDriverAssignment: vi.fn(() => of(null)),
      getCurrentDispatchOutgoingGoodsCheckSummary: vi.fn(() => of(null)),
      getDelivery: vi.fn(() =>
        of({ body: delivery("PLANNED", 1), etag: '"1"' }),
      ),
      getCurrentPod: vi.fn(() => of(null)),
      listDispatchDriverIncidents: vi.fn(() => of([])),
      listDispatchAssignees: vi.fn(() =>
        of<readonly DispatchAssigneeResponse[]>([
          { id: driverId, displayName: "Warehouse Driver" },
        ]),
      ),
      assignDriver: vi.fn(() =>
        of({ body: assignment(6), etag: '"6"' }),
      ),
      planDispatchWindow: vi.fn((_id: string, _etag: string, _key: string, body: unknown) =>
        of({
          body: {
            fulfillmentId,
            fulfillmentVersion: 6,
            revision: 1,
            ...(body as { windowStart: string; windowEnd: string; reason: string }),
            recordedByMembershipId: "membership-1",
            recordedAt: "2026-10-09T10:00:00Z",
            replayed: false,
          },
          etag: '"6"',
        }),
      ),
      dispatch: vi.fn(() =>
        of({ body: fulfillment("HANDED_OVER", 7), etag: '"7"' }),
      ),
      sealPod: vi.fn(() =>
        of({ body: pod("SEALED", 4), etag: '"4"' }),
      ),
    };
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
      PlatformDispatchPlannerStore,
        { provide: NexaFulfillmentReadinessApi, useValue: reads },
        { provide: NexaFulfillmentDeliveryApi, useValue: commands },
        {
          provide: NexaCommandRetryStore,
          useValue: {
            read: vi.fn((key: string) => retryValues.get(key) ?? null),
            write: retryWrite,
            remove: retryRemove,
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
    });
    store = TestBed.inject(PlatformDispatchPlannerStore);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    TestBed.resetTestingModule();
  });

  it("requires logistics.read before loading or assigning an eligible member", async () => {
    sessionState.set({
      status: "authenticated",
      session: {
        membership: { permissions: ["dispatch.read", "dispatch.assign"] },
      },
    });
    store.inspect(readiness(), lease);
    store.setDispatchAssignee(driverId);
    const inspection = store.state();

    expect(inspection.status).toBe("ready");
    if (inspection.status === "ready") {
      expect(inspection.assignees).toEqual([]);
      expect(store.canAssignDriver(inspection)).toBe(false);
    }
    expect(commands.listDispatchAssignees).not.toHaveBeenCalled();
    expect(await store.assignDriver()).toBe(false);
    expect(commands.assignDriver).not.toHaveBeenCalled();
  });

  it("plans and assigns, then hands off only from a fresh Warehouse check summary", async () => {
    store.inspect(readiness(), lease);
    store.setDispatchWindow("windowStart", "2026-10-10T10:00");
    store.setDispatchWindow("windowEnd", "2026-10-10T11:00");
    store.setDispatchWindowReason("Customer confirmed the receiving window");
    let inspection = store.state();
    expect(inspection.status).toBe("ready");
    if (inspection.status !== "ready") throw new Error("Dispatch inspection did not load.");
    store.setDispatchAssignee(driverId);
    expect(store.canAssignDriver(inspection)).toBe(false);
    expect(await store.assignDriver()).toBe(false);
    expect(commands.assignDriver).not.toHaveBeenCalled();
    expect(store.canPlanDispatchWindow(inspection)).toBe(true);
    expect(await store.planDispatchWindow()).toBe(true);
    expect(commands.planDispatchWindow).toHaveBeenCalledOnce();
    expect(commands.planDispatchWindow).toHaveBeenCalledWith(
      fulfillmentId,
      '"5"',
      expect.any(String),
      {
        windowStart: new Date("2026-10-10T10:00").toISOString(),
        windowEnd: new Date("2026-10-10T11:00").toISOString(),
        reason: "Customer confirmed the receiving window",
      },
    );
    const planned = store.state();
    expect(planned.status).toBe("ready");
    if (planned.status !== "ready") throw new Error("Planned dispatch state was lost.");
    expect(planned.fulfillment.version).toBe(6);
    expect(planned.etag).toBe('"6"');
    expect(planned.assignment).toBeNull();

    expect(await store.assignDriver()).toBe(true);
    expect(commands.assignDriver).toHaveBeenCalledWith(
      fulfillmentId,
      '"6"',
      expect.any(String),
      {
        responsibleMembershipId: driverId,
        physicalAllocationId: allocationId,
        physicalAllocationVersion: 7,
      },
    );
    const assigned = store.state();
    expect(assigned.status).toBe("ready");
    if (assigned.status !== "ready") throw new Error("Assigned dispatch state was lost.");
    expect(assigned.assignment?.current).toBe(true);
    expect(assigned.fulfillment.version).toBe(6);

    expect(store.canDispatch(assigned)).toBe(false);
    store.clear();
    reads.getFulfillment.mockReturnValueOnce(
      of({ body: fulfillment("READY_FOR_DISPATCH", 6), etag: '"6"' }),
    );
    commands.getCurrentDriverAssignment.mockReturnValueOnce(
      of({ body: assignment(6), etag: '"6"' }),
    );
    commands.getCurrentDispatchOutgoingGoodsCheckSummary.mockReturnValueOnce(
      of({ body: outgoingCheck(), etag: '"6"' }),
    );
    store.inspect(readiness(6), lease);
    inspection = store.state();
    expect(inspection.status).toBe("ready");
    if (inspection.status !== "ready") throw new Error("Dispatch inspection was lost.");
    expect(inspection.outgoingCheck).toEqual(outgoingCheck());
    expect(store.canDispatch(inspection)).toBe(true);
    expect(await store.dispatchFulfillment()).toBe(true);
    expect(commands.dispatch).toHaveBeenCalledWith(
      fulfillmentId,
      '"6"',
      expect.any(String),
      {
        physicalAllocationId: allocationId,
        physicalAllocationVersion: 7,
        driverAssignmentId: "assignment-1",
        driverAssignmentVersion: 6,
        outgoingGoodsCheckId: "outgoing-check-1",
      },
    );
    const handedOver = store.state();
    expect(handedOver.status).toBe("ready");
    if (handedOver.status === "ready") {
      expect(handedOver.fulfillment.status).toBe("HANDED_OVER");
      expect(handedOver.etag).toBe('"7"');
    }
  });

  it("does not allow a Warehouse permission to substitute for dispatch.complete", async () => {
    sessionState.set({
      status: "authenticated",
      session: {
        membership: {
          permissions: ["dispatch.read", "dispatch.assign", "logistics.read", "fulfillment.manage"],
        },
      },
    });
    commands.getCurrentDriverAssignment.mockReturnValueOnce(
      of({ body: assignment(5), etag: '"5"' }),
    );
    commands.getCurrentDispatchOutgoingGoodsCheckSummary.mockReturnValueOnce(
      of({ body: outgoingCheck(5), etag: '"5"' }),
    );
    store.inspect(readiness(5), lease);
    const inspection = store.state();
    expect(inspection.status).toBe("ready");
    if (inspection.status !== "ready") throw new Error("Dispatch inspection did not load.");

    expect(store.canDispatch(inspection)).toBe(false);
    expect(await store.dispatchFulfillment()).toBe(false);
    expect(commands.dispatch).not.toHaveBeenCalled();
  });

  it("seals only a current captured POD using the Delivery ETag and a scoped retry key", async () => {
    reads.getFulfillment.mockReturnValueOnce(
      of({ body: fulfillment("COMPLETED", 8), etag: '"8"' }),
    );
    commands.getDelivery.mockReturnValueOnce(
      of({ body: delivery("DELIVERED", 3), etag: '"3"' }),
    );
    commands.getCurrentPod.mockReturnValueOnce(
      of({ body: pod("CAPTURED", 3), etag: '"3"' }),
    );

    store.inspect(terminalReadiness(), lease);
    const current = store.state();
    expect(current.status).toBe("ready");
    if (current.status !== "ready") throw new Error("Delivery inspection did not load.");
    expect(store.canSealPod(current)).toBe(true);

    expect(await store.sealPod()).toBe(true);
    expect(commands.sealPod).toHaveBeenCalledWith(
      "delivery-1",
      '"3"',
      expect.any(String),
    );
    const sealed = store.state();
    expect(sealed.status).toBe("ready");
    if (sealed.status !== "ready") throw new Error("Sealed delivery state was lost.");
    expect(sealed.pod?.status).toBe("SEALED");
    expect(sealed.delivery?.version).toBe(4);
    expect(store.canSealPod(sealed)).toBe(false);
    expect(retryRemove).toHaveBeenCalledWith(expect.stringContaining(":pod-seal:"));
  });

  it("does not seal a current Delivery without dispatch.complete", async () => {
    sessionState.set({
      status: "authenticated",
      session: { membership: { permissions: ["dispatch.read"] } },
    });
    reads.getFulfillment.mockReturnValueOnce(
      of({ body: fulfillment("COMPLETED", 8), etag: '"8"' }),
    );
    commands.getDelivery.mockReturnValueOnce(
      of({ body: delivery("DELIVERED", 3), etag: '"3"' }),
    );
    commands.getCurrentPod.mockReturnValueOnce(
      of({ body: pod("CAPTURED", 3), etag: '"3"' }),
    );
    store.inspect(terminalReadiness(), lease);
    const current = store.state();
    expect(current.status).toBe("ready");
    if (current.status !== "ready") throw new Error("Delivery inspection did not load.");
    expect(store.canSealPod(current)).toBe(false);
    expect(await store.sealPod()).toBe(false);
    expect(commands.sealPod).not.toHaveBeenCalled();
  });

  it("does not seal a captured POD before the Delivery is delivered", async () => {
    reads.getFulfillment.mockReturnValueOnce(
      of({ body: fulfillment("COMPLETED", 8), etag: '"8"' }),
    );
    commands.getDelivery.mockReturnValueOnce(
      of({ body: delivery("IN_TRANSIT", 3), etag: '"3"' }),
    );
    commands.getCurrentPod.mockReturnValueOnce(
      of({ body: pod("CAPTURED", 3), etag: '"3"' }),
    );

    store.inspect(
      { ...terminalReadiness(), deliveryStatus: "IN_TRANSIT" },
      lease,
    );
    const current = store.state();
    expect(current.status).toBe("ready");
    if (current.status !== "ready") throw new Error("Delivery inspection did not load.");
    expect(store.canSealPod(current)).toBe(false);
    expect(await store.sealPod()).toBe(false);
    expect(commands.sealPod).not.toHaveBeenCalled();
  });

  it("ignores a late Driver incident failure from an expired inspection lease", () => {
    const pending = new Subject<readonly DispatchDriverIncidentSummary[]>();
    commands.listDispatchDriverIncidents.mockReturnValueOnce(pending);
    store.inspect(readiness(), lease);
    expect(store.state()).toMatchObject({ status: "ready", driverIncidents: { status: "loading" } });

    activeEpoch += 1;
    store.inspect(readiness(), { ...lease, epoch: activeEpoch });
    pending.error(new NexaApiError("unauthenticated", 401, null));

    expect(store.state()).toMatchObject({
      status: "ready",
      driverIncidents: { status: "ready", items: [] },
    });
    expect(TestBed.inject(PlatformSessionStore).expireSessionIfCurrent).not.toHaveBeenCalled();
  });

  it("loads fresh readiness when the selected Fulfillment and Delivery change", () => {
    const beforeHandoff = {
      ...readiness(),
      deliveryId: null,
      deliveryStatus: null,
      deliveryVersion: null,
    };
    store.inspect(beforeHandoff, lease);
    expect(store.state()).toMatchObject({ status: "ready", delivery: null });
    expect(commands.getDelivery).not.toHaveBeenCalled();
    expect(commands.listDispatchDriverIncidents).not.toHaveBeenCalled();

    reads.getDispatchReadiness.mockReturnValueOnce(of({
      ...readiness(6),
      fulfillmentStatus: "HANDED_OVER",
      deliveryStatus: "IN_TRANSIT",
      deliveryVersion: 3,
      ready: false,
    }));
    reads.getFulfillment.mockReturnValueOnce(
      of({ body: fulfillment("HANDED_OVER", 6), etag: '"6"' }),
    );
    commands.getDelivery.mockReturnValueOnce(
      of({ body: delivery("IN_TRANSIT", 3), etag: '"3"' }),
    );

    store.reload();

    expect(reads.getDispatchReadiness).toHaveBeenCalledWith(fulfillmentId);
    expect(commands.getDelivery).toHaveBeenCalledWith("delivery-1");
    expect(store.state()).toMatchObject({
      status: "ready",
      id: fulfillmentId,
      fulfillment: { status: "HANDED_OVER", version: 6 },
      delivery: { status: "IN_TRANSIT", version: 3 },
    });
  });

  it("drops a late readiness response after the active session changes", () => {
    store.inspect(readiness(), lease);
    const pending = new Subject<DispatchReadinessResponse>();
    reads.getDispatchReadiness.mockReturnValueOnce(pending);

    store.reload();
    expect(store.state().status).toBe("loading");
    activeEpoch += 1;
    pending.next(readiness(6));
    pending.complete();

    expect(reads.getFulfillment).toHaveBeenCalledOnce();
    expect(commands.getDelivery).toHaveBeenCalledOnce();
  });

  it("rejects stale readiness and keeps an ambiguous plan on the same ETag and retry key", async () => {
    reads.getFulfillment.mockReturnValueOnce(
      of({ body: fulfillment("READY_FOR_DISPATCH", 6), etag: '"6"' }),
    );
    store.inspect(readiness(), lease);
    expect(store.state().status).toBe("error");
    expect(commands.planDispatchWindow).not.toHaveBeenCalled();

    store.inspect(readiness(5), lease);
    store.setDispatchWindow("windowStart", "2026-10-10T10:00");
    store.setDispatchWindow("windowEnd", "2026-10-10T11:00");
    store.setDispatchWindowReason("Confirmed by customer");
    commands.planDispatchWindow
      .mockReturnValueOnce(
        throwError(() => new NexaApiError("network", 0, null)),
      )
      .mockImplementationOnce((_id: string, _etag: string, _key: string, body: {
        windowStart: string;
        windowEnd: string;
        reason: string;
      }) =>
        of({
          body: {
            fulfillmentId,
            fulfillmentVersion: 6,
            revision: 1,
            ...body,
            recordedByMembershipId: "membership-1",
            recordedAt: "2026-10-09T10:00:00Z",
            replayed: true,
          },
          etag: '"6"',
        }),
      );
    expect(await store.planDispatchWindow()).toBe(false);
    const failed = store.state();
    expect(failed.status).toBe("ready");
    if (failed.status !== "ready" || failed.command.status !== "error") {
      throw new Error("Expected an ambiguous dispatch-plan outcome.");
    }
    const { key, storageKey } = failed.command;
    expect(key).toBe("123e4567-e89b-42d3-a456-426614174000");
    expect(storageKey).toMatch(
      /^nexa:platform:fulfillment-command:user-1:tenant-1:workspace-1:membership-1:fulfillment-1:dispatch-window-plan:[a-f0-9]{64}$/,
    );
    expect(await store.retry()).toBe(true);
    expect(commands.planDispatchWindow).toHaveBeenCalledTimes(2);
    expect(commands.planDispatchWindow.mock.calls[0]).toEqual(
      commands.planDispatchWindow.mock.calls[1],
    );
    expect(commands.planDispatchWindow.mock.calls[0][1]).toBe('"5"');
    expect(commands.planDispatchWindow.mock.calls[0][2]).toBe(key);
    expect(retryWrite).toHaveBeenCalledOnce();
    expect(retryRemove).toHaveBeenCalledWith(storageKey);
  });

  it("auto-reloads the latest dispatch version on 412 conflict while preserving the form draft for deliberate retry", async () => {
    const uuidMock = vi.fn()
      .mockReturnValueOnce("123e4567-e89b-42d3-a456-426614174010")
      .mockReturnValueOnce("123e4567-e89b-42d3-a456-426614174011");
    let digestCalls = 0;
    vi.stubGlobal("crypto", {
      randomUUID: uuidMock,
      subtle: {
        digest: vi.fn(async () => new Uint8Array(32).fill(++digestCalls).buffer),
      },
    });
    reads.getFulfillment
      .mockReturnValueOnce(of({ body: fulfillment("READY_FOR_DISPATCH", 5), etag: '"5"' }))
      .mockReturnValueOnce(of({ body: fulfillment("READY_FOR_DISPATCH", 6), etag: '"6"' }));
    reads.getDispatchReadiness.mockReturnValueOnce(of(readiness(6)));
    commands.planDispatchWindow
      .mockReturnValueOnce(
        throwError(
          () =>
            new NexaApiError("precondition", 412, {
              code: "PRECONDITION_FAILED",
              detail: "ETag mismatch",
            }),
        ),
      )
      .mockImplementationOnce((_id: string, _etag: string, _key: string, body: {
        windowStart: string;
        windowEnd: string;
        reason: string;
      }) =>
        of({
          body: {
            fulfillmentId,
            fulfillmentVersion: 7,
            revision: 1,
            ...body,
            recordedByMembershipId: "membership-1",
            recordedAt: "2026-10-09T10:00:00Z",
            replayed: false,
          },
          etag: '"7"',
        }),
      );

    store.inspect(readiness(5), lease);
    store.setDispatchWindow("windowStart", "2026-10-10T10:00");
    store.setDispatchWindow("windowEnd", "2026-10-10T12:00");
    store.setDispatchWindowReason("Confirmed cold-chain slot");

    expect(await store.planDispatchWindow()).toBe(false);

    expect(retryRemove).toHaveBeenCalledOnce();
    expect(reads.getDispatchReadiness).toHaveBeenCalledWith(fulfillmentId);
    const refreshed = store.state();
    expect(refreshed.status).toBe("ready");
    if (refreshed.status !== "ready") throw new Error("Expected refreshed dispatch state.");
    expect(refreshed.fulfillment.version).toBe(6);
    expect(refreshed.etag).toBe('"6"');
    expect(refreshed.command).toMatchObject({
      status: "error",
      staleConflict: true,
      key: null,
      storageKey: null,
    });
    expect(store.isCommandLocked(refreshed.command)).toBe(false);
    expect(store.dispatchForm(fulfillmentId)).toMatchObject({
      windowStart: "2026-10-10T10:00",
      windowEnd: "2026-10-10T12:00",
      windowReason: "Confirmed cold-chain slot",
    });
    expect(store.canPlanDispatchWindow(refreshed)).toBe(true);

    expect(await store.planDispatchWindow()).toBe(true);
    expect(commands.planDispatchWindow).toHaveBeenNthCalledWith(
      2,
      fulfillmentId,
      '"6"',
      "123e4567-e89b-42d3-a456-426614174011",
      expect.objectContaining({ reason: "Confirmed cold-chain slot" }),
    );
  });

  it("auto-reloads Delivery and POD on 409 seal conflict and allows deliberate retry if still CAPTURED", async () => {
    reads.getFulfillment
      .mockReturnValueOnce(of({ body: fulfillment("COMPLETED", 8), etag: '"8"' }))
      .mockReturnValueOnce(of({ body: fulfillment("COMPLETED", 8), etag: '"8"' }));
    reads.getDispatchReadiness.mockReturnValueOnce(
      of({ ...terminalReadiness(), deliveryVersion: 4 }),
    );
    commands.getDelivery
      .mockReturnValueOnce(of({ body: delivery("DELIVERED", 3), etag: '"3"' }))
      .mockReturnValueOnce(of({ body: delivery("DELIVERED", 4), etag: '"4"' }));
    commands.getCurrentPod
      .mockReturnValueOnce(of({ body: pod("CAPTURED", 3), etag: '"3"' }))
      .mockReturnValueOnce(of({ body: pod("CAPTURED", 4), etag: '"4"' }));
    commands.sealPod
      .mockReturnValueOnce(
        throwError(() => new NexaApiError("conflict", 409, { code: "CONCURRENCY_CONFLICT" })),
      )
      .mockReturnValueOnce(of({ body: pod("SEALED", 5), etag: '"5"' }));

    store.inspect(terminalReadiness(), lease);
    expect(await store.sealPod()).toBe(false);
    expect(retryRemove).toHaveBeenCalledOnce();
    const refreshed = store.state();
    expect(refreshed.status).toBe("ready");
    if (refreshed.status !== "ready") throw new Error("Expected refreshed POD state.");
    expect(refreshed.delivery?.version).toBe(4);
    expect(refreshed.podCommand).toMatchObject({ status: "error", staleConflict: true, key: null });
    expect(store.canSealPod(refreshed)).toBe(true);

    expect(await store.sealPod()).toBe(true);
    expect(commands.sealPod).toHaveBeenNthCalledWith(2, "delivery-1", '"4"', expect.any(String));
  });
});

function fulfillment(
  status: FulfillmentResponse["status"],
  version: number,
): FulfillmentResponse {
  return {
    id: "fulfillment-1",
    salesOrderId: "sales-order-1",
    physicalAllocationId: "allocation-1",
    status,
    destinationSnapshot: null,
    version,
    createdAt: "2026-10-09T10:00:00Z",
    updatedAt: "2026-10-09T10:00:00Z",
    deliveryId: "delivery-1",
    deliveryStatus: "PLANNED",
    deliveryVersion: 1,
    lines: [],
  };
}

function allocation(): PhysicalAllocationResponse {
  return {
    allocationId,
    status: "ALLOCATED",
    version: 7,
    asOf: "2026-10-09T10:00:00Z",
    lines: [
      {
        physicalAllocationLineId: allocationLineId,
        skuId: "sku-1",
        catalogItemId: "item-1",
        warehouseId: "warehouse-1",
        zoneId: null,
        lotId: "allocated-lot-1",
        quantity: 5,
        releasedQuantity: 0,
        consumedQuantity: 0,
        remainingQuantity: 5,
        unit: "crate",
        expirationDate: null,
      },
    ],
  };
}

function readiness(version = 5): DispatchReadinessResponse {
  return {
    subjectKind: "PREPARED_FULFILLMENT",
    fulfillmentId,
    fulfillmentVersion: version,
    fulfillmentStatus: "READY_FOR_DISPATCH",
    physicalAllocationId: allocationId,
    physicalAllocationStatus: "ALLOCATED",
    physicalAllocationVersion: 7,
    deliveryId: "delivery-1",
    deliveryStatus: "PLANNED",
    deliveryVersion: 1,
    windowStart: null,
    windowEnd: null,
    windowSource: null,
    allocationComplete: true,
    pickingComplete: true,
    pickingEvidenceComplete: true,
    ready: true,
    reasons: [],
    lines: [],
    asOf: "2026-10-09T10:00:00Z",
  };
}

function terminalReadiness(): DispatchReadinessResponse {
  return {
    ...readiness(8),
    fulfillmentStatus: "COMPLETED",
    physicalAllocationStatus: "CONSUMED",
    deliveryStatus: "DELIVERED",
    deliveryVersion: 3,
    ready: false,
    reasons: ["FULFILLMENT_NOT_READY_FOR_DISPATCH"],
  };
}

function delivery(
  status: string,
  version: number,
): FulfillmentDeliveryResponse {
  return {
    id: "delivery-1",
    fulfillmentId,
    salesOrderId: "sales-order-1",
    status,
    destinationSnapshot: null,
    scheduledAt: null,
    dispatchedAt: "2026-10-09T10:00:00Z",
    deliveredAt: status === "DELIVERED" ? "2026-10-09T10:10:00Z" : null,
    version,
    attempts: [],
  };
}

function pod(
  status: FulfillmentPodResponse["status"],
  deliveryVersion: number,
): FulfillmentPodResponse {
  return {
    id: "pod-1",
    deliveryId: "delivery-1",
    status,
    receiverName: "Verified receiver",
    capturedAt: "2026-10-09T10:10:00Z",
    sealedAt: status === "SEALED" ? "2026-10-09T10:15:00Z" : null,
    photoEvidenceObjectId: null,
    signatureEvidenceObjectId: null,
    deliveryVersion,
  };
}

function assignment(version: number): DriverAssignmentResponse {
  return {
    id: "assignment-1",
    fulfillmentId,
    fulfillmentVersion: version,
    physicalAllocationId: allocationId,
    physicalAllocationVersion: 7,
    responsibleMembershipId: driverId,
    responsibleDisplayName: "Warehouse Driver",
    assignedAt: "2026-10-09T10:00:00Z",
    plannedDispatchAt: null,
    deliveryId: "delivery-1",
    current: true,
  };
}

function outgoingCheck(version = 6): DispatchOutgoingGoodsCheckSummaryResponse {
  return {
    id: "outgoing-check-1",
    fulfillmentId,
    fulfillmentVersion: version,
    physicalAllocationId: allocationId,
    physicalAllocationVersion: 7,
    matches: true,
    current: true,
    openDiscrepancy: false,
  };
}
