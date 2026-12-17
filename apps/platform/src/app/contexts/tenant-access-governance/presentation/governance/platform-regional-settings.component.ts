import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { FormsModule } from "@angular/forms";
import { NexaApiError, NexaTenantAccessGovernanceApi, type RegionalSettings, type RegionalSettingsInput } from "@nexa/api";
import { NexaButton, NexaSurface } from "nexa-ui";
import { firstValueFrom } from "rxjs";
import { canAccessPlatformFeature, PLATFORM_ACCESS_RULES } from "../../../../core/platform-access-policy";
import { PlatformSessionStore, type PlatformSessionLease } from "../../application/public-api";

type RegionalDraft = Omit<RegionalSettingsInput, "currency">;

@Component({
  selector: "platform-regional-settings",
  imports: [FormsModule, NexaButton, NexaSurface],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./platform-regional-settings.component.html",
  styleUrls: [
    "./tenant-access-governance-pages.component.scss",
    "./platform-regional-settings.component.scss",
  ],
})
export class PlatformRegionalSettingsComponent {
  private readonly api = inject(NexaTenantAccessGovernanceApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly currentSettings = signal<RegionalSettings | null>(null);
  private activeLease: PlatformSessionLease | null = null;
  protected readonly canOpenSetup = computed(() => {
    const state = this.sessions.state();
    return state.status === "authenticated" && canAccessPlatformFeature(state.session, PLATFORM_ACCESS_RULES.tenantTools);
  });
  protected readonly currency = computed(() => this.currentSettings()?.currency ?? "");
  protected readonly draft = signal<RegionalDraft | null>(null);
  protected readonly busy = signal(false);
  protected readonly needsReload = signal(false);
  protected readonly error = signal("");
  protected readonly notice = signal("");
  protected readonly sample = computed(() => {
    const draft = this.draft();
    return draft ? formatExample(draft) : null;
  });
  protected readonly canSave = computed(() => {
    const before = this.currentSettings();
    const draft = this.draft();
    return !this.busy() && !this.needsReload() && !!before && !!draft && !!this.sample()
      && !!draft.countryRegion.trim()
      && (before.timezone !== draft.timezone.trim() || before.language !== draft.language
        || before.countryRegion !== draft.countryRegion.trim().toUpperCase()
        || before.dateTimePolicy !== draft.dateTimePolicy || before.locale !== draft.locale.trim());
  });

  constructor() {
    effect(() => {
      const lease = this.sessions.captureSessionLease();
      untracked(() => {
        if (lease && this.activeLease && this.sessions.isSessionLeaseCurrent(this.activeLease)) return;
        this.activeLease = lease;
        this.currentSettings.set(null);
        this.draft.set(null);
        this.busy.set(false);
        this.needsReload.set(false);
        this.error.set("");
        this.notice.set("");
        if (lease) void this.load(lease);
      });
    });
  }

  protected update<K extends keyof RegionalDraft>(key: K, value: RegionalDraft[K]): void {
    if (this.busy() || this.needsReload()) return;
    this.notice.set("");
    this.draft.update(draft => draft ? { ...draft, [key]: value } : null);
  }

  protected reload(): void {
    const lease = this.activeLease;
    if (lease && this.isCurrent(lease) && !this.busy()) void this.load(lease);
  }

  protected async save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const lease = this.activeLease;
    const versioned = this.currentSettings();
    const draft = this.draft();
    if (!lease || !this.isCurrent(lease) || !versioned || !draft || !this.canSave()) return;
    this.begin();
    try {
      const response = await firstValueFrom(this.api.updateRegionalSettings({
        ...draft,
        timezone: draft.timezone.trim(),
        countryRegion: draft.countryRegion.trim().toUpperCase(),
        locale: draft.locale.trim(),
        currency: versioned.currency,
      }, versioned.version).pipe(takeUntilDestroyed(this.destroyRef)));
      if (!this.isCurrent(lease)) return;
      if (!response.body || response.body.version <= versioned.version) throw new Error("Unconfirmed regional settings");
      this.apply(response.body);
      this.notice.set("Configuración regional guardada.");
    } catch (failure) {
      if (!this.isCurrent(lease)) return;
      const status = failure instanceof NexaApiError ? failure.status : null;
      if (status === 400 || status === 422) {
        this.error.set("El servidor rechazó los valores. Revisa los datos e inténtalo de nuevo.");
      } else {
        this.needsReload.set(true);
        this.error.set(status === 409 || status === 412
          ? "Otra persona cambió la configuración. Carga los valores actuales antes de guardar."
          : "No se pudo confirmar el cambio. Carga los valores actuales para comprobarlo.");
      }
    } finally {
      if (this.isCurrent(lease)) this.busy.set(false);
    }
  }

  private async load(lease: PlatformSessionLease): Promise<void> {
    this.begin();
    try {
      const settings = await firstValueFrom(this.api.getRegionalSettings().pipe(takeUntilDestroyed(this.destroyRef)));
      if (this.isCurrent(lease)) this.apply(settings);
    } catch {
      if (this.isCurrent(lease)) this.error.set("No se pudo cargar la configuración regional.");
    } finally {
      if (this.isCurrent(lease)) this.busy.set(false);
    }
  }

  private apply(settings: RegionalSettings): void {
    const { timezone, language, countryRegion, dateTimePolicy, locale } = settings;
    this.currentSettings.set(settings);
    this.draft.set({ timezone, language, countryRegion, dateTimePolicy, locale });
    this.needsReload.set(false);
  }

  private begin(): void {
    this.busy.set(true);
    this.error.set("");
    this.notice.set("");
  }

  private isCurrent(lease: PlatformSessionLease): boolean {
    return !this.destroyRef.destroyed && this.activeLease === lease && this.sessions.isSessionLeaseCurrent(lease);
  }
}

const EXAMPLE_DATE = new Date("2026-12-01T18:30:00Z");

function formatExample(draft: RegionalDraft): string | null {
  const timeZone = draft.timezone.trim();
  const locale = draft.locale.trim();
  if (!timeZone || !locale) return null;
  try {
    Intl.getCanonicalLocales(locale);
    const formatter = new Intl.DateTimeFormat(
      draft.dateTimePolicy === "US" ? "en-US" : locale,
      { timeZone, dateStyle: "medium", timeStyle: "short" },
    );
    if (draft.dateTimePolicy !== "ISO_8601") return formatter.format(EXAMPLE_DATE);
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(EXAMPLE_DATE);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return `${values["year"]}-${values["month"]}-${values["day"]}T${values["hour"]}:${values["minute"]}`;
  } catch {
    return null;
  }
}
