import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { NexaButton, NexaStatusChip, NexaSurface } from "nexa-ui";
import type { RoleDefinitionResponse } from "@nexa/api";
import { PlatformTenantAccessGovernanceStore } from "../../application/platform-tenant-access-governance.store";
import { PERMISSION_GROUP_LABELS, PERMISSION_LABELS } from "./tenant-permission-labels";

interface RoleDraft {
  readonly roleId: string | null;
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly permissions: readonly string[];
}

type RoleDraftField = "code" | "name" | "description";

interface PermissionOption {
  readonly code: string;
  readonly label: string;
}

@Component({
  selector: "platform-tenant-roles-page",
  standalone: true,
  imports: [NexaButton, NexaStatusChip, NexaSurface],
  templateUrl: "./platform-tenant-roles-page.component.html",
  styleUrls: [
    "./tenant-access-governance-pages.component.scss",
    "./platform-tenant-roles-page.component.scss",
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformTenantRolesPageComponent implements OnInit {
  protected readonly store = inject(PlatformTenantAccessGovernanceStore);
  protected readonly state = this.store.state;
  protected readonly draft = signal<RoleDraft | null>(null);
  protected readonly permissionQuery = signal("");
  protected readonly selectedPermissions = computed(() => new Set(this.draft()?.permissions));
  protected readonly roleCode = computed(() => {
    const draft = this.draft();
    return draft?.code.trim().toUpperCase() || codeFromName(draft?.name ?? "");
  });
  protected readonly canSave = computed(() => {
    const draft = this.draft();
    return !!draft && draft.name.trim().length >= 2 && this.selectedPermissions().size > 0
      && /^[A-Z][A-Z0-9_]{1,49}$/.test(this.roleCode());
  });
  protected readonly permissionGroups = computed(() => {
    const query = normalizeSearch(this.permissionQuery());
    const groups = new Map<string, PermissionOption[]>();
    for (const { code, group } of this.state().permissionCatalog) {
      const label = this.permissionLabel(code);
      const groupLabel = PERMISSION_GROUP_LABELS[group] ?? group.replaceAll("_", " ");
      if (query && !normalizeSearch(`${label} ${groupLabel} ${code}`).includes(query)) continue;
      const option = { code, label };
      const current = groups.get(groupLabel);
      if (current) current.push(option);
      else groups.set(groupLabel, [option]);
    }
    const selected = this.selectedPermissions();
    return [...groups.entries()].map(([label, options]) => ({
      label,
      options,
      selected: options.filter(({ code }) => selected.has(code)).length,
    }));
  });
  private readonly injector = inject(Injector);
  private readonly roleName = viewChild<ElementRef<HTMLInputElement>>("roleName");
  private observedScope = "";

  constructor() {
    effect(() => {
      const lease = this.state().lease;
      const scope = lease
        ? `${lease.epoch}:${lease.scope.tenantId}:${lease.scope.workspaceId}:${lease.scope.membershipId}`
        : "no-active-lease";
      if (scope === this.observedScope) return;
      this.observedScope = scope;
      this.cancelEdit();
    });
  }

  ngOnInit(): void {
    void this.store.load();
  }

  protected refresh(): void {
    void this.store.load();
  }

  protected startCreate(): void {
    if (!this.store.canManageRoleDefinitions()) return;
    this.permissionQuery.set("");
    this.draft.set({
      roleId: null,
      code: "",
      name: "",
      description: "",
      permissions: [],
    });
    this.focusRoleName();
  }

  protected startEdit(role: RoleDefinitionResponse): void {
    if (!this.store.canEditRoleDefinition(role)) return;
    this.permissionQuery.set("");
    this.draft.set({
      roleId: role.id,
      code: role.code,
      name: role.name,
      description: role.description,
      permissions: [...role.permissions],
    });
    this.focusRoleName();
  }

  protected setField(field: RoleDraftField, event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
    this.draft.update((draft) =>
      draft ? { ...draft, [field]: target.value } : draft,
    );
  }

  protected togglePermission(permission: string, event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    this.draft.update((draft) => {
      if (!draft) return draft;
      const permissions = new Set(draft.permissions);
      if (target.checked) permissions.add(permission);
      else permissions.delete(permission);
      return { ...draft, permissions: [...permissions] };
    });
  }

  protected permissionLabel(permission: string): string {
    return PERMISSION_LABELS[permission] ?? permission;
  }

  protected async save(): Promise<void> {
    const draft = this.draft();
    if (!draft || !this.canSave()) return;
    const existing = draft.roleId
      ? this.state().roles.find((role) => role.id === draft.roleId)
      : null;
    if (draft.roleId && !existing) return;
    const succeeded = existing
      ? await this.store.updateRoleDefinition(existing, {
          name: draft.name,
          description: draft.description,
          permissions: draft.permissions,
        })
      : await this.store.createRoleDefinition({
          code: this.roleCode(),
          name: draft.name,
          description: draft.description,
          permissions: draft.permissions,
        });
    if (succeeded && this.draft() === draft) this.cancelEdit();
  }

  protected async deactivate(role: RoleDefinitionResponse): Promise<void> {
    await this.store.deactivateRoleDefinition(role);
  }

  protected cancelEdit(): void {
    this.draft.set(null);
    this.permissionQuery.set("");
  }

  protected scopeLabel(role: RoleDefinitionResponse): string {
    if (role.type.startsWith("SYSTEM_")) return "Rol de Nexa";
    return role.workspaceId ? "Rol del espacio" : "Rol de la empresa · solo lectura";
  }

  private focusRoleName(): void {
    afterNextRender(() => this.roleName()?.nativeElement.focus(), { injector: this.injector });
  }
}

function normalizeSearch(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}

function codeFromName(name: string): string {
  const slug = normalizeSearch(name).toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  if (!slug) return "";
  return (/^[A-Z]/.test(slug) ? slug : `ROL_${slug}`).slice(0, 50);
}
