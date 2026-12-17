import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NexaTenantAccessGovernanceApi } from "@nexa/api";
import type { RoleDefinitionResponse, RoleToolSettings } from "@nexa/api";
import { NexaButton, NexaStatusChip, NexaSurface } from "nexa-ui";
import { catchError, forkJoin, map, of } from "rxjs";
import { canAccessPlatformFeature, PLATFORM_ACCESS_RULES } from "../../../../core/platform-access-policy";
import { authorizedWorkspaceAreas } from "../../../../core/platform-workspace-navigation";
import { PlatformSessionStore, type PlatformSessionLease } from "../../application/public-api";

import { PERMISSION_LABELS } from "./tenant-permission-labels";
import { checkedRoleTools, roleLabels } from "./tenant-role-tools";

const areaLabels: Readonly<Record<string, string>> = {
  "/sales/purchase-requests": "Solicitudes de compra",
  "/sales/orders": "Pedidos de venta",
  "/clients": "Cartera de clientes",
  "/catalog": "Catálogo",
  "/catalog/manage": "Productos y promociones",
  "/operations/overview": "Resumen de operaciones",
  "/operations/exceptions": "Incidencias operativas",
  "/fulfillment-delivery": "Preparación y despacho",
  "/inventory": "Inventario",
  "/documents": "Documentos",
  "/organization/access": "Acceso del equipo",
  "/organization/roles": "Roles y permisos",
  "/organization/security": "Seguridad de acceso",
  "/organization/regional": "Región e idioma",
};

@Component({
  selector: "platform-tenant-setup",
  imports: [NexaButton, NexaStatusChip, NexaSurface],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./platform-tenant-setup.component.html",
  styleUrl: "./platform-tenant-setup.component.scss",
})
export class PlatformTenantSetupComponent {
  private readonly governance = inject(NexaTenantAccessGovernanceApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly snapshot = signal<{
    team: number | null;
    catalogPublished: boolean | null;
    roleTools: RoleToolSettings | null;
    roles: readonly RoleDefinitionResponse[] | null;
  } | null>(null);
  protected readonly loading = signal(false);
  protected readonly selection = signal("");
  protected readonly session = computed(() => {
    const state = this.sessions.state();
    return state.status === "authenticated" ? state.session : null;
  });
  protected readonly canReadRoles = computed(() =>
    canAccessPlatformFeature(this.session(), PLATFORM_ACCESS_RULES.rolesAndPermissions),
  );
  protected readonly steps = computed(() => {
    const session = this.session();
    const view = this.snapshot();
    return [
      {
        title: "Equipo y acceso", icon: "pi-users", route: "/organization/access",
        detail: "Invita a tus colaboradores y asigna los accesos que necesitan.",
        status: view?.team == null ? "Revisar accesos" : view.team === 1 ? "1 persona activa" : `${view.team} personas activas`,
        ready: (view?.team ?? 0) > 1,
        allowed: canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.workforceAccess),
      },
      {
        title: "Seguridad de acceso", icon: "pi-lock", route: "/organization/security",
        detail: "Define la vigencia de las invitaciones y los requisitos para aceptarlas.",
        status: null,
        ready: false,
        allowed: canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.invitationSecurity),
      },
      {
        title: "Herramientas de Buyer", icon: "pi-sliders-h", route: "/organization/tools",
        detail: "Configura el catálogo de Buyer y las herramientas internas por rol.",
        status: view?.catalogPublished == null ? "Consultar configuración" : view.catalogPublished ? "Catálogo publicado" : "Catálogo retirado",
        ready: view?.catalogPublished != null,
        allowed: canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.tenantTools),
      },
    ].filter(step => step.allowed);
  });
  protected readonly roles = computed(() =>
    (this.snapshot()?.roles ?? []).map(role => ({
      ...role, label: roleLabels[role.code.toUpperCase()] ?? role.name,
    })),
  );
  protected readonly roleListUnavailable = computed(() =>
    !this.loading() && this.snapshot() !== null && (this.snapshot()?.roles === null || this.snapshot()?.roleTools === null),
  );
  protected readonly selectedRole = computed(() => this.roles().find(item => item.id === this.selection()));
  protected readonly disabledTools = computed(() => {
    const role = this.selectedRole();
    if (!role || role.type === "CUSTOM") return [];
    return (this.snapshot()?.roleTools?.tools ?? [])
      .filter(tool => tool.role === role.code.toUpperCase() && !tool.enabled)
      .map(tool => ({ permission: tool.permission, label: PERMISSION_LABELS[tool.permission] }));
  });
  protected readonly preview = computed(() => {
    const session = this.session();
    const role = this.selectedRole();
    if (!session || !role || !this.snapshot()?.roleTools) return [];
    const disabled = new Set(this.disabledTools().map(tool => tool.permission));
    if (disabled.has("catalog.read")) disabled.add("catalog.promotion.read");
    const permissions = role.permissions.filter(permission => !disabled.has(permission));
    // Preview the menu projection using the real role definition. Session and guards keep their own authority.
    const simulated = { ...session, membership: { ...session.membership, roles: [role.code.toUpperCase()], permissions } };
    return authorizedWorkspaceAreas(simulated).map(area => ({ ...area, label: areaLabels[area.route] ?? area.label }));
  });

  constructor() {
    effect(onCleanup => {
      const lease = this.sessions.captureSessionLease();
      untracked(() => {
        this.selection.set("");
        this.snapshot.set(null);
        this.loading.set(lease !== null);
      });
      if (!lease) return;
      const session = untracked(this.session);
      const request = forkJoin({
        team: canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.workforceAccess)
          ? this.governance.listMemberships().pipe(
              map(members => members.filter(member => member.membershipType === "INTERNAL" && member.status === "ACTIVE").length),
              catchError(() => of(null)),
            ) : of(null),
        catalogPublished: this.governance.getBuyerCatalogSetting().pipe(map(setting => setting.enabled), catchError(() => of(null))),
        roleTools: canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.tenantTools)
          ? this.governance.getRoleToolSettings().pipe(map(checkedRoleTools), catchError(() => of(null))) : of(null),
        roles: canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.rolesAndPermissions)
          ? this.governance.listRoles().pipe(map(roles => roles.filter(role => this.previewable(role, lease))), catchError(() => of(null)))
          : of(null),
      }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(view => {
        if (!this.sessions.isSessionLeaseCurrent(lease)) return;
        this.snapshot.set(view);
        this.selection.set(view.roles?.[0]?.id ?? "");
        this.loading.set(false);
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  protected selectRole(event: Event): void {
    if (event.target instanceof HTMLSelectElement) this.selection.set(event.target.value);
  }

  private previewable(role: RoleDefinitionResponse, lease: PlatformSessionLease): boolean {
    if (role.status !== "ACTIVE" || ["BUYER", "DRIVER", "LOGISTICS", "SYSTEM_WORKFLOW"].includes(role.code.toUpperCase())) {
      return false;
    }
    return role.type === "CUSTOM"
      ? role.tenantId === lease.scope.tenantId && role.workspaceId === lease.scope.workspaceId
      : role.tenantId === null && role.workspaceId === null;
  }
}
