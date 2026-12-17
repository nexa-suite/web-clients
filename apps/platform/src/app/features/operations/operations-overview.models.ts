import type {
  DispatchReadinessResponse,
  FulfillmentCandidateResponse,
  FulfillmentWorkItemResponse,
  LogisticsOperationsDashboardResponse,
  WarehouseInventoryLotResponse,
} from "@nexa/api";

export type OperationsCapabilityMode = "dispatch" | "warehouse" | "combined";

export type OperationsSemanticTone =
  | "info"
  | "warning"
  | "danger"
  | "success"
  | "dispatch"
  | "neutral";

export interface OperationsStatusBadge {
  readonly label: string;
  readonly icon: string;
  readonly tone: OperationsSemanticTone;
}

export interface OperationsMetricViewModel {
  readonly id: keyof LogisticsOperationsDashboardResponse;
  readonly label: string;
  readonly icon: string;
  readonly tone: "work" | "dispatch" | "attention" | "complete";
  readonly value: number;
}

export interface OperationsKpiCard {
  readonly id: string;
  readonly label: string;
  readonly subtitle: string;
  readonly icon: string;
  readonly tone: OperationsSemanticTone;
  readonly value: number;
  readonly route: string;
}

export interface OperationsWorkRow {
  readonly id: string;
  readonly code: string;
  readonly primaryText: string;
  readonly stage: OperationsStatusBadge;
  readonly secondaryBadge: OperationsStatusBadge | null;
  readonly metaText: string;
  readonly needsAttention: boolean;
  readonly missingSteps: readonly string[];
  readonly route: string;
  readonly actionLabel: string;
  readonly dispatchFulfillmentId?: string;
}

export interface OperationsAlertItem {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly badge: OperationsStatusBadge;
  readonly route: string;
}

const DISPATCH_CAPABILITY_KEYS = new Set([
  "logistics.read",
  "dispatch.read",
  "operations.dashboard.read",
  "logistics.analytics.read",
  "logistics:read",
]);

const metricDefinitions: readonly Omit<OperationsMetricViewModel, "value">[] = [
  { id: "readyForOperations", label: "Ready for operations", icon: "pi-inbox", tone: "work" },
  { id: "preparing", label: "Preparing", icon: "pi-box", tone: "work" },
  { id: "assigned", label: "Assigned", icon: "pi-users", tone: "dispatch" },
  { id: "scheduled", label: "Scheduled", icon: "pi-calendar", tone: "dispatch" },
  { id: "readyForRoute", label: "Ready for route", icon: "pi-truck", tone: "dispatch" },
  { id: "inRoute", label: "In route", icon: "pi-map-marker", tone: "dispatch" },
  { id: "incidents", label: "Incidents", icon: "pi-exclamation-circle", tone: "attention" },
  { id: "deliveredToday", label: "Delivered today", icon: "pi-check-circle", tone: "complete" },
  { id: "temperatureAlerts", label: "Temperature alerts", icon: "pi-exclamation-triangle", tone: "attention" },
  { id: "podPending", label: "Proof of delivery pending", icon: "pi-file-edit", tone: "attention" },
  { id: "reservationsReady", label: "Reservations ready", icon: "pi-bookmark", tone: "work" },
];

export function resolveOperationsCapabilityMode(
  permissions: readonly string[] | undefined,
  hasSessionPayload: boolean,
): OperationsCapabilityMode {
  if (!hasSessionPayload) return "dispatch";
  const granted = permissions ?? [];
  const hasDispatch = granted.some((key) => DISPATCH_CAPABILITY_KEYS.has(key));
  const hasWarehouse = granted.includes("inventory.read");
  if (hasDispatch && hasWarehouse) return "combined";
  if (hasWarehouse) return "warehouse";
  return "dispatch";
}

/** Translates the transport response into the view's fixed, read-only metric set. */
export function toOperationsMetricViewModels(
  response: LogisticsOperationsDashboardResponse,
): readonly OperationsMetricViewModel[] {
  return metricDefinitions.map((metric) => {
    const value = response?.[metric.id];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
      throw new Error("The operational overview response is incomplete.");
    }
    return { ...metric, value };
  });
}

