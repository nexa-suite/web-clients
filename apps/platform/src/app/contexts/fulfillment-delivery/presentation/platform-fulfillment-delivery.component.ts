import { DOCUMENT, DatePipe, TitleCasePipe } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, OnInit, effect, inject, signal, viewChild } from "@angular/core";
import { ActivatedRoute } from "@angular/router";
import { toObservable } from "@angular/core/rxjs-interop";
import { filter, take } from "rxjs";
import type {
  DispatchReadinessResponse,
  FulfillmentCandidateResponse,
  FulfillmentLineResponse,
  FulfillmentWorkItemResponse,
} from "@nexa/api";
import {
  NexaButton,
  NexaLoadingSkeleton,
  NexaStatusChip,
  type NexaStatusTone,
  startForegroundRefresh,
} from "nexa-ui";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";
import { DispatchWindowCalendarComponent } from "./dispatch-window-calendar.component";
import { FulfillmentQueuePagerComponent } from "./fulfillment-queue-pager.component";
import {
  PlatformDispatchPlannerStore,
  type DispatchPlannerState,
} from "../application/platform-dispatch-planner.store";
import { PlatformFulfillmentWorkbenchStore } from "../application/platform-fulfillment-workbench.store";
import {
  PlatformWarehouseLifecycleStore,
  type WarehouseLifecycleState,
} from "../application/platform-warehouse-lifecycle.store";

interface HandoffMissingItem {
  readonly item: string;
  readonly actor: string;
}

interface HandoffGuidance {
  readonly nextActor: string;
  readonly tone: NexaStatusTone;
  readonly summary: string;
  readonly missing: readonly HandoffMissingItem[];
}

type ReadyWarehouseInspection = Extract<WarehouseLifecycleState, { status: "ready" }>;
type ReadyDispatchInspection = Extract<DispatchPlannerState, { status: "ready" }>;

const WAREHOUSE_STAGES = [
  "ALLOCATED",
  "PICKING",
  "PICKED",
  "PACKED",
  "STAGED",
  "READY_FOR_DISPATCH",
  "HANDED_OVER",
] as const;

const WAREHOUSE_STAGE_LABELS: Readonly<Record<(typeof WAREHOUSE_STAGES)[number], string>> = {
  ALLOCATED: "Allocated",
  PICKING: "Picking",
  PICKED: "Picked",
  PACKED: "Packed",
  STAGED: "Staged",
  READY_FOR_DISPATCH: "Ready",
  HANDED_OVER: "Handed over",
};

