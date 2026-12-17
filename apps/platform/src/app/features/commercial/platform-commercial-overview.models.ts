import type {
  AuditEventView,
  BusinessDocumentResponse,
  CreditConfigurationCustomerAccount,
  NotificationResponse,
  OperationalExceptionView,
  PurchaseRequestSummary,
  SalesOrder,
} from "@nexa/api";

export type CommercialRoleScope = "owner" | "bom" | "sales";

export type CommercialTone =
  | "info"
  | "warning"
  | "cold"
  | "danger"
  | "success"
  | "neutral";

export interface CommercialStatusBadge {
  readonly label: string;
  readonly icon: string;
  readonly tone: CommercialTone;
}

export interface CommercialKpiCard {
  readonly id: string;
  readonly label: string;
  readonly subtitle: string;
  readonly icon: string;
  readonly tone: CommercialTone;
  readonly route: string;
  readonly queryParams?: Readonly<Record<string, string>>;
  readonly count: number | null;
}

export interface CommercialPriorityRow {
  readonly id: string;
  readonly code: string;
  readonly accountName: string;
  readonly status: CommercialStatusBadge;
  readonly secondaryBadge: CommercialStatusBadge | null;
  readonly detailText: string;
  readonly dateLabel: string;
  readonly route: string;
  readonly actionLabel: string;
}

export interface CommercialDocumentRow {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly status: CommercialStatusBadge;
  readonly route: string;
}

export interface CommercialExceptionRow {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly severity: CommercialStatusBadge;
  readonly statusLabel: string;
  readonly route: string;
}

export interface CommercialCreditAccountRow {
  readonly id: string;
  readonly commercialName: string;
  readonly status: CommercialStatusBadge;
  readonly route: string;
}

export interface CommercialNotificationRow {
  readonly id: string;
  readonly title: string;
  readonly message: string;
  readonly icon: string;
  readonly tone: CommercialTone;
  readonly timeLabel: string;
  readonly unread: boolean;
}

export interface CommercialAuditRow {
  readonly id: string;
  readonly label: string;
  readonly areaLabel: string;
  readonly subjectLabel: string;
  readonly icon: string;
  readonly tone: CommercialTone;
  readonly timeLabel: string;
}

export interface CommercialQuickAction {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly route: string;
  readonly primary?: boolean;
}

export function resolveCommercialRoleScope(
  roles: readonly string[],
): CommercialRoleScope | null {
  if (roles.includes("COMPANY_OWNER")) return "owner";
  if (roles.includes("BUSINESS_OPERATIONS_MANAGER")) return "bom";
  if (roles.includes("SALES")) return "sales";
  return null;
}

export function commercialScopeCopy(scope: CommercialRoleScope): {
  readonly title: string;
  readonly subtitle: string;
  readonly eyebrow: string;
  readonly bannerNote: string;
} {
  switch (scope) {
    case "owner":
      return {
        title: "Actividad comercial de la empresa",
        subtitle:
          "Solicitudes de compra, pedidos en curso, cartera de clientes y documentos autorizados.",
        eyebrow: "Comercial · Alcance de empresa",
        bannerNote:
          "Prioriza solicitudes por validar, seguimiento documental y límites de crédito vigentes.",
      };
    case "bom":
      return {
        title: "Supervisión comercial",
        subtitle:
          "Pedidos de vendedores supervisados, cartera comercial, crédito e incidencias operativas.",
        eyebrow: "Supervisión · Cartera supervisada",
        bannerNote:
          "Supervisa pedidos comprometidos, cuentas de clientes y coordinación de excepciones de entrega.",
      };
    case "sales":
      return {
        title: "Tu cartera comercial",
        subtitle:
          "Revisa solicitudes de compradores asignados, pedidos activos y estado documental.",
        eyebrow: "Comercial · Cartera activa",
        bannerNote:
          "Prioriza la revisión comercial de solicitudes y el seguimiento de tus pedidos activos.",
      };
  }
}

export function mapPurchaseRequestBadge(status: string): CommercialStatusBadge {
  switch (status.toUpperCase()) {
    case "SUBMITTED":
      return { label: "Enviada", icon: "pi-inbox", tone: "info" };
    case "IN_REVIEW":
    case "UNDER_REVIEW":
      return { label: "En revisión", icon: "pi-search", tone: "warning" };
    case "MATERIAL_CHANGE_PROPOSED":
    case "NEEDS_ADJUSTMENT":
      return { label: "Ajuste propuesto", icon: "pi-sliders-h", tone: "warning" };
    case "CONVERTED":
    case "APPROVED":
      return { label: "Convertida", icon: "pi-check-circle", tone: "success" };
    case "REJECTED":
    case "CANCELLED":
    case "WITHDRAWN":
    case "EXPIRED":
      return { label: "Cerrada", icon: "pi-times-circle", tone: "danger" };
    default:
      return { label: formatCodeLabel(status), icon: "pi-tag", tone: "neutral" };
  }
}

