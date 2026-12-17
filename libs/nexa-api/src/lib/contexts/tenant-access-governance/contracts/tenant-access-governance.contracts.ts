export const NEXA_TENANT_ACCESS_API_PATHS = {
  organization: "/organization/current",
  workspaces: "/workspaces",
  memberships: "/workspace-memberships",
  invitations: "/organization-invitations",
  roles: "/roles",
  permissionCatalog: "/permissions/catalog",
  roleTools: "/settings/tools/roles",
  buyerCatalogSetting: "/settings/tools/buyer-catalog",
  regionalSettings: "/settings/regional",
  securitySettings: "/settings/security",
  salesSupervision: "/workspace-sales-supervision",
} as const;

export interface RoleTool {
  readonly role: string;
  readonly permission: string;
  readonly enabled: boolean;
}

export interface RoleToolSettings {
  readonly version: number;
  readonly tools: readonly RoleTool[];
}

export interface BuyerCatalogSetting {
  readonly enabled: boolean;
  readonly version: number;
}

export interface RegionalSettingsInput {
  readonly timezone: string;
  readonly language: "es" | "en";
  readonly currency: string;
  readonly countryRegion: string;
  readonly dateTimePolicy: "LOCALE" | "ISO_8601" | "US";
  readonly locale: string;
}

export interface RegionalSettings extends RegionalSettingsInput {
  readonly version: number;
}

export interface TenantSecuritySettingsInput {
  readonly passwordMinLength: number;
  readonly sessionDurationMinutes: number;
  readonly invitationExpirationHours: number;
  readonly requiredEmailDomain: string | null;
}

export interface TenantSecuritySettings extends TenantSecuritySettingsInput {
  readonly version: number;
}

export interface SalesSupervision {
  readonly salesMembershipId: string;
  readonly salesDisplayName: string;
  readonly bomMembershipId: string;
  readonly active: boolean;
}

export type InternalMembershipRole =
  | "TENANT_ADMIN"
  | "COMPANY_OWNER"
  | "SALES"
  | "WAREHOUSE"
  | "LOGISTICS"
  | "DISPATCH"
  | "DRIVER"
  | "BUSINESS_OPERATIONS_MANAGER";

export type WorkspaceMembershipType = "INTERNAL" | "BUYER" | "SYSTEM_WORKFLOW";

export interface OrganizationSummaryResponse {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly status: string;
  readonly currentWorkspaceId: string;
  readonly currentWorkspaceName: string;
  readonly version: number;
}

export interface WorkspaceSummaryResponse {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly slug: string;
  readonly status: string;
  readonly version: number;
}

export interface WorkspaceMembershipResponse {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly membershipType: WorkspaceMembershipType;
  readonly email: string;
  readonly displayName: string;
  readonly status: string;
  readonly version: number;
  readonly roles: readonly string[];
  readonly roleDefinitionIds: readonly string[];
  readonly permissionCodes: readonly string[];
}

export interface InvitationResponse {
  readonly id: string;
  readonly workspaceId: string;
  readonly email: string;
  readonly displayName: string;
  readonly roles: readonly string[];
  readonly status: string;
  readonly expiresAt: string;
  readonly version: number;
  readonly createdAt: string;
}

export interface InvitationPageResponse {
  readonly items: readonly InvitationResponse[];
  readonly page: number;
  readonly pageSize: number;
  readonly hasNext: boolean;
}

export interface CreateInvitationRequest {
  readonly email: string;
  readonly displayName: string;
  readonly roles: readonly InternalMembershipRole[];
}

export interface RoleDefinitionResponse {
  readonly id: string;
  readonly tenantId: string | null;
  readonly workspaceId: string | null;
  readonly type: "SYSTEM_RESERVED" | "SYSTEM_TEMPLATE" | "CUSTOM";
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly permissions: readonly string[];
  readonly status: "ACTIVE" | "INACTIVE";
  readonly createdBy: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly version: number;
}

export interface PermissionCatalogEntryResponse {
  readonly code: string;
  readonly group: string;
  readonly legacyCodes: readonly string[];
}

export interface CreateRoleDefinitionRequest {
  readonly workspaceId: string;
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly permissions: readonly string[];
}

export interface UpdateRoleDefinitionRequest {
  readonly name: string;
  readonly description: string;
  readonly permissions: readonly string[];
}
