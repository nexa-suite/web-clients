import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { FormsModule } from "@angular/forms";
import {
  NexaApiError,
  NexaTenantAccessGovernanceApi,
  type TenantSecuritySettings,
  type TenantSecuritySettingsInput,
} from "@nexa/api";
import { NexaButton, NexaLoadingSkeleton, NexaSurface } from "nexa-ui";
import { firstValueFrom } from "rxjs";
import {
  canAccessPlatformFeature,
  PLATFORM_ACCESS_RULES,
} from "../../../../core/platform-access-policy";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
} from "../../application/public-api";

interface InvitationSettingsDraft {
  readonly passwordMinLength: number | null;
  readonly invitationExpirationHours: number | null;
  readonly requiredEmailDomain: string;
}

const EMAIL_DOMAIN = /^[a-z0-9.-]+$/;

@Component({
  selector: "platform-invitation-security",
  imports: [FormsModule, NexaButton, NexaLoadingSkeleton, NexaSurface],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./platform-invitation-security.component.html",
  styleUrls: [
    "./tenant-access-governance-pages.component.scss",
    "./platform-invitation-security.component.scss",
  ],
})
export class PlatformInvitationSecurityComponent {
  private readonly api = inject(NexaTenantAccessGovernanceApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly settings = signal<TenantSecuritySettings | null>(null);
  private readonly edits = signal<InvitationSettingsDraft | null>(null);
  private activeLease: PlatformSessionLease | null = null;
  protected readonly busy = signal(false);
  protected readonly needsReload = signal(false);
  protected readonly error = signal("");
  protected readonly notice = signal("");
  protected readonly canManage = computed(() => {
    const state = this.sessions.state();
    return (
      state.status === "authenticated" &&
      canAccessPlatformFeature(
        state.session,
        PLATFORM_ACCESS_RULES.invitationSecurity,
      )
    );
  });
  protected readonly draft = computed(() => {
    const edit = this.edits();
    return this.activeLease && this.isCurrent(this.activeLease) ? edit : null;
  });
  protected readonly canOpenSetup = computed(() => {
    const state = this.sessions.state();
    return (
      state.status === "authenticated" &&
      canAccessPlatformFeature(state.session, PLATFORM_ACCESS_RULES.tenantTools)
    );
  });
  protected readonly validity = computed(() => {
    const draft = this.draft();
    if (!draft) return null;
    const domain = draft.requiredEmailDomain.trim().toLowerCase();
    return {
      passwordMinLength: integerInRange(draft.passwordMinLength, 12, 72),
      invitationExpirationHours: integerInRange(
        draft.invitationExpirationHours,
        1,
        168,
      ),
      requiredEmailDomain: domain === "" || EMAIL_DOMAIN.test(domain),
    };
  });
  protected readonly canSave = computed(
    () => !this.busy() && !this.needsReload() && this.pendingUpdate() !== null,
  );

  constructor() {
    effect(() => {
      const lease = this.canManage()
        ? this.sessions.captureSessionLease()
        : null;
      untracked(() => {
        if (lease && this.activeLease && this.isCurrent(this.activeLease))
          return;
        this.activeLease = lease;
        this.settings.set(null);
        this.edits.set(null);
        this.busy.set(false);
        this.needsReload.set(false);
        this.error.set(
          lease
            ? ""
            : "Tu acceso actual no permite gestionar las invitaciones.",
        );
        this.notice.set("");
        if (lease) void this.load(lease);
      });
    });
  }

  protected update<K extends keyof InvitationSettingsDraft>(
    field: K,
    value: InvitationSettingsDraft[K],
  ): void {
    if (this.busy() || this.needsReload()) return;
    this.notice.set("");
    this.edits.update((draft) => (draft ? { ...draft, [field]: value } : null));
  }

  protected reload(): void {
    const lease = this.activeLease;
    if (lease && this.isCurrent(lease) && !this.busy()) void this.load(lease);
  }

  protected async save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const lease = this.activeLease;
    const previous = this.settings();
    const input = this.pendingUpdate();
    if (
      !lease ||
      !this.isCurrent(lease) ||
      !previous ||
      !input ||
      !this.canSave()
    )
      return;
    this.begin();
    try {
      const response = await firstValueFrom(
        this.api
          .updateSecuritySettings(input, previous.version)
          .pipe(takeUntilDestroyed(this.destroyRef)),
      );
      if (!this.isCurrent(lease)) return;
      if (!response.body || response.body.version <= previous.version) {
        throw new Error("Unconfirmed security settings");
      }
      this.apply(response.body);
      this.notice.set("Configuración de invitaciones guardada.");
    } catch (failure) {
      if (!this.isCurrent(lease)) return;
      const status = failure instanceof NexaApiError ? failure.status : null;
      if (status === 400 || status === 422) {
        this.error.set(
          "El servidor rechazó los valores. Revisa los datos e inténtalo de nuevo.",
        );
      } else if (status === 401 || status === 403 || status === 404) {
        this.settings.set(null);
        this.edits.set(null);
        this.error.set(
          "La configuración de invitaciones no está disponible con tu acceso actual.",
        );
      } else {
        this.needsReload.set(true);
        this.error.set(
          status === 409 || status === 412
            ? "Otra persona cambió la configuración. Carga los valores actuales antes de guardar."
            : "No se pudo confirmar el cambio. Carga los valores actuales para comprobarlo.",
        );
      }
    } finally {
      if (this.isCurrent(lease)) this.busy.set(false);
    }
  }

