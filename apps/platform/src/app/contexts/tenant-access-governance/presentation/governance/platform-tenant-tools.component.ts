import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NexaApiError, NexaTenantAccessGovernanceApi, type BuyerCatalogSetting } from "@nexa/api";
import { NexaButton, NexaStatusChip, NexaSurface } from "nexa-ui";
import { finalize, firstValueFrom } from "rxjs";
import { PlatformSessionStore, type PlatformSessionLease } from "../../application/public-api";

import { PlatformRoleToolsComponent } from "./platform-role-tools.component";

@Component({
  selector: "platform-tenant-tools",
  imports: [NexaButton, NexaStatusChip, NexaSurface, PlatformRoleToolsComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./platform-tenant-tools.component.html",
  styleUrl: "./platform-tenant-tools.component.scss",
})
export class PlatformTenantToolsComponent {
  private readonly api = inject(NexaTenantAccessGovernanceApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly destroyRef = inject(DestroyRef);
  private lease: PlatformSessionLease | null = null;
  protected readonly catalog = signal<BuyerCatalogSetting | null>(null);
  protected readonly draft = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal("");
  protected readonly notice = signal("");
  protected readonly presets = [
    { enabled: false, label: "Operación interna", detail: "El equipo usa el catálogo desde Platform." },
    { enabled: true, label: "Catálogo para compradores", detail: "Los compradores con acceso pueden explorar productos y ofertas." },
  ] as const;

  constructor() {
    effect(() => {
      const lease = this.sessions.captureSessionLease();
      untracked(() => {
        if (this.lease?.epoch === lease?.epoch) return;
        this.lease = lease;
        this.catalog.set(null);
        this.draft.set(false);
        this.busy.set(false);
        this.error.set("");
        this.notice.set("");
        if (lease) this.reload();
      });
    });
  }

  protected reload(): void {
    const lease = this.lease;
    if (!lease || this.busy()) return;
    this.begin();
    this.api.getBuyerCatalogSetting().pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => this.finish(lease)),
    ).subscribe({
      next: setting => this.apply(lease, setting),
      error: () => {
        if (this.current(lease)) this.error.set("No pudimos cargar la configuración. Vuelve a intentarlo.");
      },
    });
  }

  protected change(event: Event): void {
    if (event.target instanceof HTMLInputElement) this.choosePreset(event.target.checked);
  }

  protected choosePreset(enabled: boolean): void {
    if (!this.catalog() || this.busy() || !this.lease || !this.current(this.lease)) return;
    this.draft.set(enabled);
    this.notice.set("");
  }

  protected async save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const lease = this.lease;
    const setting = this.catalog();
    const enabled = this.draft();
    if (!lease || !setting || !this.current(lease) || this.busy() || setting.enabled === enabled) return;
    this.begin();
    try {
      const response = await firstValueFrom(
        this.api.updateBuyerCatalogSetting(enabled, setting.version).pipe(takeUntilDestroyed(this.destroyRef)),
      );
      if (!this.current(lease)) return;
      if (!response.body) throw new Error("Missing Buyer catalog setting");
      this.apply(lease, response.body);
      this.notice.set("Configuración guardada.");
    } catch (failure) {
      if (!this.current(lease)) return;
      const stale = failure instanceof NexaApiError && failure.status === 412;
      this.catalog.set(null);
      this.draft.set(false);
      this.error.set(stale
        ? "Otra persona cambió esta configuración. Actualiza para revisar el estado vigente."
        : "No pudimos confirmar el cambio. Actualiza antes de volver a intentarlo.");
    } finally {
      this.finish(lease);
    }
  }

  private apply(lease: PlatformSessionLease, setting: BuyerCatalogSetting): void {
    if (!this.current(lease)) return;
    this.catalog.set(setting);
    this.draft.set(setting.enabled);
  }

  private begin(): void {
    this.busy.set(true);
    this.error.set("");
    this.notice.set("");
  }

  private finish(lease: PlatformSessionLease): void {
    if (this.current(lease)) this.busy.set(false);
  }

  private current(lease: PlatformSessionLease): boolean {
    return !this.destroyRef.destroyed && this.sessions.isSessionLeaseCurrent(lease);
  }
}
