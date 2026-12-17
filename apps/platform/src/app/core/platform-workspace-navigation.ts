import type { SessionResponse } from "@nexa/api";
import { canAccessPlatformFeature, PLATFORM_ACCESS_RULES, type PlatformAccessRule } from "./platform-access-policy";

export interface PlatformWorkspaceAreaLink {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly description: string;
  readonly route: string;
  readonly icon: string;
}

interface WorkspaceAreaShortcut extends PlatformWorkspaceAreaLink {
  readonly rule: PlatformAccessRule;
}

const WORKSPACE_AREAS: readonly WorkspaceAreaShortcut[] = [
  {
    id: "purchase-requests",
    label: "Purchase requests",
    category: "Commercial",
    description:
      "Review submitted Buyer requests, propose material changes, or convert to orders.",
    route: "/sales/purchase-requests",
    icon: "pi-inbox",
    rule: PLATFORM_ACCESS_RULES.purchaseRequests,
  },
  {
    id: "sales-orders",
    label: "Sales orders",
    category: "Commercial",
    description: "Inspect confirmed Sales Orders and order line details.",
    route: "/sales/orders",
    icon: "pi-file-edit",
    rule: PLATFORM_ACCESS_RULES.salesOrders,
  },
  {
    id: "clients",
    label: "Client accounts",
    category: "Commercial",
    description:
      "Manage customer accounts, Buyer relationships, and delivery addresses.",
    route: "/clients",
    icon: "pi-users",
    rule: PLATFORM_ACCESS_RULES.clients,
  },
  {
    id: "catalog",
    label: "Catalog",
    category: "Commercial",
    description: "Browse sellable products and commercial catalog entries.",
    route: "/catalog",
    icon: "pi-box",
    rule: PLATFORM_ACCESS_RULES.catalog,
  },
  {
    id: "catalog-management",
    label: "Catalog management",
    category: "Commercial",
    description:
      "Configure categories, brands, families, variants, SKUs, and base prices.",
    route: "/catalog/manage",
    icon: "pi-tags",
    rule: PLATFORM_ACCESS_RULES.catalogManagement,
  },
  {
    id: "operations-overview",
    label: "Operations overview",
    category: "Operations",
    description:
      "See open work across warehouse and dispatch.",
    route: "/operations/overview",
    icon: "pi-th-large",
    rule: PLATFORM_ACCESS_RULES.operationsOverview,
  },
  {
    id: "operational-exceptions",
    label: "Operational exceptions",
    category: "Operations",
    description:
      "Coordinate follow-up on delivery exceptions.",
    route: "/operations/exceptions",
    icon: "pi-exclamation-triangle",
    rule: PLATFORM_ACCESS_RULES.operationalExceptions,
  },
  {
    id: "fulfillment",
    label: "Fulfillment",
    category: "Operations",
    description:
      "Coordinate picking, packing, staging, dispatch planning, and handoffs.",
    route: "/fulfillment-delivery",
    icon: "pi-truck",
    rule: PLATFORM_ACCESS_RULES.fulfillment,
  },
  {
    id: "inventory",
    label: "Inventory",
    category: "Operations",
    description:
      "Consult warehouse stock, lots, receiving, and cold-chain evidence.",
    route: "/inventory",
    icon: "pi-database",
    rule: PLATFORM_ACCESS_RULES.inventory,
  },
  {
    id: "documents",
    label: "Documents",
    category: "Finance & documents",
    description: "Consult and download issued business documents.",
    route: "/documents",
    icon: "pi-file",
    rule: PLATFORM_ACCESS_RULES.documents,
  },
  {
    id: "order-summary",
    label: "Generate order summary",
    category: "Finance & documents",
    description: "Issue authoritative PDF/CSV summaries for confirmed orders.",
    route: "/documents/order-summary",
    icon: "pi-file-pdf",
    rule: PLATFORM_ACCESS_RULES.orderSummaryGeneration,
  },
  {
    id: "credit-configuration",
    label: "Credit configuration",
    category: "Finance & documents",
    description:
      "Configure customer credit limits and active commercial credit state.",
    route: "/credit-configuration",
    icon: "pi-sliders-h",
    rule: PLATFORM_ACCESS_RULES.creditConfiguration,
  },
  {
    id: "bank-transfers",
    label: "Bank transfers",
    category: "Finance & documents",
    description: "Match reported transfers to outstanding balances.",
    route: "/bank-transfers",
    icon: "pi-building-columns",
    rule: PLATFORM_ACCESS_RULES.bankTransferReview,
  },
  {
    id: "wallet-refunds",
    label: "Wallet refunds",
    category: "Finance & documents",
    description:
      "Review cancelled-order refunds and restore Buyer wallet balances.",
    route: "/wallet-refunds",
    icon: "pi-wallet",
    rule: PLATFORM_ACCESS_RULES.walletRefunds,
  },
  {
    id: "organization-profile",
    label: "Perfil de la empresa",
    category: "Organization",
    description: "Update company details and the logo your buyers and team see.",
    route: "/organization/profile",
    icon: "pi-building",
    rule: PLATFORM_ACCESS_RULES.organizationProfile,
  },
  {
    id: "tenant-tools",
    label: "Herramientas",
    category: "Organization",
    description: "Elige qué herramientas están disponibles para tu empresa.",
    route: "/organization/tools",
    icon: "pi-sliders-h",
    rule: PLATFORM_ACCESS_RULES.tenantTools,
  },
  {
    id: "regional-settings",
    label: "Región e idioma",
    category: "Organization",
    description: "Configura la zona horaria, el idioma y el formato de fechas.",
    route: "/organization/regional",
    icon: "pi-globe",
    rule: PLATFORM_ACCESS_RULES.regionalSettings,
  },
  {
    id: "tenant-setup",
    label: "Preparar espacio",
    category: "Organization",
    description: "Organiza los accesos del equipo y habilita herramientas.",
    route: "/organization/setup",
    icon: "pi-check-square",
    rule: PLATFORM_ACCESS_RULES.tenantTools,
  },
  {
    id: "workforce-access",
    label: "Workforce access",
    category: "Organization",
    description: "Manage active workspace memberships and access assignments.",
    route: "/organization/access",
    icon: "pi-id-card",
    rule: PLATFORM_ACCESS_RULES.workforceAccess,
  },
  {
    id: "invitation-security",
    label: "Seguridad de acceso",
    category: "Organization",
    description: "Configura la vigencia y los requisitos de las invitaciones del equipo.",
    route: "/organization/security",
    icon: "pi-lock",
    rule: PLATFORM_ACCESS_RULES.invitationSecurity,
  },
  {
    id: "roles-permissions",
    label: "Roles y permisos",
    category: "Organization",
    description: "Consulta y configura los permisos del equipo.",
    route: "/organization/roles",
    icon: "pi-shield",
    rule: PLATFORM_ACCESS_RULES.rolesAndPermissions,
  },
  {
    id: "sales-supervision",
    label: "Equipo comercial",
    category: "Commercial",
    description: "Asigna cada vendedor a su responsable de operaciones.",
    route: "/organization/sales-team",
    icon: "pi-sitemap",
    rule: PLATFORM_ACCESS_RULES.salesSupervision,
  },
  {
    id: "warehouse-access",
    label: "Warehouse access",
    category: "Organization",
    description:
      "Grant or revoke explicit per-warehouse access for workforce or automation.",
    route: "/organization/warehouse-access",
    icon: "pi-building",
    rule: PLATFORM_ACCESS_RULES.warehouseAccess,
  },
  {
    id: "support-consents",
    label: "Support consent",
    category: "Organization",
    description:
      "Review, authorize, or revoke time-limited internal read-only support requests.",
    route: "/organization/support-consents",
    icon: "pi-lock",
    rule: PLATFORM_ACCESS_RULES.supportConsent,
  },
];

export function authorizedWorkspaceAreas(session: SessionResponse | null): readonly PlatformWorkspaceAreaLink[] {
  return WORKSPACE_AREAS.filter(area => canAccessPlatformFeature(session, area.rule));
}