export function mapPriorityBadge(priority: string | null | undefined): CommercialStatusBadge {
  const normalized = (priority ?? "NORMAL").toUpperCase();
  if (normalized === "HIGH" || normalized === "URGENT" || normalized === "CRITICAL") {
    return { label: "Alta", icon: "pi-arrow-up", tone: "danger" };
  }
  if (normalized === "LOW") {
    return { label: "Baja", icon: "pi-arrow-down", tone: "neutral" };
  }
  return { label: "Normal", icon: "pi-minus", tone: "warning" };
}

export function mapSalesOrderBadge(status: string): CommercialStatusBadge {
  switch (status.toUpperCase()) {
    case "CONFIRMED":
    case "CREATED":
      return { label: "Confirmado", icon: "pi-check", tone: "info" };
    case "IN_FULFILLMENT":
    case "PREPARING":
    case "ALLOCATED":
      return { label: "En preparación", icon: "pi-box", tone: "warning" };
    case "DISPATCHED":
    case "IN_TRANSIT":
    case "IN_ROUTE":
      return { label: "En ruta", icon: "pi-truck", tone: "cold" };
    case "DELIVERED":
    case "COMPLETED":
      return { label: "Entregado", icon: "pi-check-circle", tone: "success" };
    case "PARTIALLY_DELIVERED":
      return { label: "Entrega parcial", icon: "pi-exclamation-circle", tone: "warning" };
    case "CANCELLED":
    case "REJECTED":
    case "BLOCKED":
    case "ON_HOLD":
      return { label: "Bloqueado / Cerrado", icon: "pi-ban", tone: "danger" };
    default:
      return { label: formatCodeLabel(status), icon: "pi-tag", tone: "neutral" };
  }
}

export function mapDocumentBadge(status: string): CommercialStatusBadge {
  switch (status.toUpperCase()) {
    case "READY":
    case "GENERATED":
    case "AVAILABLE":
    case "ISSUED":
      return { label: "Disponible", icon: "pi-check-circle", tone: "success" };
    case "PENDING":
    case "REQUESTED":
    case "GENERATING":
    case "IN_PROGRESS":
      return { label: "En proceso", icon: "pi-clock", tone: "warning" };
    case "FAILED":
    case "REJECTED":
    case "OBSERVED":
      return { label: "Con observación", icon: "pi-exclamation-triangle", tone: "danger" };
    default:
      return { label: formatCodeLabel(status), icon: "pi-file", tone: "neutral" };
  }
}

export function mapExceptionSeverityBadge(severity: string): CommercialStatusBadge {
  switch (severity.toUpperCase()) {
    case "CRITICAL":
    case "HIGH":
      return { label: "Alta", icon: "pi-exclamation-circle", tone: "danger" };
    case "MEDIUM":
      return { label: "Media", icon: "pi-exclamation-triangle", tone: "warning" };
    default:
      return { label: "Baja", icon: "pi-info-circle", tone: "info" };
  }
}

export function mapCreditAccountBadge(status: string): CommercialStatusBadge {
  switch (status.toUpperCase()) {
    case "ACTIVE":
      return { label: "Activa", icon: "pi-check-circle", tone: "success" };
    case "SUSPENDED":
    case "BLOCKED":
      return { label: "Suspendida", icon: "pi-ban", tone: "danger" };
    default:
      return { label: formatCodeLabel(status), icon: "pi-circle", tone: "neutral" };
  }
}

export function toPurchaseRequestPriorityRow(
  request: PurchaseRequestSummary,
  accountNames: ReadonlyMap<string, string>,
): CommercialPriorityRow {
  return {
    id: request.id,
    code: request.code || request.id.slice(0, 8).toUpperCase(),
    accountName: accountNames.get(request.clientAccountId) ?? "Cuenta comercial",
    status: mapPurchaseRequestBadge(request.status),
    secondaryBadge: mapPriorityBadge(request.priority),
    detailText: `${request.lineCount} ${request.lineCount === 1 ? "línea" : "líneas"}`,
    dateLabel: formatShortDate(request.requestedDeliveryDate),
    route: `/sales/purchase-requests/${request.id}`,
    actionLabel: "Revisar",
  };
}