@Component({
  selector: "platform-fulfillment-delivery",
  standalone: true,
  imports: [NexaButton, NexaLoadingSkeleton, NexaStatusChip, FulfillmentQueuePagerComponent, DispatchWindowCalendarComponent, DatePipe, TitleCasePipe],
  providers: [
    PlatformFulfillmentWorkbenchStore,
    PlatformWarehouseLifecycleStore,
    PlatformDispatchPlannerStore,
  ],
  templateUrl: "./platform-fulfillment-delivery.component.html",
  styleUrl: "./platform-fulfillment-delivery.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformFulfillmentDeliveryComponent implements OnInit {
  protected readonly workbench = inject(PlatformFulfillmentWorkbenchStore);
  protected readonly warehouseStore = inject(PlatformWarehouseLifecycleStore);
  protected readonly dispatchStore = inject(PlatformDispatchPlannerStore);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);

  private readonly dispatchInspection = viewChild<ElementRef<HTMLElement>>("dispatchInspection");

  constructor() {
    effect(() => this.dispatchInspection()?.nativeElement.focus());
  }

  protected readonly state = this.workbench.state;
  protected readonly hasFulfillmentManage = this.workbench.hasFulfillmentManage;
  protected readonly warehouseStages = WAREHOUSE_STAGES;
  protected readonly warehouseOrderNumber = signal<string | null>(null);

  protected readonly dispatchReason: Readonly<Record<string, string>> = {
    FULFILLMENT_NOT_READY_FOR_DISPATCH: "Warehouse preparation is still open.",
    PHYSICAL_ALLOCATION_NOT_CURRENT: "Verify the current stock allocation.",
    PICKING_INCOMPLETE: "Some items still need picking.",
    PICKING_EVIDENCE_INCOMPLETE: "Confirm the quantities picked.",
  };

  protected statusTone(status: string | null | undefined): NexaStatusTone {
    switch (status) {
      case "READY_FOR_DISPATCH":
      case "HANDED_OVER":
      case "DELIVERED":
      case "COMPLETED":
      case "SEALED":
      case "CONFIRMED":
        return "success";
      case "PICKED":
      case "PACKED":
      case "STAGED":
      case "CAPTURED":
      case "PARTIAL":
      case "PARTIALLY_DELIVERED":
      case "PARTIALLY_FULFILLED":
        return "warning";
      case "SHORTAGE":
      case "CANCELLED":
      case "REJECTED":
      case "FAILED":
        return "danger";
      case "ALLOCATED":
      case "PICKING":
      case "DISPATCHED":
      case "IN_TRANSIT":
      case "PLANNED":
      case "AWAITING_INVENTORY_RESERVATION":
        return "info";
      default:
        return "neutral";
    }
  }

  protected isPartialDelivery(status: string | null | undefined): boolean {
    return status === "PARTIAL" || status === "PARTIALLY_DELIVERED";
  }

  private returnGuidance(lines: readonly FulfillmentLineResponse[] = []): HandoffGuidance | null {
    const missing: HandoffMissingItem[] = [];
    for (const line of lines) {
      if (line.rejectedQuantity > 0) {
        missing.push({ actor: "Rejected", item: `${line.catalogItemId} · ${line.rejectedQuantity} ${line.unit}` });
      }
      if (line.cancelledQuantity > 0) {
        missing.push({ actor: "Undelivered", item: `${line.catalogItemId} · ${line.cancelledQuantity} ${line.unit}` });
      }
    }
    if (!missing.length) return null;
    return {
      nextActor: "Warehouse",
      tone: "warning",
      summary: "Check returned quantities against the original lots. Keep them separate from available stock until Warehouse decides their disposition.",
      missing,
    };
  }

  protected warehouseHandoffGuidance(
    inspection: ReadyWarehouseInspection,
  ): HandoffGuidance {
    const returns = this.returnGuidance(inspection.fulfillment.lines);
    if (returns) return returns;
    switch (inspection.fulfillment.status) {
      case "ALLOCATED":
        return {
          nextActor: "Warehouse",
          tone: "info",
          summary: "Stock is allocated. Warehouse needs to start picking.",
          missing: [{ item: "Start picking for allocated lines", actor: "Warehouse" }],
        };
      case "PICKING":
        return {
          nextActor: "Warehouse",
          tone: "info",
          summary:
            "Picking is open. Warehouse needs to confirm picked quantities, scanned lots, and warehouses.",
          missing: [
            { item: "Confirm actual picked quantities and lots", actor: "Warehouse" },
          ],
        };
      case "SHORTAGE":
        return {
          nextActor: "Warehouse",
          tone: "danger",
          summary:
            "A picking shortage is open. Warehouse must record a shortage resolution before packing can continue.",
          missing: [{ item: "Record shortage resolution reason", actor: "Warehouse" }],
        };
      case "PICKED":
        return {
          nextActor: "Warehouse",
          tone: "warning",
          summary: "Picking is confirmed. Warehouse needs to pack this fulfillment.",
          missing: [{ item: "Pack fulfillment", actor: "Warehouse" }],
        };
      case "PACKED":
        return {
          nextActor: "Warehouse",
          tone: "warning",
          summary: "Goods are packed. Warehouse needs to stage them for dispatch.",
          missing: [{ item: "Stage fulfillment", actor: "Warehouse" }],
        };
      case "STAGED":
        return {
          nextActor: "Warehouse",
          tone: "warning",
          summary:
            "Goods are staged. Warehouse needs to mark the fulfillment ready for dispatch.",
          missing: [{ item: "Mark ready for dispatch", actor: "Warehouse" }],
        };
      case "READY_FOR_DISPATCH": {
        const check = inspection.outgoingCheck;
        if (!check) {
          return {
            nextActor: "Warehouse",
            tone: "warning",
            summary:
              "Ready for dispatch. Warehouse must verify staged goods after Dispatch plans the window and assigns a driver.",
            missing: [
              { item: "Record outgoing goods check", actor: "Warehouse" },
              {
                item: "Plan delivery window, assign driver, and record handoff",
                actor: "Dispatch",
              },
            ],
          };
        }
        if (check.openDiscrepancy && this.warehouseStore.showOutgoingResolution(inspection)) {
          return {
            nextActor: "Warehouse",
            tone: "warning",
            summary:
              "Recount matches the allocation. Warehouse needs to record why the outgoing discrepancy can be closed before handoff.",
            missing: [{ item: "Resolve outgoing discrepancy", actor: "Warehouse" }],
          };
        }
        if (check.openDiscrepancy || !check.matches) {
          return {
            nextActor: "Warehouse",
            tone: "danger",
            summary:
              "An outgoing goods discrepancy blocks handoff. Warehouse must recount staged goods and resolve the discrepancy.",
            missing: [
              {
                item: "Recount staged goods and resolve outgoing discrepancy",
                actor: "Warehouse",
              },
            ],
          };
        }
        const checkCurrent =
          check.current &&
          check.fulfillmentVersion === inspection.fulfillment.version &&
          check.physicalAllocationId === inspection.allocation.allocationId &&
          check.physicalAllocationVersion === inspection.allocation.version;
        if (!checkCurrent) {
          return {
            nextActor: "Warehouse",
            tone: "warning",
            summary:
              "The previous outgoing goods check is stale for this version. Warehouse must record a fresh check.",
            missing: [{ item: "Record a current outgoing goods check", actor: "Warehouse" }],
          };
        }
        return {
          nextActor: "Dispatch",
          tone: "success",
          summary:
            "Staged goods are verified for this version. Handoff now moves to Dispatch to release the shipment to the driver.",
          missing: [{ item: "Record dispatch handoff to driver", actor: "Dispatch" }],
        };
      }
      case "HANDED_OVER":
        return {
          nextActor: "Driver",
          tone: "info",
          summary:
            "Handed over to the driver. Driver executes transit and delivery in Operations Mobile.",
          missing: [],
        };
      case "COMPLETED":
        return {
          nextActor: "Complete",
          tone: "success",
          summary: "Fulfillment and delivery handoff are completed.",
          missing: [],
        };
      default:
        return {
          nextActor: "Warehouse",
          tone: this.statusTone(inspection.fulfillment.status),
          summary: `Current fulfillment status is ${inspection.fulfillment.status.replaceAll("_", " ")}.`,
          missing: [],
        };
    }
  }

  protected dispatchHandoffGuidance(
    dispatch: ReadyDispatchInspection,
  ): HandoffGuidance {
    const returns = this.returnGuidance(dispatch.fulfillment.lines);
    if (returns) return returns;
    const status = dispatch.fulfillment.status;
    if (
      status !== "READY_FOR_DISPATCH" &&
      status !== "HANDED_OVER" &&
      status !== "COMPLETED"
    ) {
      const missing: HandoffMissingItem[] = dispatch.readiness.reasons.length
        ? dispatch.readiness.reasons.map((reason) => ({
            item: this.dispatchReason[reason] ?? reason.replaceAll("_", " "),
            actor: "Warehouse",
          }))
        : [{ item: "Complete warehouse preparation", actor: "Warehouse" }];
      return {
        nextActor: "Warehouse",
        tone: status === "SHORTAGE" ? "danger" : "warning",
        summary: `Warehouse preparation is still open (${status.replaceAll("_", " ")}). Dispatch waits until Warehouse marks it ready for dispatch.`,
        missing,
      };
    }

    if (status === "READY_FOR_DISPATCH") {
      const missing: HandoffMissingItem[] = [];
      const windowReady =
        dispatch.readiness.windowStart !== null &&
        dispatch.readiness.windowEnd !== null;
      if (!windowReady) {
        missing.push({ item: "Plan delivery window", actor: "Dispatch" });
      }
      const assignmentReady =
        dispatch.assignment?.current === true &&
        dispatch.assignment.fulfillmentVersion === dispatch.fulfillment.version &&
        dispatch.assignment.physicalAllocationId === dispatch.allocation.allocationId &&
        dispatch.assignment.physicalAllocationVersion === dispatch.allocation.version;
      if (!assignmentReady) {
        missing.push({
          item: dispatch.assignment
            ? "Refresh or confirm driver assignment for current version"
            : "Assign driver",
          actor: "Dispatch",
        });
      }
      const check = dispatch.outgoingCheck;
      const checkReady =
        check?.current === true &&
        check.matches === true &&
        !check.openDiscrepancy &&
        check.fulfillmentVersion === dispatch.fulfillment.version &&
        check.physicalAllocationId === dispatch.allocation.allocationId &&
        check.physicalAllocationVersion === dispatch.allocation.version;
      if (!checkReady) {
        missing.push({
          item: check?.openDiscrepancy
            ? "Resolve open outgoing goods discrepancy"
            : check
              ? "Record a fresh outgoing goods check for this version"
              : "Record outgoing goods check",
          actor: "Warehouse",
        });
      }
      if (missing.length === 0) {
        return {
          nextActor: "Dispatch",
          tone: "success",
          summary:
            "Delivery window, driver assignment, and outgoing goods check are all verified. Dispatch can record handoff now.",
          missing: [{ item: "Record dispatch handoff to driver", actor: "Dispatch" }],
        };
      }
      const dispatchHasOpenStep = !windowReady || !assignmentReady;
      return {
        nextActor: dispatchHasOpenStep ? "Dispatch" : "Warehouse",
        tone: check?.openDiscrepancy ? "danger" : "warning",
        summary: dispatchHasOpenStep
          ? "Dispatch steps are still pending before Warehouse can finalize the outgoing check and handoff."
          : "Dispatch planning and driver assignment are set. Waiting on Warehouse to verify staged goods before handoff.",
        missing,
      };
    }

    const deliveryStatus =
      dispatch.delivery?.status ?? dispatch.readiness.deliveryStatus;
    const podStatus = dispatch.pod?.status ?? null;
    if (this.isPartialDelivery(deliveryStatus)) {
      return {
        nextActor: "Driver / Dispatch",
        tone: "warning",
        summary:
          podStatus === "SEALED"
            ? "Partial delivery proof is sealed, but this order is not completed. Remaining undelivered items await follow-up or continuation by Driver and Dispatch."
            : "Delivery is partial—this order is not completed. Remaining undelivered items await follow-up or continuation by Driver and Dispatch.",
        missing: [
          {
            item: "Coordinate follow-up for remaining undelivered items (order is not completed)",
            actor: "Driver / Dispatch",
          },
        ],
      };
    }
    if (podStatus === "SEALED") {
      return {
        nextActor: "Complete",
        tone: "success",
        summary: "Proof of delivery is sealed and finalized.",
        missing: [],
      };
    }
    if (deliveryStatus === "DELIVERED" && podStatus === "CAPTURED") {
      return {
        nextActor: "Dispatch or Buyer",
        tone: "warning",
        summary:
          "Delivery is marked delivered with a captured proof of delivery. Dispatch can seal the POD here, or the Buyer can confirm via QR.",
        missing: [
          {
            item: "Seal proof of delivery (or await Buyer QR confirmation)",
            actor: "Dispatch or Buyer",
          },
        ],
      };
    }
    if (deliveryStatus === "DELIVERED") {
      return {
        nextActor: "Driver",
        tone: "info",
        summary:
          "Delivery is delivered. Waiting for captured proof of delivery before Dispatch can seal it.",
        missing: [{ item: "Capture proof of delivery", actor: "Driver" }],
      };
    }
    if (deliveryStatus === "FAILED" || deliveryStatus === "CANCELLED") {
      return {
        nextActor: "Dispatch",
        tone: "danger",
        summary: `Delivery ended as ${deliveryStatus.replaceAll("_", " ")}. Review the outcome and coordinate follow-up.`,
        missing: [{ item: "Coordinate delivery recovery or exception follow-up", actor: "Dispatch" }],
      };
    }
    const driverLabel = dispatch.assignment?.responsibleDisplayName;
    return {
      nextActor: "Driver",
      tone: "info",
      summary: driverLabel
        ? `Handed over to ${driverLabel}. Driver operates delivery in Operations Mobile.`
        : "Handed over. Driver operates delivery in Operations Mobile.",
      missing: [
        {
          item: "Operate transit, delivery outcome, and proof of delivery in Operations Mobile",
          actor: "Driver",
        },
      ],
    };
  }

  protected stageLabel(stage: (typeof WAREHOUSE_STAGES)[number]): string {
    return WAREHOUSE_STAGE_LABELS[stage];
  }

  protected stageState(
    currentStatus: string,
    stage: (typeof WAREHOUSE_STAGES)[number],
  ): "done" | "current" | "pending" {
    if (currentStatus === "SHORTAGE") {
      if (stage === "ALLOCATED") return "done";
      if (stage === "PICKING") return "current";
      return "pending";
    }
    const currentIndex = WAREHOUSE_STAGES.indexOf(
      currentStatus as (typeof WAREHOUSE_STAGES)[number],
    );
    const stageIndex = WAREHOUSE_STAGES.indexOf(stage);
    if (currentIndex < 0) return "pending";
    if (stageIndex < currentIndex) return "done";
    if (stageIndex === currentIndex) return "current";
    return "pending";
  }

  ngOnInit(): void {
    this.refresh();
    const dispatchId = this.route.snapshot.queryParamMap.get("dispatch");
    const lease = this.workbench.state().lease;
    if (lease && dispatchId && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(dispatchId)) {
      this.dispatchStore.inspectById(dispatchId, lease);
    }
    this.startPolling();
  }

  protected refresh(): void {
    this.warehouseStore.clear();
    this.dispatchStore.clear();
    this.workbench.refresh();
  }

  protected changeCandidatePage(offset: number): void {
    this.workbench.changeCandidatePage(offset);
  }

  protected inspectWork(item: FulfillmentWorkItemResponse): void {
    const lease = this.workbench.state().lease;
    if (!lease) {
      this.workbench.refresh();
      return;
    }
    const current = this.warehouseStore.state();
    if (current.status !== "idle" && current.id === item.fulfillmentId) {
      this.warehouseStore.clear();
      return;
    }
    this.warehouseOrderNumber.set(item.orderNumber ?? null);
    this.warehouseStore.inspect(item.fulfillmentId, lease, item.physicalAllocationId);
  }

  protected reloadWarehouseInspection(): void {
    const current = this.warehouseStore.state();
    if (current.status === "idle" || this.workbench.state().lease === null) {
      this.refresh();
    }
    else this.warehouseStore.reload();
  }

  protected inspectDispatch(readiness: DispatchReadinessResponse): void {
    const lease = this.workbench.state().lease;
    if (!lease) {
      this.workbench.refresh();
      return;
    }
    const current = this.dispatchStore.state();
    if (current.status !== "idle" && current.id === readiness.fulfillmentId) {
      this.dispatchStore.clear();
      return;
    }
    this.dispatchStore.inspect(readiness, lease);
  }

  protected focusDispatchStep(id: string): void {
    this.document.getElementById(id)?.focus();
  }

  protected reloadDispatchInspection(): void {
    const current = this.dispatchStore.state();
    if (current.status === "idle" || this.workbench.state().lease === null) {
      this.refresh();
    }
    else this.dispatchStore.reload();
  }

  protected openOrder(
    candidate: FulfillmentCandidateResponse,
    preserveStart = false,
  ): void {
    this.workbench.openOrder(candidate, preserveStart);
  }

  protected retryOrder(id: string): void {
    this.workbench.retryOrder(id);
  }

  protected startFulfillment(): void {
    this.workbench.startFulfillment();
  }

  protected startPicking(): void {
    this.runWarehouseCommand(() => this.warehouseStore.startPicking());
  }

  protected confirmPicking(): void {
    this.runWarehouseCommand(() => this.warehouseStore.confirmPicking());
  }

  protected resolveShortage(): void {
    this.runWarehouseCommand(() => this.warehouseStore.resolveShortage());
  }

  protected packFulfillment(): void {
    this.runWarehouseCommand(() => this.warehouseStore.packFulfillment());
  }

  protected stageFulfillment(): void {
    this.runWarehouseCommand(() => this.warehouseStore.stageFulfillment());
  }

  protected markReadyForDispatch(): void {
    this.runWarehouseCommand(() => this.warehouseStore.markReadyForDispatch());
  }

  protected retryFulfillmentCommand(): void {
    this.runWarehouseCommand(() => this.warehouseStore.retry());
  }

  protected assignDriver(): void {
    this.runDispatchCommand(() => this.dispatchStore.assignDriver());
  }

  protected continuationLineLabel(dispatch: ReadyDispatchInspection, fulfillmentLineId: string): string {
    return dispatch.fulfillment.lines.find((line) => line.id === fulfillmentLineId)?.catalogItemId ?? "Item";
  }

  protected planDispatchWindow(): void {
    this.runDispatchCommand(() => this.dispatchStore.planDispatchWindow());
  }

  protected recordWarehouseOutgoingCheck(): void {
    this.runWarehouseCommand(() => this.warehouseStore.recordOutgoingGoodsCheck());
  }

  protected resolveWarehouseOutgoingDiscrepancy(): void {
    this.runWarehouseCommand(() => this.warehouseStore.resolveOutgoingDiscrepancy());
  }

  protected dispatchFulfillment(): void {
    this.runDispatchCommand(() => this.dispatchStore.dispatchFulfillment());
  }

  protected sealDeliveryPod(): void {
    this.runDispatchCommand(() => this.dispatchStore.sealPod());
  }

  protected retryPodSealCommand(): void {
    this.runDispatchCommand(() => this.dispatchStore.retryPodSeal());
  }

  protected retryDispatchCommand(): void {
    this.runDispatchCommand(() => this.dispatchStore.retry());
  }

  private runWarehouseCommand(action: () => Promise<boolean>): void {
    const current = this.warehouseStore.state();
    if (current.status !== "ready") return;
    void action().then((succeeded) => {
      if (succeeded) this.workbench.refreshBoards(current.lease);
    });
  }

  private runDispatchCommand(action: () => Promise<boolean>): void {
    const current = this.dispatchStore.state();
    if (current.status !== "ready") return;
    void action().then((succeeded) => {
      if (succeeded) this.workbench.refreshBoards(current.lease);
    });
  }

  private startPolling(): void {
    const lease = this.workbench.state().lease;
    if (!lease) return;
    const stopWhen = toObservable(this.sessions.state, { injector: this.injector }).pipe(
      filter(() => !this.sessions.isSessionLeaseCurrent(lease)),
      take(1),
    );
    startForegroundRefresh({
      document: this.document,
      destroyRef: this.destroyRef,
      stopWhen,
      refresh: () => this.workbench.refreshBoardsForPolling(lease),
    });
  }
}
