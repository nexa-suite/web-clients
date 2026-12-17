import { Routes } from "@angular/router";
import { PLATFORM_ACCESS_RULES } from "../../../../core/platform-access-policy";
import { requirePlatformCapability } from "../../../../core/platform-capability.guard";

/** Protected routes mounted inside the authenticated Platform shell. */
export const PLATFORM_TENANT_GOVERNANCE_ROUTES: Routes = [
  {
    path: "organization/sales-team",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.salesSupervision },
    loadComponent: () =>
      import("./platform-sales-supervision.component").then(module => module.PlatformSalesSupervisionComponent),
    title: "Equipo comercial | Nexa Platform",
  },
  {
    path: "organization/setup",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.tenantTools },
    loadComponent: () =>
      import("./platform-tenant-setup.component").then(module => module.PlatformTenantSetupComponent),
    title: "Preparar espacio | Nexa Platform",
  },
  {
    path: "organization/tools",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.tenantTools },
    loadComponent: () =>
      import("./platform-tenant-tools.component").then(module => module.PlatformTenantToolsComponent),
    title: "Herramientas de la empresa | Nexa Platform",
  },
  {
    path: "organization/security",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.invitationSecurity },
    loadComponent: () =>
      import("./platform-invitation-security.component").then(
        (module) => module.PlatformInvitationSecurityComponent,
      ),
    title: "Seguridad de acceso | Nexa Platform",
  },
  {
    path: "organization/regional",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.regionalSettings },
    loadComponent: () =>
      import("./platform-regional-settings.component").then(module => module.PlatformRegionalSettingsComponent),
    title: "Configuración regional | Nexa Platform",
  },
  {
    path: "organization/profile",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.organizationProfile },
    loadComponent: () =>
      import("./platform-organization-profile.component").then(module => module.PlatformOrganizationProfileComponent),
    title: "Perfil de la empresa | Nexa Platform",
  },
  {
    path: "organization/access",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.workforceAccess },
    loadComponent: () =>
      import("./platform-tenant-memberships-page.component").then(
        (module) => module.PlatformTenantMembershipsPageComponent,
      ),
    title: "Workforce access | Nexa Platform",
  },
  {
    path: "organization/roles",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.rolesAndPermissions },
    loadComponent: () =>
      import("./platform-tenant-roles-page.component").then(
        (module) => module.PlatformTenantRolesPageComponent,
      ),
    title: "Roles y permisos | Nexa Platform",
  },
  {
    path: "organization/support-consents",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.supportConsent },
    loadComponent: () =>
      import("./platform-company-owner-support-consents.component").then(
        (module) => module.PlatformCompanyOwnerSupportConsentsComponent,
      ),
    title: "Temporary support consent | Nexa Platform",
  },
  {
    path: "organization/warehouse-access",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.warehouseAccess },
    loadComponent: () =>
      import("./platform-warehouse-access-grants.component").then(
        (module) => module.PlatformWarehouseAccessGrantsComponent,
      ),
    title: "Warehouse access grants | Nexa Platform",
  },
];