export function toSalesOrderPriorityRow(
  order: SalesOrder,
  accountNames: ReadonlyMap<string, string>,
): CommercialPriorityRow {
  return {
    id: order.id,
    code: order.number || order.id.slice(0, 8).toUpperCase(),
    accountName: accountNames.get(order.clientAccountId) ?? "Cuenta comercial",
    status: mapSalesOrderBadge(order.status),
    secondaryBadge: mapPriorityBadge(order.priority),
    detailText: formatMoney(order.total, order.currency),
    dateLabel: formatShortDate(order.requestedDeliveryDate),
    route: `/sales/orders/${order.id}`,
    actionLabel: "Abrir",
  };
}

export function toDocumentRow(
  doc: BusinessDocumentResponse,
  accountNames: ReadonlyMap<string, string>,
): CommercialDocumentRow {
  const clientLabel = doc.clientAccountId
    ? accountNames.get(doc.clientAccountId)
    : null;
  const reference = doc.documentNumber || formatCodeLabel(doc.subjectType);
  return {
    id: doc.id,
    title: formatCodeLabel(doc.documentType),
    subtitle: clientLabel ? `${reference} · ${clientLabel}` : `${reference} · ${doc.format}`,
    status: mapDocumentBadge(doc.status),
    route: `/documents/${doc.id}`,
  };
}

export function toExceptionRow(
  item: OperationalExceptionView,
): CommercialExceptionRow {
  return {
    id: item.id,
    title: formatCodeLabel(item.type),
    subtitle:
      item.reason?.trim() ||
      item.description?.trim() ||
      item.place?.trim() ||
      "Incidencia reportada en entrega",
    severity: mapExceptionSeverityBadge(item.severity),
    statusLabel: formatCodeLabel(item.status),
    route: "/operations/exceptions",
  };
}

export function toCreditAccountRow(
  account: CreditConfigurationCustomerAccount,
): CommercialCreditAccountRow {
  return {
    id: account.id,
    commercialName: account.commercialName,
    status: mapCreditAccountBadge(account.status),
    route: "/credit-configuration",
  };
}

export function toNotificationRow(
  notification: NotificationResponse,
): CommercialNotificationRow {
  const category = (notification.category ?? "").toUpperCase();
  const isDanger = category.includes("EXCEPTION") || category.includes("FAIL") || category.includes("REJECT");
  const isWarning = category.includes("CREDIT") || category.includes("CHANGE") || category.includes("ALERT");
  const isSuccess = category.includes("DELIVER") || category.includes("CONFIRM") || category.includes("COMPLETE");
  const tone: CommercialTone = isDanger
    ? "danger"
    : isWarning
      ? "warning"
      : isSuccess
        ? "success"
        : "info";
  const icon = isDanger
    ? "pi-exclamation-circle"
    : isWarning
      ? "pi-exclamation-triangle"
      : isSuccess
        ? "pi-check-circle"
        : "pi-bell";
  return {
    id: notification.id,
    title: notification.title,
    message: notification.message,
    icon,
    tone,
    timeLabel: formatShortDateTime(notification.createdAt),
    unread: notification.readAt === null,
  };
}

const AUDIT_EVENT_LABELS: Readonly<
  Record<string, { readonly label: string; readonly icon: string; readonly tone: CommercialTone }>
