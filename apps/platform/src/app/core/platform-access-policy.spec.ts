import type { SessionResponse } from "@nexa/api";
import {
  canAccessPlatformFeature,
  PLATFORM_ACCESS_RULES,
} from "./platform-access-policy";
import { authorizedWorkspaceAreas } from "./platform-workspace-navigation";

function platformSession(
  overrides: Partial<SessionResponse> = {},
): SessionResponse {
  return {
    ...overrides,
    surface: overrides.surface ?? "PLATFORM",
    user: { userId: "user-1", ...overrides.user },
    tenant: { tenantId: "tenant-1", ...overrides.tenant },
    workspace: { workspaceId: "workspace-1", ...overrides.workspace },
    membership: { membershipId: "membership-1", ...overrides.membership },
  };
}

describe("Platform access policy", () => {
  it("shows invitation security only for technical administrators with the exact grant", () => {
    const exactGrant = ["tenant.security.manage"];
    for (const [role, permissions, expected] of [
      ["TENANT_ADMIN", exactGrant, true],
      ["COMPANY_OWNER", exactGrant, false],
      ["TENANT_ADMIN", ["tenant.workspace.manage"], false],
    ] as const) {
      const session = platformSession({ membership: { roles: [role], permissions: [...permissions] } });
      expect(canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.invitationSecurity)).toBe(expected);
      const area = authorizedWorkspaceAreas(session).find(item => item.route === "/organization/security");
      expect(Boolean(area)).toBe(expected);
    }
  });

  it("keeps a technical administrator out of commercial pages and reserves supervision for the owner", () => {
    const admin = platformSession({ membership: {
      roles: ["TENANT_ADMIN"], permissions: ["tenant.workspace.manage", "tenant.member.read", "tenant.role.read"],
    } });
    expect(canAccessPlatformFeature(admin, PLATFORM_ACCESS_RULES.tenantTools)).toBe(true);
    expect(canAccessPlatformFeature(admin, PLATFORM_ACCESS_RULES.workforceAccess)).toBe(true);
    for (const rule of [PLATFORM_ACCESS_RULES.organizationProfile, PLATFORM_ACCESS_RULES.regionalSettings,
      PLATFORM_ACCESS_RULES.clients, PLATFORM_ACCESS_RULES.catalog, PLATFORM_ACCESS_RULES.salesSupervision]) {
      expect(canAccessPlatformFeature(admin, rule)).toBe(false);
    }
    const owner = platformSession({ membership: { roles: ["COMPANY_OWNER"], permissions: ["tenant.member.read"] } });
    expect(canAccessPlatformFeature(owner, PLATFORM_ACCESS_RULES.salesSupervision)).toBe(true);
    const bom = platformSession({ membership: { roles: ["BUSINESS_OPERATIONS_MANAGER"], permissions: [] } });
    expect(canAccessPlatformFeature(bom, PLATFORM_ACCESS_RULES.clients)).toBe(true);
    expect(canAccessPlatformFeature(bom, PLATFORM_ACCESS_RULES.salesSupervision)).toBe(false);
  });

  it("fails closed when active surface or scope is missing", () => {
    expect(
      canAccessPlatformFeature(
        platformSession({
          surface: "PORTAL",
          membership: { permissions: ["tenant.member.read"] },
        }),
        PLATFORM_ACCESS_RULES.workforceAccess,
      ),
    ).toBe(false);
    expect(
      canAccessPlatformFeature(
        {
          surface: "PLATFORM",
          membership: { permissions: ["tenant.member.read"] },
        },
        PLATFORM_ACCESS_RULES.workforceAccess,
      ),
    ).toBe(false);
  });

  it("uses exact API capabilities and accepted active roles", () => {
    expect(
      canAccessPlatformFeature(
        platformSession({
          membership: {
            roles: ["COMPANY_OWNER"],
            permissions: ["client.credit.configuration.manage"],
          },
        }),
        PLATFORM_ACCESS_RULES.creditConfiguration,
      ),
    ).toBe(true);
    expect(
      canAccessPlatformFeature(
        platformSession({
          membership: {
            roles: ["TENANT_ADMIN"],
            permissions: ["client.credit.configuration.manage"],
          },
        }),
        PLATFORM_ACCESS_RULES.creditConfiguration,
      ),
    ).toBe(false);
    expect(
      canAccessPlatformFeature(
        platformSession({
          membership: { roles: ["LOGISTICS"], permissions: ["document:read"] },
        }),
        PLATFORM_ACCESS_RULES.documents,
      ),
    ).toBe(false);
  });

  it("offers credit configuration only to Sales memberships with the dedicated permission", () => {
    for (const permissions of [[], ["client.credit.configuration.manage"]]) {
      expect(canAccessPlatformFeature(
        platformSession({ membership: { roles: ["SALES"], permissions } }),
        PLATFORM_ACCESS_RULES.creditConfiguration,
      )).toBe(permissions.length > 0);
    }
  });

  it("requires both document upload and read access for evidence status confirmation", () => {
    expect(canAccessPlatformFeature(
      platformSession({ membership: { permissions: ["document.upload"] } }),
      PLATFORM_ACCESS_RULES.inventoryEvidenceUpload,
    )).toBe(false);
    expect(canAccessPlatformFeature(
      platformSession({ membership: { permissions: ["document.upload", "document.read"] } }),
      PLATFORM_ACCESS_RULES.inventoryEvidenceUpload,
    )).toBe(true);
  });

  it("keeps driver-only execution off web while Dispatch can coordinate", () => {
    for (const [role, expected] of [["DRIVER", false], ["DISPATCH", true]] as const) {
      expect(canAccessPlatformFeature(
        platformSession({ membership: { roles: [role], permissions: ["dispatch.read"] } }),
        PLATFORM_ACCESS_RULES.fulfillment,
      )).toBe(expected);
    }
  });

  it("opens operations overview independently for Warehouse and Dispatch while keeping fulfillment-only, Sales, and Driver out", () => {
    expect(canAccessPlatformFeature(
      platformSession({ membership: { roles: ["WAREHOUSE"], permissions: ["inventory.read", "warehouse.read", "fulfillment.read"] } }),
      PLATFORM_ACCESS_RULES.operationsOverview,
    )).toBe(true);
    expect(canAccessPlatformFeature(
      platformSession({ membership: { roles: ["DISPATCH"], permissions: ["dispatch.read", "logistics.read"] } }),
      PLATFORM_ACCESS_RULES.operationsOverview,
    )).toBe(true);
    expect(canAccessPlatformFeature(
      platformSession({ membership: { roles: ["WAREHOUSE"], permissions: ["fulfillment.read"] } }),
      PLATFORM_ACCESS_RULES.operationsOverview,
    )).toBe(false);
    expect(canAccessPlatformFeature(
      platformSession({ membership: { roles: ["SALES"], permissions: ["sales.order.read", "sales.purchase_request.read"] } }),
      PLATFORM_ACCESS_RULES.operationsOverview,
    )).toBe(false);
    expect(canAccessPlatformFeature(
      platformSession({ membership: { roles: ["TENANT_ADMIN"], permissions: ["tenant.workspace.manage"] } }),
      PLATFORM_ACCESS_RULES.operationsOverview,
    )).toBe(false);
    expect(canAccessPlatformFeature(
      platformSession({ membership: { roles: ["DRIVER"], permissions: ["dispatch.read"] } }),
      PLATFORM_ACCESS_RULES.operationsOverview,
    )).toBe(false);
  });

  it("keeps inventory read, receiving and catalog read permissions independent", () => {
    const scope = platformSession({ membership: { permissions: ["warehouse:read"] } });
    expect(canAccessPlatformFeature(scope, PLATFORM_ACCESS_RULES.inventory)).toBe(true);
    expect(canAccessPlatformFeature(scope, PLATFORM_ACCESS_RULES.inventoryReceive)).toBe(false);
    expect(canAccessPlatformFeature(scope, PLATFORM_ACCESS_RULES.inventoryCatalog)).toBe(false);

    const receiver = platformSession({ membership: { permissions: ["warehouse:read", "inventory.receive", "catalog:read"] } });
    expect(canAccessPlatformFeature(receiver, PLATFORM_ACCESS_RULES.inventory)).toBe(true);
    expect(canAccessPlatformFeature(receiver, PLATFORM_ACCESS_RULES.inventoryReceive)).toBe(true);
    expect(canAccessPlatformFeature(receiver, PLATFORM_ACCESS_RULES.inventoryCatalog)).toBe(true);

    expect(canAccessPlatformFeature(
      platformSession({ membership: { permissions: ["catalog:read", "warehouse:write"] } }),
      PLATFORM_ACCESS_RULES.inventory,
    )).toBe(false);
  });

  it("does not substitute stock adjustments or waste for receiving permission", () => {
    const permissions = ["inventory.read", "inventory.adjust", "inventory.waste", "warehouse:write", "warehouse.write"];
    const scope = platformSession({ membership: { permissions } });
    expect(canAccessPlatformFeature(scope, PLATFORM_ACCESS_RULES.inventory)).toBe(true);
    expect(canAccessPlatformFeature(scope, PLATFORM_ACCESS_RULES.inventoryReceive)).toBe(false);
  });

  it.each(["product", "taxonomy", "price", "promotion"])(
    "keeps catalog management available with only the %s tool enabled",
    (tool) => {
      const read = ["catalog.read", "catalog.promotion.read", "catalog:manage"];
      const visible = (permissions: string[]) => authorizedWorkspaceAreas(platformSession({ membership: { permissions } }))
        .some(area => area.route === "/catalog/manage");
      expect(visible([...read, `catalog.${tool}.manage`])).toBe(true);
      expect(visible(read)).toBe(false);
      expect(visible([`catalog.${tool}.manage`])).toBe(false);
    },
  );

  it("opens catalog management from a server-issued product grant and ignores the role label", () => {
    expect(
      canAccessPlatformFeature(
        platformSession({
          membership: {
            roles: ["BUSINESS_OPERATIONS_MANAGER"],
            permissions: ["catalog.read", "catalog.product.manage"],
          },
        }),
        PLATFORM_ACCESS_RULES.catalogManagement,
      ),
    ).toBe(true);
    expect(
      canAccessPlatformFeature(
        platformSession({
          membership: {
            roles: ["BUSINESS_OPERATIONS_MANAGER"],
            permissions: ["catalog.read", "sales.order.read"],
          },
        }),
        PLATFORM_ACCESS_RULES.catalogManagement,
      ),
    ).toBe(false);
  });

  it("requires all capabilities for order-summary generation", () => {
    expect(
      canAccessPlatformFeature(
        platformSession({
          membership: { permissions: ["document.generate"] },
        }),
        PLATFORM_ACCESS_RULES.orderSummaryGeneration,
      ),
    ).toBe(false);
    expect(
      canAccessPlatformFeature(
        platformSession({
          membership: {
            permissions: ["document.generate", "sales.order.read"],
          },
        }),
        PLATFORM_ACCESS_RULES.orderSummaryGeneration,
      ),
    ).toBe(true);
  });

  it("opens supervised orders without granting order-summary generation", () => {
    const permissions = ["sales.order.supervised.read", "document.generate"];
    const session = platformSession({ membership: {
      roles: ["BUSINESS_OPERATIONS_MANAGER"],
      permissions,
    } });
    expect(canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.salesOrders)).toBe(true);
    expect(canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.orderSummaryGeneration)).toBe(false);
  });

  it("opens supervised requests and proposal history without granting Sales decisions", () => {
    const session = platformSession({
      membership: {
        roles: ["BUSINESS_OPERATIONS_MANAGER"],
        permissions: ["sales.purchase_request.supervised.read"],
      },
    });
    expect(canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.purchaseRequests)).toBe(true);
    expect(canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.purchaseRequestMaterialChangeHistory)).toBe(true);
    expect(canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.purchaseRequestMaterialChanges)).toBe(false);
  });

  it("keeps Company Owner-only consent separate from general tenant-read permission", () => {
    expect(
      canAccessPlatformFeature(
        platformSession({
          membership: { roles: ["TENANT_ADMIN"], permissions: ["tenant:read"] },
        }),
        PLATFORM_ACCESS_RULES.supportConsent,
      ),
    ).toBe(false);
    expect(
      canAccessPlatformFeature(
        platformSession({ membership: { roles: ["COMPANY_OWNER"] } }),
        PLATFORM_ACCESS_RULES.supportConsent,
      ),
    ).toBe(true);
  });
});
