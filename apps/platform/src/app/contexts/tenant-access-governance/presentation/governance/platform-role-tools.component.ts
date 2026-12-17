import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NexaApiError, NexaTenantAccessGovernanceApi, type RoleTool, type RoleToolSettings } from "@nexa/api";
import { NexaButton, NexaSurface } from "nexa-ui";
import { map } from "rxjs";
import { PlatformSessionStore, type PlatformSessionLease } from "../../application/public-api";
import { PERMISSION_LABELS } from "./tenant-permission-labels";
import { checkedRoleTools, roleLabels } from "./tenant-role-tools";

function searchable(text: string): string {
  return text.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

@Component({
  selector: "platform-role-tools",
  imports: [NexaButton, NexaSurface],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./platform-role-tools.component.html",
  styleUrl: "./platform-role-tools.component.scss",
})
export class PlatformRoleToolsComponent {
  private readonly api = inject(NexaTenantAccessGovernanceApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly destroyRef = inject(DestroyRef);
  private lease: PlatformSessionLease | null = null;
  private readonly settings = signal<RoleToolSettings | null>(null);
  protected readonly labels = PERMISSION_LABELS;
  protected readonly roleFilter = signal("");
  protected readonly search = signal("");
  protected readonly disabledOnly = signal(false);
  protected readonly groups = computed(() => {
    const grouped = new Map<string, RoleTool[]>();
    for (const tool of this.settings()?.tools ?? []) {
      const tools = grouped.get(tool.role) ?? [];
      tools.push(tool);
      grouped.set(tool.role, tools);
    }
    return [...grouped].map(([role, tools]) => ({
      role, label: roleLabels[role], tools, enabled: tools.filter(tool => tool.enabled).length,
    }));
  });
  protected readonly matches = computed(() => {
    const role = this.roleFilter();
    const query = searchable(this.search());
    const disabledOnly = this.disabledOnly();
    return this.groups().filter(group => !role || role === group.role)
      .map(group => ({
        ...group,
        total: group.tools.length,
        tools: group.tools.filter(tool => (!disabledOnly || !tool.enabled)
          && searchable(this.labels[tool.permission]).includes(query)),
      })).filter(group => group.tools.length);
  });
  protected readonly matchCount = computed(() => {
    return this.matches().reduce((count, group) => count + group.tools.length, 0);
  });
  protected readonly pending = signal<RoleTool | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal("");
  protected readonly notice = signal("");

  constructor() {
    effect(() => {
      const lease = this.sessions.captureSessionLease();
      untracked(() => {
        if (this.lease?.epoch === lease?.epoch) return;
        this.lease = lease;
        this.settings.set(null);
        this.clearFilters();
        this.pending.set(null);
        this.busy.set(false);
        this.error.set("");
        this.notice.set("");
        if (lease) this.request();
      });
    });
  }

  protected clearFilters(): void {
    this.roleFilter.set("");
    this.search.set("");
    this.disabledOnly.set(false);
  }

  protected preview(tool: RoleTool): void {
    if (this.busy() || this.pending() || !this.settings()?.tools.includes(tool)) return;
    this.notice.set("");
    this.pending.set(tool);
  }

  protected request(tool?: RoleTool): void {
    const lease = this.lease;
    const settings = this.settings();
    if (!lease || !this.sessions.isSessionLeaseCurrent(lease) || this.busy()) return;
    if (tool && (this.pending() !== tool || !settings?.tools.includes(tool))) return;
    this.busy.set(true);
    this.notice.set("");
    this.error.set("");
    const request = tool && settings
      ? this.api.updateRoleTool({ ...tool, enabled: !tool.enabled }, settings.version).pipe(map(response => response.body))
      : this.api.getRoleToolSettings();
    request.pipe(
      map(checkedRoleTools),
      map(next => {
        if (tool && !next.tools.some(item => item.role === tool.role && item.permission === tool.permission
            && item.enabled !== tool.enabled)) throw new Error("Change not confirmed");
        return next;
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: next => {
        if (!this.sessions.isSessionLeaseCurrent(lease)) return;
        if (!next.tools.some(item => item.role === this.roleFilter())) this.roleFilter.set("");
        this.settings.set(next);
        this.pending.set(null);
        this.busy.set(false);
        if (tool) this.notice.set("Acceso del rol actualizado.");
      },
      error: failure => {
        if (!this.sessions.isSessionLeaseCurrent(lease)) return;
        this.settings.set(null);
        this.pending.set(null);
        this.busy.set(false);
        const status = failure instanceof NexaApiError ? failure.status : null;
        this.error.set(status === 403 ? "Tu cuenta no puede configurar las herramientas de este espacio."
          : status === 412 || status === 409 ? "La configuración cambió. Actualiza y revisa los accesos antes de continuar."
          : tool ? "No pudimos confirmar el cambio. Actualiza para comprobar el acceso vigente."
          : "No pudimos consultar las herramientas de este espacio.");
      },
    });
  }
}
