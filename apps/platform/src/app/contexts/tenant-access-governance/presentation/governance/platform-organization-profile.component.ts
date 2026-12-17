import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { NexaApiError, NexaOrganizationProfileApi, organizationLogoSource, type OrganizationProfile } from "@nexa/api";
import { NexaButton } from "nexa-ui";
import { firstValueFrom } from "rxjs";
import { PlatformSessionStore, type PlatformSessionLease } from "../../application/public-api";

interface ProfileForm {
  legalName: string;
  displayName: string;
  operationCategory: string;
  ruc: string;
  addressLine: string;
}

@Component({
  selector: "platform-organization-profile",
  imports: [FormsModule, NexaButton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./platform-organization-profile.component.html",
  styleUrls: ["./tenant-access-governance-pages.component.scss", "./platform-organization-profile.component.scss"],
})
export class PlatformOrganizationProfileComponent {
  private readonly api = inject(NexaOrganizationProfileApi);
  private readonly sessions = inject(PlatformSessionStore);
  private lease: PlatformSessionLease | null = null;
  private original: OrganizationProfile | null = null;
  private logoRequest = 0;
  protected readonly form = signal<ProfileForm | null>(null);
  protected readonly logo = signal<string | null>(null);
  protected readonly preview = computed(() => organizationLogoSource({ displayName: "", logoPngBase64: this.logo() }));
  protected readonly status = signal("");
  protected readonly problem = signal("");
  protected readonly busy = signal(false);
  protected readonly readingLogo = signal(false);

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.lease = null; });
    effect(() => {
      const lease = this.sessions.captureSessionLease();
      untracked(() => {
        if (this.lease?.epoch === lease?.epoch) return;
        this.lease = lease;
        this.original = null;
        this.form.set(null);
        this.logo.set(null);
        this.readingLogo.set(false);
        this.busy.set(false);
        this.status.set("");
        this.problem.set("");
        if (lease) void this.reload();
      });
    });
  }

  protected async reload() {
    const lease = this.lease;
    if (!lease || this.busy()) return;
    this.busy.set(true);
    this.problem.set("");
    try {
      const profile = await firstValueFrom(this.api.profile());
      if (this.isCurrent(lease)) this.apply(profile);
    } catch {
      if (this.isCurrent(lease)) this.problem.set("No se pudo cargar el perfil de esta empresa.");
    } finally {
      if (this.isCurrent(lease)) this.busy.set(false);
    }
  }

  protected async selectLogo(input: HTMLInputElement) {
    const lease = this.lease;
    const file = input.files?.[0];
    input.value = "";
    if (!lease || !file) return;
    const selection = ++this.logoRequest;
    this.readingLogo.set(false);
    this.problem.set("");
    this.status.set("");
    if (file.type !== "image/png" || file.size > 65_536) {
      this.problem.set("Elige un archivo PNG de hasta 64 KB.");
      return;
    }
    this.readingLogo.set(true);
    const current = () => this.isCurrent(lease) && selection === this.logoRequest;
    try {
      const bitmap = await createImageBitmap(file);
      const fits = bitmap.width <= 512 && bitmap.height <= 512;
      bitmap.close();
      if (!current()) return;
      if (!fits) {
        this.problem.set("El logo debe medir como máximo 512 × 512 píxeles.");
        return;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (current()) this.logo.set(btoa(Array.from(bytes, value => String.fromCharCode(value)).join("")));
    } catch {
      if (current()) this.problem.set("El navegador no pudo leer el logo.");
    } finally {
      if (current()) this.readingLogo.set(false);
    }
  }

  protected async save(form: ProfileForm) {
    const lease = this.lease;
    const original = this.original;
    if (!lease || !original || !this.isCurrent(lease) || this.busy() || this.readingLogo()) return;
    this.busy.set(true);
    this.status.set("");
    this.problem.set("");
    try {
      const profile = await firstValueFrom(this.api.update({
        legalName: form.legalName.trim(),
        displayName: form.displayName.trim(),
        operationCategory: form.operationCategory.trim(),
        businessIdentifier: original.businessIdentifier,
        ruc: form.ruc.trim() || null,
        legalAddress: form.addressLine.trim()
          ? { ...original.legalAddress, countryCode: original.legalAddress?.countryCode ?? "PE", addressLine: form.addressLine.trim() }
          : null,
        logoPngBase64: this.logo(),
      }, original.version));
      if (!this.isCurrent(lease)) return;
      this.apply(profile);
      this.status.set("Perfil de empresa guardado.");
    } catch (error) {
      if (!this.isCurrent(lease)) return;
      const conflict = error instanceof NexaApiError && (error.status === 409 || error.status === 412);
      this.problem.set(conflict
        ? "Otra sesión modificó el perfil. Actualiza los datos antes de guardar otra vez."
        : "No se pudo guardar el perfil. Revisa los datos ingresados.");
    } finally {
      if (this.isCurrent(lease)) this.busy.set(false);
    }
  }

  private apply(profile: OrganizationProfile) {
    this.original = profile;
    this.form.set({
      legalName: profile.legalName, displayName: profile.displayName, operationCategory: profile.operationCategory,
      ruc: profile.ruc ?? "", addressLine: profile.legalAddress?.addressLine ?? "",
    });
    this.logo.set(profile.logoPngBase64);
  }

  private isCurrent(lease: PlatformSessionLease) {
    return this.lease === lease && this.sessions.isSessionLeaseCurrent(lease);
  }
}