export function toDispatchKpiCards(
  response: LogisticsOperationsDashboardResponse,
  exceptionsRoute: string,
): readonly OperationsKpiCard[] {
  const readyWork = response.readyForOperations + response.preparing;
  const activeDispatches =
    response.assigned + response.scheduled + response.readyForRoute + response.inRoute;
  const attentionTotal = response.incidents + response.temperatureAlerts;

  return [
    {
      id: "dispatch-work",
      label: "Ready & preparing",
      subtitle: `${response.reservationsReady} reservations ready`,
      icon: "pi-inbox",
      tone: "info",
      value: readyWork,
      route: "/fulfillment-delivery",
    },
    {
      id: "dispatch-active",
      label: "Active dispatches",
      subtitle: `${response.readyForRoute} ready for route · ${response.inRoute} in route`,
      icon: "pi-send",
      tone: "dispatch",
      value: activeDispatches,
      route: "/fulfillment-delivery",
    },
    {
      id: "dispatch-pod",
      label: "Pending POD",
      subtitle: `${response.deliveredToday} delivered today`,
      icon: "pi-camera",
      tone: response.podPending > 0 ? "warning" : "success",
      value: response.podPending,
      route: "/fulfillment-delivery",
    },
    {
      id: "dispatch-alerts",
      label: "Incidents & temperature",
      subtitle: `${response.incidents} incidents · ${response.temperatureAlerts} temperature alerts`,
      icon: "pi-exclamation-triangle",
      tone: attentionTotal > 0 ? "danger" : "success",
      value: attentionTotal,
      route: exceptionsRoute,
    },
  ];
}

export function toWarehouseKpiCards(params: {
  readonly criticalLotsCount: number;
  readonly fefoLotsCount: number;
  readonly awaitingWarehouseCount: number;
  readonly activeFulfillmentsCount: number;
  readonly warehousesCount: number;
}): readonly OperationsKpiCard[] {
  return [
    {
      id: "warehouse-critical-stock",
      label: "Critical & blocked stock",
      subtitle: "Zero available, blocked or quarantined lots",
      icon: "pi-database",
      tone: params.criticalLotsCount > 0 ? "danger" : "success",
      value: params.criticalLotsCount,
      route: "/inventory",
    },
    {
      id: "warehouse-fefo-lots",
      label: "FEFO lots (≤ 30 days)",
      subtitle: "Lots closest to expiration requiring rotation",
      icon: "pi-clock",
      tone: params.fefoLotsCount > 0 ? "warning" : "success",
      value: params.fefoLotsCount,
      route: "/inventory",
    },
    {
      id: "warehouse-awaiting",
      label: "Orders awaiting warehouse",
      subtitle: "Confirmed orders ready to allocate and pick",
      icon: "pi-inbox",
      tone: "info",
      value: params.awaitingWarehouseCount,
      route: "/fulfillment-delivery",
    },
    {
      id: "warehouse-active-fulfillments",
      label: "Active fulfillments",
      subtitle: `${params.warehousesCount} active warehouse(s) in scope`,
      icon: "pi-box",
      tone: "dispatch",
      value: params.activeFulfillmentsCount,
      route: "/fulfillment-delivery",
    },
  ];
}

const HANDLED_READINESS_REASONS = new Set([
  "PHYSICAL_ALLOCATION_NOT_CURRENT",
  "PICKING_EVIDENCE_INCOMPLETE",
  "FULFILLMENT_NOT_READY_FOR_DISPATCH",
]);

function mapUnknownReadinessReason(reason: string): string {
  return `Resolve ${formatOperationsCode(reason).toLowerCase()}`;
}

function priorityRank(priority: string | null | undefined): number {
  switch ((priority ?? "").toUpperCase()) {
    case "HIGH":
      return 0;
    case "NORMAL":
      return 1;
    case "LOW":
      return 2;
    default:
      return 3;
  }
}

function compareDispatchReadinessPriority(
  a: DispatchReadinessResponse,
  b: DispatchReadinessResponse,
): number {
  if (a.ready !== b.ready) {
    return a.ready ? 1 : -1;
  }
  return priorityRank(a.priority) - priorityRank(b.priority);
}

/**
 * Translates dispatch readiness flags and reason codes into concrete,
 * operator-friendly next actions required before route dispatch.
 */
export function describeMissingToAdvance(
  item: DispatchReadinessResponse,
): readonly string[] {
  const steps: string[] = [];
  const pushStep = (step: string): void => {
    if (!steps.includes(step)) steps.push(step);
  };

  if (
    !item.allocationComplete ||
    item.reasons.includes("PHYSICAL_ALLOCATION_NOT_CURRENT")
  ) {
    pushStep("Update physical stock allocation");
  }

  if (
    !item.pickingComplete ||
    !item.pickingEvidenceComplete ||
    item.reasons.includes("PICKING_EVIDENCE_INCOMPLETE")
  ) {
    pushStep("Complete warehouse picking evidence");
  } else if (item.reasons.includes("FULFILLMENT_NOT_READY_FOR_DISPATCH")) {
    pushStep("Finish warehouse staging before dispatch");
  }

  for (const reason of item.reasons) {
    if (!reason?.trim() || HANDLED_READINESS_REASONS.has(reason)) continue;
    pushStep(mapUnknownReadinessReason(reason));
  }

  if (!item.windowStart) {
    pushStep("Schedule delivery window");
  }

  if (item.ready && !item.deliveryId) {
    pushStep("Assign driver and confirm dispatch");
  }

  if (!item.ready && steps.length === 0) {
    pushStep("Complete dispatch readiness review");
  }

  return steps;
}

