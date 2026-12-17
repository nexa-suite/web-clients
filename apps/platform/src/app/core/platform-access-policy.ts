import type { SessionResponse } from "@nexa/api";

export interface PlatformAccessRule {
  /** Each group is an OR; all groups must be satisfied. */
  readonly capabilities: readonly (readonly string[])[];
  /** Optional server-returned membership roles required by accepted policy. */
  readonly roles?: readonly string[];
  readonly roleAlternative?: readonly string[];
}

export const PLATFORM_ACCESS_RULES = {
  clients: { capabilities: [["client.read"]], roleAlternative: ["BUSINESS_OPERATIONS_MANAGER"] },
  catalog: { capabilities: [["catalog.read"]] },
  inventory: {
    capabilities: [["inventory.read", "warehouse.read", "warehouse:read"]],
  },
  inventoryReceive: {
    capabilities: [["inventory.receive"]],
  },
  inventoryCatalog: {
    capabilities: [["catalog.read", "catalog:read"]],
  },
  catalogManagement: {
    capabilities: [
      ["catalog.read"],
      [
        "catalog.taxonomy.manage",
        "catalog.product.manage",
        "catalog.price.manage",
        "catalog.promotion.manage",
      ],
    ],
  },
  workforceAccess: { capabilities: [["tenant.member.read"]] },
  salesSupervision: { capabilities: [["tenant.member.read"]], roles: ["COMPANY_OWNER"] },
  tenantTools: { capabilities: [["tenant.workspace.manage"]], roles: ["TENANT_ADMIN"] },
  invitationSecurity: {
    capabilities: [["tenant.security.manage"]],
    roles: ["TENANT_ADMIN"],
  },
  organizationProfile: {
    capabilities: [["tenant.organization.read"], ["tenant.organization.manage"]],
  },
  regionalSettings: {
    capabilities: [
      ["tenant.organization.manage"],
      ["tenant.organization.read"],
    ],
  },
  rolesAndPermissions: { capabilities: [["tenant.role.read"]] },
  supportConsent: { capabilities: [], roles: ["COMPANY_OWNER"] },
  warehouseAccess: {
    capabilities: [["tenant.role.assign"]],
    roles: ["COMPANY_OWNER", "TENANT_ADMIN"],
  },
  operationsOverview: {
    capabilities: [[
      "logistics.read",
      "dispatch.read",
      "logistics.analytics.read",
      "logistics:read",
      "inventory.read",
    ]],
  },
  operationalExceptions: {
    capabilities: [["delivery.exception.read"]],
  },
  operationalExceptionsCoordinate: {
    capabilities: [["delivery.exception.read"], ["delivery.exception.coordinate"]],
  },
  salesOrders: { capabilities: [["sales.order.read", "sales.order.supervised.read"]] },
  purchaseRequests: {
    capabilities: [["sales.purchase_request.read", "sales.purchase_request.supervised.read"]],
  },
  purchaseRequestMaterialChangeHistory: {
    capabilities: [
      ["sales.purchase_request.read", "sales.purchase_request.supervised.read"],
      ["sales.purchase_request.review", "sales.purchase_request.supervised.read"],
    ],
  },
  purchaseRequestMaterialChanges: {
    capabilities: [["sales.purchase_request.review"], ["sales.purchase_request.read"]],
  },
  fulfillment: {
    capabilities: [["fulfillment.read", "fulfillment:read", "logistics.read", "dispatch.read", "logistics.analytics.read", "logistics:read"]],
  },
  documents: { capabilities: [["document.read"]] },
  inventoryEvidenceUpload: {
    capabilities: [["document.upload"], ["document.read"]],
  },
  orderSummaryExport: { capabilities: [["order_export.read"], ["sales.order.read"]] },
  orderSummaryGeneration: {
    capabilities: [["document.generate"], ["sales.order.read"]],
  },
  creditConfiguration: {
    capabilities: [["client.credit.configuration.manage"]],
    roles: ["BUSINESS_OPERATIONS_MANAGER", "COMPANY_OWNER", "SALES"],
  },
  walletRefunds: {
    capabilities: [["payment.reconcile"]],
    roles: ["BUSINESS_OPERATIONS_MANAGER", "COMPANY_OWNER"],
  },
  bankTransferReview: { capabilities: [["payment.reconcile"]] },
} as const satisfies Readonly<Record<string, PlatformAccessRule>>;

export function canAccessPlatformFeature(
  session: SessionResponse | null | undefined,
  rule: PlatformAccessRule,
): boolean {
  if (!hasPlatformScope(session) || !isValidRule(rule)) return false;

  const membership = session.membership;
  if (membership?.roles?.length === 1 && membership.roles[0] === "DRIVER") return false;
  if (rule.roleAlternative?.some(role => membership?.roles?.includes(role))) return true;
  const permissions = membership?.permissions ?? [];
  if (
    !rule.capabilities.every((group) =>
      group.some((capability) => permissions.includes(capability)),
    )
  ) {
    return false;
  }

  return (
    !rule.roles ||
    rule.roles.some((role) => membership?.roles?.includes(role) === true)
  );
}

function hasPlatformScope(
  session: SessionResponse | null | undefined,
): session is SessionResponse {
  return (
    session?.surface === "PLATFORM" &&
    hasValue(session.user?.userId) &&
    hasValue(session.tenant?.tenantId) &&
    hasValue(session.workspace?.workspaceId) &&
    hasValue(session.membership?.membershipId)
  );
}

function isValidRule(rule: PlatformAccessRule): boolean {
  if (!Array.isArray(rule.capabilities)) return false;
  const hasCapabilityRule = rule.capabilities.length > 0;
  const hasRoleRule = Array.isArray(rule.roles) && rule.roles.length > 0;
  if (!hasCapabilityRule && !hasRoleRule) return false;
  return (
    rule.capabilities.every(
      (group) =>
        Array.isArray(group) &&
        group.length > 0 &&
        group.every((capability) => hasValue(capability)),
    ) &&
    (!rule.roles ||
      (Array.isArray(rule.roles) &&
        rule.roles.length > 0 &&
        rule.roles.every((role) => hasValue(role))))
  );
}

function hasValue(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