  private pendingUpdate(): TenantSecuritySettingsInput | null {
    const previous = this.settings();
    const draft = this.draft();
    if (!previous || !draft) return null;
    const { passwordMinLength, invitationExpirationHours } = draft;
    const requiredEmailDomain =
      draft.requiredEmailDomain.trim().toLowerCase() || null;
    if (
      !integerInRange(passwordMinLength, 12, 72) ||
      !integerInRange(invitationExpirationHours, 1, 168) ||
      (requiredEmailDomain !== null && !EMAIL_DOMAIN.test(requiredEmailDomain))
    )
      return null;
    if (
      passwordMinLength === previous.passwordMinLength &&
      invitationExpirationHours === previous.invitationExpirationHours &&
      requiredEmailDomain === previous.requiredEmailDomain
    )
      return null;
    return {
      passwordMinLength,
      invitationExpirationHours,
      requiredEmailDomain,
      sessionDurationMinutes: previous.sessionDurationMinutes,
    };
  }

  private async load(lease: PlatformSessionLease): Promise<void> {
    this.begin();
    try {
      const settings = await firstValueFrom(
        this.api
          .getSecuritySettings()
          .pipe(takeUntilDestroyed(this.destroyRef)),
      );
      if (this.isCurrent(lease)) this.apply(settings);
    } catch {
      if (this.isCurrent(lease)) {
        this.settings.set(null);
        this.edits.set(null);
        this.error.set("No se pudo cargar la configuración de invitaciones.");
      }
    } finally {
      if (this.isCurrent(lease)) this.busy.set(false);
    }
  }

  private apply(settings: TenantSecuritySettings): void {
    if (
      !Number.isSafeInteger(settings.version) ||
      settings.version < 0 ||
      !integerInRange(settings.sessionDurationMinutes, 30, 1440)
    ) {
      throw new Error("Invalid security settings response");
    }
    this.settings.set(settings);
    this.edits.set({
      passwordMinLength: settings.passwordMinLength,
      invitationExpirationHours: settings.invitationExpirationHours,
      requiredEmailDomain: settings.requiredEmailDomain ?? "",
    });
    this.needsReload.set(false);
  }

  private begin(): void {
    this.busy.set(true);
    this.error.set("");
    this.notice.set("");
  }

  private isCurrent(lease: PlatformSessionLease): boolean {
    return (
      !this.destroyRef.destroyed &&
      this.canManage() &&
      this.activeLease === lease &&
      this.sessions.isSessionLeaseCurrent(lease)
    );
  }
}

function integerInRange(
  value: number | null,
  minimum: number,
  maximum: number,
): value is number {
  return (
    value !== null &&
    Number.isInteger(value) &&
    value >= minimum &&
    value <= maximum
  );
}