export function toDispatchWorkRows(
  items: readonly DispatchReadinessResponse[],
): readonly OperationsWorkRow[] {
  return [...items]
    .sort(compareDispatchReadinessPriority)
    .slice(0, 6)
    .map((item) => {
      const code = item.orderNumber?.trim() || item.fulfillmentId.slice(0, 8).toUpperCase();
      const deliveryStage = item.deliveryStatus || item.fulfillmentStatus;
      const readiness: OperationsStatusBadge = item.ready
        ? { label: "Ready", icon: "pi-check-circle", tone: "success" }
        : { label: "Needs attention", icon: "pi-exclamation-circle", tone: "warning" };
      const windowText = item.windowStart
        ? formatShortDateTime(item.windowStart)
        : "Window not scheduled";
      const missingSteps = item.ready
        ? !item.deliveryId
          ? ["Assign driver and confirm dispatch"]
          : []
        : describeMissingToAdvance(item);

      return {
        id: item.fulfillmentId,
        code,
        primaryText: item.customerName?.trim() || "Assigned customer account",
        stage: mapOperationsStageBadge(deliveryStage),
        secondaryBadge: readiness,
        metaText: windowText,
        needsAttention: !item.ready,
        missingSteps,
        route: "/fulfillment-delivery",
        actionLabel: "Open",
        dispatchFulfillmentId: item.fulfillmentId,
      };
    });
}

export function toWarehouseWorkRows(
  candidates: readonly FulfillmentCandidateResponse[],
  fulfillments: readonly FulfillmentWorkItemResponse[],
): readonly OperationsWorkRow[] {
  const candidateRows: OperationsWorkRow[] = candidates.map((candidate) => ({
    id: `cand-${candidate.id}`,
    code: candidate.number || candidate.id.slice(0, 8).toUpperCase(),
    primaryText: `${candidate.lines.length} ${candidate.lines.length === 1 ? "line" : "lines"} to prepare`,
    stage: { label: "Awaiting start", icon: "pi-inbox", tone: "info" },
    secondaryBadge: { label: "Reservation", icon: "pi-bookmark", tone: "neutral" },
    metaText: "Ready to start fulfillment",
    needsAttention: false,
    missingSteps: [],
    route: "/fulfillment-delivery",
    actionLabel: "Start",
  }));

  const fulfillmentRows: OperationsWorkRow[] = fulfillments.map((item) => ({
    id: `ful-${item.fulfillmentId}`,
    code: item.orderNumber?.trim() || item.salesOrderId.slice(0, 8).toUpperCase(),
    primaryText: `${item.lineCount} ${item.lineCount === 1 ? "line" : "lines"} in warehouse`,
    stage: mapOperationsStageBadge(item.status),
    secondaryBadge: null,
    metaText: `Allocation v${item.allocationVersion}`,
    needsAttention: false,
    missingSteps: [],
    route: "/fulfillment-delivery",
    actionLabel: "Open",
  }));

  return [...candidateRows, ...fulfillmentRows].slice(0, 6);
}

export function classifyWarehouseLots(
  lots: readonly WarehouseInventoryLotResponse[],
  nowMs = Date.now(),
): {
  readonly criticalLots: readonly WarehouseInventoryLotResponse[];
  readonly fefoLots: readonly WarehouseInventoryLotResponse[];
  readonly alerts: readonly OperationsAlertItem[];
} {
  const criticalLots = lots.filter(
    (lot) => lot.available <= 0 || lot.status.toUpperCase() !== "AVAILABLE",
  );
  const fefoLots = lots
    .filter((lot) => {
      const days = daysUntilDate(lot.expirationDate, nowMs);
      return days !== null && days <= 30;
    })
    .sort((a, b) => (daysUntilDate(a.expirationDate, nowMs) ?? 999) - (daysUntilDate(b.expirationDate, nowMs) ?? 999));

  const alerts: OperationsAlertItem[] = [];
  const seen = new Set<string>();

  for (const lot of criticalLots.slice(0, 4)) {
    seen.add(lot.id);
    const blocked = lot.status.toUpperCase() !== "AVAILABLE";
    alerts.push({
      id: `crit-${lot.id}`,
      title: `Lot ${lot.batchNumber}`,
      description: `Available ${lot.available} / on-hand ${lot.onHand} ${lot.unit} · Exp ${lot.expirationDate}`,
      badge: {
        label: blocked ? formatOperationsCode(lot.status) : "No stock",
        icon: "pi-exclamation-circle",
        tone: "danger",
      },
      route: "/inventory",
    });
  }

  for (const lot of fefoLots) {
    if (alerts.length >= 6) break;
    if (seen.has(lot.id)) continue;
    const days = daysUntilDate(lot.expirationDate, nowMs) ?? 30;
    alerts.push({
      id: `fefo-${lot.id}`,
      title: `FEFO Lot ${lot.batchNumber}`,
      description: `Expires ${lot.expirationDate} · ${lot.available} ${lot.unit} available`,
      badge: {
        label: days <= 0 ? "Expired" : `${days}d left`,
        icon: "pi-clock",
        tone: days <= 10 ? "danger" : "warning",
      },
      route: "/inventory",
    });
  }

  return { criticalLots, fefoLots, alerts };
}