> = {
  PURCHASE_REQUEST_SUBMITTED: { label: "Solicitud de compra enviada", icon: "pi-inbox", tone: "info" },
  PURCHASE_REQUEST_REVIEWED: { label: "Solicitud de compra revisada", icon: "pi-search", tone: "info" },
  PURCHASE_REQUEST_CONVERTED: { label: "Solicitud convertida en pedido", icon: "pi-check-circle", tone: "success" },
  PURCHASE_REQUEST_REJECTED: { label: "Solicitud de compra rechazada", icon: "pi-times-circle", tone: "danger" },
  MATERIAL_CHANGE_PROPOSED: { label: "Cambio material propuesto", icon: "pi-sliders-h", tone: "warning" },
  SALES_ORDER_CREATED: { label: "Pedido de venta creado", icon: "pi-file-edit", tone: "info" },
  SALES_ORDER_CONFIRMED: { label: "Pedido de venta confirmado", icon: "pi-check-circle", tone: "success" },
  SALES_ORDER_CANCELLED: { label: "Pedido de venta cancelado", icon: "pi-times-circle", tone: "danger" },
  SALES_ORDER_REJECTED: { label: "Pedido de venta rechazado", icon: "pi-ban", tone: "danger" },
  COMMERCIAL_COMMITMENT_CREATED: { label: "Compromiso comercial registrado", icon: "pi-briefcase", tone: "info" },
  CREDIT_ACCOUNT_CONFIGURATION_CHANGED: { label: "Configuración de crédito actualizada", icon: "pi-sliders-h", tone: "warning" },
  RECEIVABLE_SETTLEMENT_CHANGED: { label: "Liquidación de cobranza actualizada", icon: "pi-wallet", tone: "success" },
  FINANCIAL_ADJUSTMENT_RECORDED: { label: "Ajuste financiero registrado", icon: "pi-calculator", tone: "warning" },
  PAYMENT_RECEIVED: { label: "Pago registrado", icon: "pi-credit-card", tone: "success" },
  PAYMENT_RECONCILED: { label: "Pago conciliado", icon: "pi-check-circle", tone: "success" },
  WALLET_REFUND_ISSUED: { label: "Reembolso a billetera emitido", icon: "pi-wallet", tone: "info" },
  BUSINESS_DOCUMENT_GENERATED: { label: "Documento comercial generado", icon: "pi-file", tone: "info" },
  BUSINESS_DOCUMENT_UPLOADED: { label: "Documento de respaldo cargado", icon: "pi-upload", tone: "info" },
  PHYSICAL_ALLOCATION_RESERVED: { label: "Stock asignado al pedido", icon: "pi-box", tone: "info" },
  FULFILLMENT_STARTED: { label: "Preparación en almacén iniciada", icon: "pi-box", tone: "info" },
  DELIVERY_DISPATCHED: { label: "Entrega despachada a ruta", icon: "pi-truck", tone: "cold" },
  DELIVERY_COMPLETED: { label: "Entrega completada", icon: "pi-check-circle", tone: "success" },
  DELIVERY_DELIVERED: { label: "Entrega confirmada", icon: "pi-check-circle", tone: "success" },
  DRIVER_DELIVERY_INCIDENT_RECORDED: { label: "Incidencia de entrega reportada", icon: "pi-exclamation-triangle", tone: "danger" },
  DRIVER_DELIVERY_INCIDENT_EVIDENCE_ATTACHED: { label: "Evidencia de incidencia adjuntada", icon: "pi-camera", tone: "warning" },
  TEMPERATURE_ALERT_RECORDED: { label: "Alerta de cadena de frío", icon: "pi-exclamation-triangle", tone: "danger" },
  TENANT_MEMBER_INVITED: { label: "Invitación de equipo enviada", icon: "pi-user-plus", tone: "info" },
  MEMBERSHIP_ROLE_ASSIGNED: { label: "Rol de membresía actualizado", icon: "pi-shield", tone: "warning" },
  WORKSPACE_UPDATED: { label: "Espacio de trabajo actualizado", icon: "pi-cog", tone: "info" },
  ORGANIZATION_PROFILE_UPDATED: { label: "Perfil de empresa actualizado", icon: "pi-building", tone: "info" },
  SUPPORT_CONSENT_GRANTED: { label: "Consentimiento de soporte autorizado", icon: "pi-lock-open", tone: "warning" },
  SUPPORT_CONSENT_REVOKED: { label: "Consentimiento de soporte revocado", icon: "pi-lock", tone: "neutral" },
};

const AUDIT_WORK_AREA_LABELS: Readonly<Record<string, string>> = {
  PLATFORM: "Plataforma",
  PORTAL: "Portal de compradores",
  DRIVER: "Reparto",
  SYSTEM: "Sistema",
  PAYMENTS: "Pagos",
  INVENTORY_AVAILABILITY: "Almacén",
  WAREHOUSE: "Almacén",
  FULFILLMENT_DELIVERY: "Despacho y entrega",
  FULFILLMENT: "Preparación",
  DISPATCH: "Despacho",
  SALES: "Comercial",
  SALES_COMMITMENT: "Comercial",
  COMMERCIAL: "Comercial",
  CREDIT: "Crédito",
  CREDIT_RECEIVABLES: "Crédito y cobranzas",
  DOCUMENTS: "Documentos",
  BUSINESS_DOCUMENTS: "Documentos",
  TENANT_ACCESS_GOVERNANCE: "Accesos",
};

