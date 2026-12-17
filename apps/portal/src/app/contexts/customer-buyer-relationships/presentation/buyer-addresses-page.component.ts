import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import {
  NexaApiError, NexaBuyerRelationshipsApi,
  type AddressReferenceOption, type BuyerPersonalAddress, type BuyerPersonalAddressDetails,
} from "@nexa/api";
import { NexaButton } from "nexa-ui";
import { firstValueFrom, type Observable } from "rxjs";
import { canAccessPortalFeature, PORTAL_ACCESS_RULES } from "../../../core/portal-access-policy";
import { PortalSessionStore, type PortalSessionLease } from "../../tenant-access-governance/application/public-api";

interface Editor {
  readonly current: BuyerPersonalAddress | null;
  label: string;
  line: string;
  departmentCode: string;
  provinceCode: string;
  districtCode: string;
  recipientName: string;
  recipientPhone: string;
  reference: string;
  latitude: number | null;
  longitude: number | null;
  source: string;
}

@Component({
  selector: "portal-buyer-addresses-page",
  imports: [FormsModule, NexaButton, RouterLink],
  templateUrl: "./buyer-addresses-page.component.html",
  styleUrl: "./buyer-addresses-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BuyerAddressesPageComponent {
  private readonly api = inject(NexaBuyerRelationshipsApi);
  private readonly sessions = inject(PortalSessionStore);
  private lease: PortalSessionLease | null = null;

  protected readonly addresses = signal<readonly BuyerPersonalAddress[]>([]);
  protected readonly editor = signal<Editor | null>(null);
  protected readonly departments = signal<readonly AddressReferenceOption[]>([]);
  protected readonly provinces = signal<readonly AddressReferenceOption[]>([]);
  protected readonly districts = signal<readonly AddressReferenceOption[]>([]);
  protected readonly reading = signal(false);
  protected readonly editing = signal(false);
  protected readonly submitting = signal(false);
  protected readonly locating = signal(false);
  protected readonly removing = signal<string | null>(null);
  protected readonly error = signal("");
  protected readonly geographyError = signal("");
  protected readonly locationMessage = signal("");
  protected readonly notice = signal("");
  protected readonly canRead = computed(() =>
    canAccessPortalFeature(this.sessions.session(), PORTAL_ACCESS_RULES.personalAddresses));
  protected readonly canWrite = computed(() =>
    canAccessPortalFeature(this.sessions.session(), PORTAL_ACCESS_RULES.personalAddressesWrite));

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.lease = null; });
    effect(() => {
      const current = this.canRead() ? this.sessions.captureSessionLease() : null;
      untracked(() => {
        if (current?.epoch === this.lease?.epoch) return;
        this.lease = current;
        this.closeEditor();
        this.addresses.set([]);
        this.removing.set(null);
        this.reading.set(false);
        this.submitting.set(false);
        this.error.set("");
        this.notice.set("");
        if (current) void this.load();
      });
    });
  }

  protected async load() {
    const lease = this.lease;
    if (!lease || this.reading()) return;
    this.reading.set(true);
    this.error.set("");
    try {
      const addresses = await firstValueFrom(this.api.listPersonalAddresses());
      if (this.isCurrent(lease)) this.addresses.set(addresses.filter(address => address.active));
    } catch (error) {
      if (this.isCurrent(lease)) {
        this.addresses.set([]);
        this.error.set(error instanceof NexaApiError && error.status === 404
          ? "La libreta personal no está disponible en esta instalación."
          : "No se pudieron cargar tus direcciones.");
      }
    } finally {
      if (this.isCurrent(lease)) this.reading.set(false);
    }
  }

  protected openEditor(current: BuyerPersonalAddress | null = null) {
    if (!this.canWrite() || this.submitting()) return;
    this.closeEditor();
    this.notice.set("");
    const form: Editor = {
      current, label: current?.label ?? "", line: current?.line ?? "",
      departmentCode: current?.departmentCode ?? "", provinceCode: current?.provinceCode ?? "",
      districtCode: current?.districtCode ?? "", reference: current?.reference ?? "",
      recipientName: current?.recipientName ?? "", recipientPhone: current?.recipientPhone ?? "",
      latitude: current?.latitude ?? null, longitude: current?.longitude ?? null,
      source: current?.source ?? "MANUAL",
    };
    this.editor.set(form);
    void this.loadGeography(form);
  }

  protected closeEditor() {
    this.editor.set(null);
    this.departments.set([]);
    this.provinces.set([]);
    this.districts.set([]);
    this.editing.set(false);
    this.locating.set(false);
    this.geographyError.set("");
    this.locationMessage.set("");
  }

  protected selectDepartment(form: Editor, code: string) {
    form.departmentCode = code;
    form.provinceCode = "";
    form.districtCode = "";
    this.provinces.set([]);
    this.districts.set([]);
    void this.loadGeography(form);
  }

  protected selectProvince(form: Editor, code: string) {
    form.provinceCode = code;
    form.districtCode = "";
    this.districts.set([]);
    void this.loadGeography(form);
  }

  protected async loadGeography(form: Editor) {
    const lease = this.lease;
    if (!lease || this.editor() !== form) return;
    this.editing.set(true);
    this.geographyError.set("");
    const stillEditing = () => this.isCurrent(lease) && this.editor() === form;
    const active = (options: readonly AddressReferenceOption[]) => options.filter(option => option.active);
    try {
      const [departments, provinces, districts] = await Promise.all([
        this.departments().length ? this.departments() : firstValueFrom(this.api.listAddressOptions("departments")),
        form.departmentCode ? firstValueFrom(this.api.listAddressOptions("provinces", form.departmentCode)) : [],
        form.provinceCode ? firstValueFrom(this.api.listAddressOptions("districts", form.provinceCode)) : [],
      ]);
      if (!stillEditing()) return;
      this.departments.set(active(departments));
      this.provinces.set(active(provinces));
      this.districts.set(active(districts));
      if (form.districtCode && !this.districts().some(option => option.code === form.districtCode)) {
        form.districtCode = "";
      }
    } catch {
      if (stillEditing()) this.geographyError.set("No se pudo cargar la ubicación administrativa.");
    } finally {
      if (stillEditing()) this.editing.set(false);
    }
  }

  protected locate(form: Editor) {
    const lease = this.lease;
    if (!lease || !this.canWrite() || this.editor() !== form) return;
    if (!navigator.geolocation) {
      this.locationMessage.set("La ubicación no está disponible en este navegador.");
      return;
    }
    this.locating.set(true);
    this.locationMessage.set("");
    const current = () => this.isCurrent(lease) && this.canWrite() && this.editor() === form;
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (!current()) return;
      form.latitude = Number(coords.latitude.toFixed(7));
      form.longitude = Number(coords.longitude.toFixed(7));
      form.source = "CURRENT_LOCATION";
      this.locationMessage.set("Punto añadido. Comprueba que corresponde a la dirección antes de guardar.");
      this.locating.set(false);
    }, () => {
      if (!current()) return;
      this.locationMessage.set("No se pudo obtener la ubicación. Puedes guardar la dirección sin un punto.");
      this.locating.set(false);
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 });
  }

  protected clearLocation(form: Editor) {
    form.latitude = null;
    form.longitude = null;
    form.source = "MANUAL";
    this.locationMessage.set("Punto retirado.");
  }

  protected async save(form: Editor) {
    if (this.editor() !== form || this.editing() || this.locating() || this.geographyError()) return;
    if (!form.label.trim() || !form.line.trim() || !this.districts().some(option => option.code === form.districtCode)) {
      this.error.set("Completa el nombre, la dirección y el distrito.");
      return;
    }
    const previous = form.current;
    const details: BuyerPersonalAddressDetails = {
      addressType: previous?.addressType ?? "STREET", countryCode: "PE",
      line: form.line.trim(), departmentCode: form.departmentCode,
      provinceCode: form.provinceCode, districtCode: form.districtCode,
      reference: form.reference.trim() || null, recipientName: form.recipientName.trim() || null,
      recipientPhone: form.recipientPhone.trim() || null, latitude: form.latitude, longitude: form.longitude,
      source: form.source, placeId: form.source === "PLACES" ? previous?.placeId ?? null : null,
      roadType: previous?.roadType ?? "STREET", streetName: previous?.streetName ?? null,
      streetNumber: previous?.streetNumber ?? null, interior: previous?.interior ?? null,
      postalCode: previous?.postalCode ?? null, receivingInstructions: previous?.receivingInstructions ?? null,
      receivingHours: previous?.receivingHours ?? null,
    };
    await this.mutate(this.api.savePersonalAddress(form.label.trim(), details, previous ?? undefined), "Dirección guardada.");
  }

  protected change(address: BuyerPersonalAddress, remove: boolean) {
    if (remove && this.removing() !== address.id) return;
    void this.mutate(remove ? this.api.removePersonalAddress(address) : this.api.setPersonalAddressDefault(address),
      remove ? "Dirección retirada." : "Dirección principal actualizada.");
  }

  private async mutate(action: Observable<BuyerPersonalAddress>, success: string) {
    const lease = this.lease;
    if (!lease || !this.isCurrent(lease) || !this.canWrite() || this.submitting() || this.reading()) return;
    this.submitting.set(true);
    this.error.set("");
    this.notice.set("");
    try {
      await firstValueFrom(action);
      if (!this.isCurrent(lease)) return;
      this.closeEditor();
      this.removing.set(null);
      this.notice.set(success);
      await this.load();
    } catch (error) {
      if (!this.isCurrent(lease)) return;
      if (error instanceof NexaApiError && error.status === 409) {
        this.closeEditor();
        this.removing.set(null);
        await this.load();
        if (this.isCurrent(lease) && !this.error()) {
          this.error.set("La dirección cambió en otra sesión. Revisa los datos actualizados antes de volver a editar.");
        }
      } else {
        this.error.set("No se pudo confirmar el cambio. Revisa los datos y vuelve a intentarlo.");
      }
    } finally {
      if (this.isCurrent(lease)) this.submitting.set(false);
    }
  }

  private isCurrent(lease: PortalSessionLease): boolean {
    return this.lease === lease && this.sessions.isSessionLeaseCurrent(lease) && this.canRead();
  }
}