export function toDispatchAlerts(
  response: LogisticsOperationsDashboardResponse,
  readinessItems: readonly DispatchReadinessResponse[],
  exceptionsRoute: string,
): readonly OperationsAlertItem[] {
  const alerts: OperationsAlertItem[] = [];

  if (response.temperatureAlerts > 0) {
    alerts.push({
      id: "dispatch-temp-alert",
      title: `${response.temperatureAlerts} temperature alert(s)`,
      description: "Active cold-chain deviations requiring immediate dispatch inspection.",
      badge: { label: "Temperature", icon: "pi-exclamation-triangle", tone: "danger" },
      route: exceptionsRoute,
    });
  }

  if (response.incidents > 0) {
    alerts.push({
      id: "dispatch-incident-alert",
      title: `${response.incidents} open delivery incident(s)`,
      description: "Active delivery incidents reported by transport or operations.",
      badge: { label: "Incident", icon: "pi-exclamation-circle", tone: "danger" },
      route: exceptionsRoute,
    });
  }

  if (response.podPending > 0) {
    alerts.push({
      id: "dispatch-pod-alert",
      title: `${response.podPending} proof of delivery pending`,
      description: "Completed or active deliveries awaiting receiver confirmation or evidence.",
      badge: { label: "POD pending", icon: "pi-file-edit", tone: "warning" },
      route: "/fulfillment-delivery",
    });
  }

  for (const item of [...readinessItems].sort(compareDispatchReadinessPriority)) {
    if (alerts.length >= 6) break;
    if (item.ready) continue;
    const missing = describeMissingToAdvance(item);
    alerts.push({
      id: `readiness-${item.fulfillmentId}`,
      title: item.orderNumber?.trim() || `Fulfillment ${item.fulfillmentId.slice(0, 8)}`,
      description:
        missing.length > 0
          ? missing.join(" · ")
          : "Pending allocation, picking, or window readiness.",
      badge: { label: "Needs attention", icon: "pi-exclamation-circle", tone: "warning" },
      route: "/fulfillment-delivery",
    });
  }

  return alerts;
}

export function mapOperationsStageBadge(status: string | null | undefined): OperationsStatusBadge {
  const normalized = (status ?? "").toUpperCase();
  switch (normalized) {
    case "ALLOCATED":
    case "PLANNED":
    case "READY_FOR_OPERATIONS":
      return { label: formatOperationsCode(normalized), icon: "pi-inbox", tone: "info" };
    case "PICKING":
    case "PACKED":
    case "STAGED":
    case "PREPARING":
    case "ASSIGNED":
    case "SCHEDULED":
      return { label: formatOperationsCode(normalized), icon: "pi-box", tone: "warning" };
    case "DISPATCHED":
    case "IN_TRANSIT":
    case "IN_ROUTE":
    case "READY_FOR_ROUTE":
      return { label: formatOperationsCode(normalized), icon: "pi-truck", tone: "dispatch" };
    case "DELIVERED":
    case "COMPLETED":
      return { label: formatOperationsCode(normalized), icon: "pi-check-circle", tone: "success" };
    case "FAILED":
    case "CANCELLED":
    case "INCIDENT":
      return { label: formatOperationsCode(normalized), icon: "pi-exclamation-circle", tone: "danger" };
    default:
      return {
        label: formatOperationsCode(normalized || "PENDING"),
        icon: "pi-tag",
        tone: "neutral",
      };
  }
}

export function formatOperationsCode(raw: string | null | undefined): string {
  if (!raw?.trim()) return "Pending";
  return raw
    .trim()
    .toLowerCase()
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

function daysUntilDate(dateString: string | null | undefined, nowMs: number): number | null {
  if (!dateString?.trim()) return null;
  const parsed = new Date(dateString);
  if (Number.isNaN(parsed.getTime())) return null;
  return Math.ceil((parsed.getTime() - nowMs) / 86_400_000);
}

function formatShortDateTime(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString("en-US", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