const AUDIT_SUBJECT_LABELS: Readonly<Record<string, string>> = {
  PURCHASE_REQUEST: "Solicitud de compra",
  SALES_ORDER: "Pedido de venta",
  CREDIT_ACCOUNT: "Cuenta de crédito",
  RECEIVABLE: "Cuenta por cobrar",
  FINANCIAL_ADJUSTMENT: "Ajuste financiero",
  CLIENT_ACCOUNT: "Cuenta de cliente",
  CUSTOMER_ACCOUNT: "Cuenta de cliente",
  BUSINESS_DOCUMENT: "Documento comercial",
  DOCUMENT: "Documento comercial",
  DELIVERY: "Entrega",
  DELIVERY_INCIDENT: "Incidencia de entrega",
  OPERATIONAL_EXCEPTION: "Incidencia operativa",
  FULFILLMENT: "Preparación",
  PHYSICAL_ALLOCATION: "Asignación de stock",
  PAYMENT: "Pago",
  WALLET_REFUND: "Reembolso",
  BUYER_WALLET: "Billetera",
  MEMBERSHIP: "Membresía",
  WORKSPACE: "Espacio de trabajo",
  ORGANIZATION: "Organización",
  SUPPORT_CONSENT: "Consentimiento",
};

function normalizeAuditKey(raw: string | null | undefined): string {
  if (!raw?.trim()) return "";
  return raw
    .trim()
    .replace(/\.v\d+$/i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[\s.-]+/g, "_")
    .toUpperCase();
}

function humanizeAuditFallback(raw: string | null | undefined, fallback: string): string {
  const normalized = normalizeAuditKey(raw);
  if (!normalized) return fallback;
  const words = normalized
    .toLowerCase()
    .split("_")
    .filter((part) => part.length > 0 && !/^[0-9a-f]{8,}$/i.test(part));
  if (!words.length) return fallback;
  return words[0][0].toUpperCase() + words[0].slice(1) + (words.length > 1 ? ` ${words.slice(1).join(" ")}` : "");
}

function inferAuditPresentation(
  normalizedEvent: string,
): { readonly label: string; readonly icon: string; readonly tone: CommercialTone } {
  const mapped = AUDIT_EVENT_LABELS[normalizedEvent];
  if (mapped) return mapped;

  const isDanger =
    normalizedEvent.includes("REJECT") ||
    normalizedEvent.includes("CANCEL") ||
    normalizedEvent.includes("FAIL") ||
    normalizedEvent.includes("INCIDENT") ||
    normalizedEvent.includes("EXCURSION");
  const isWarning =
    normalizedEvent.includes("CREDIT") ||
    normalizedEvent.includes("CHANGE") ||
    normalizedEvent.includes("ALERT") ||
    normalizedEvent.includes("ADJUSTMENT");
  const isSuccess =
    normalizedEvent.includes("CONFIRM") ||
    normalizedEvent.includes("COMPLETE") ||
    normalizedEvent.includes("DELIVER") ||
    normalizedEvent.includes("CONVERT") ||
    normalizedEvent.includes("RECONCIL");

  return {
    label: humanizeAuditFallback(normalizedEvent, "Actividad registrada"),
    icon: isDanger
      ? "pi-exclamation-circle"
      : isWarning
        ? "pi-sliders-h"
        : isSuccess
          ? "pi-check-circle"
          : "pi-history",
    tone: isDanger ? "danger" : isWarning ? "warning" : isSuccess ? "success" : "info",
  };
}

export function toAuditRow(event: AuditEventView): CommercialAuditRow {
  const normalizedEvent = normalizeAuditKey(event.eventType);
  const normalizedArea = normalizeAuditKey(event.actorWorkArea);
  const normalizedSubject = normalizeAuditKey(event.subjectType);
  const presentation = inferAuditPresentation(normalizedEvent);

  return {
    id: event.id,
    label: presentation.label,
    areaLabel:
      AUDIT_WORK_AREA_LABELS[normalizedArea] ??
      humanizeAuditFallback(event.actorWorkArea, "Espacio activo"),
    subjectLabel:
      AUDIT_SUBJECT_LABELS[normalizedSubject] ??
      humanizeAuditFallback(event.subjectType, "Registro comercial"),
    icon: presentation.icon,
    tone: presentation.tone,
    timeLabel: formatShortDateTime(event.occurredAt),
  };
}

export function formatCodeLabel(raw: string | null | undefined): string {
  if (!raw?.trim()) return "Sin estado";
  return raw
    .trim()
    .toLowerCase()
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

export function formatShortDate(value: string | null | undefined): string {
  if (!value?.trim()) return "Por definir";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleDateString("es-PE", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function formatShortDateTime(value: string | null | undefined): string {
  if (!value?.trim()) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString("es-PE", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatMoney(
  amount: number | string | null | undefined,
  currency: string | null | undefined,
): string {
  const numeric = typeof amount === "number" ? amount : Number(amount);
  const code = currency?.trim() || "PEN";
  if (!Number.isFinite(numeric)) return code;
  try {
    return new Intl.NumberFormat("es-PE", {
      style: "currency",
      currency: code,
      maximumFractionDigits: 2,
    }).format(numeric);
  } catch {
    return `${code} ${numeric.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
}
