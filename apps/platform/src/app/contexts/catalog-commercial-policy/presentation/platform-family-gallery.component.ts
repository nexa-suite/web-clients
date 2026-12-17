import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  input,
  signal,
  untracked,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NexaApiError, NexaCatalogImagesApi, type CatalogGalleryImage } from "@nexa/api";
import { NexaButton, NexaLoadingSkeleton } from "nexa-ui";
import { firstValueFrom } from "rxjs";
import { PlatformSessionStore, type PlatformSessionLease } from "../../tenant-access-governance/application/public-api";

interface PhotoDraft {
  readonly file: File;
  readonly source: string | null;
  readonly key: string;
  readonly altText: string;
}

const MAX_IMAGE_BYTES = 1024 * 1024;
const MAX_UPLOADS = 8;

@Component({
  selector: "platform-family-gallery",
  imports: [NexaButton, NexaLoadingSkeleton],
  templateUrl: "./platform-family-gallery.component.html",
  styleUrl: "./platform-family-gallery.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformFamilyGalleryComponent {
  readonly familyId = input.required<string>();
  private readonly api = inject(NexaCatalogImagesApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly sources = signal<ReadonlyMap<string, string>>(new Map());
  private readonly unavailable = signal<ReadonlySet<string>>(new Set());
  private revision = 0;

  protected readonly images = signal<readonly CatalogGalleryImage[]>([]);
  protected readonly draft = signal<PhotoDraft | null>(null);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly uncertain = signal(false);
  protected readonly readFailed = signal(false);
  protected readonly error = signal("");
  protected readonly notice = signal("");
  protected readonly pendingDelete = signal<string | null>(null);

  constructor() {
    effect(() => {
      const id = this.familyId();
      const lease = this.sessions.captureSessionLease();
      untracked(() => {
        this.revision++;
        this.releaseThumbnails();
        this.clearDraft();
        this.images.set([]);
        this.pendingDelete.set(null);
        this.loading.set(false);
        this.saving.set(false);
        this.readFailed.set(false);
        this.error.set("");
        this.notice.set("");
        if (lease) void this.load(id, lease);
      });
    });
    this.destroyRef.onDestroy(() => {
      this.releaseThumbnails();
      this.clearDraft();
    });
  }

  protected refresh(): void {
    const lease = this.sessions.captureSessionLease();
    if (lease && !this.saving() && !this.loading()) void this.load(this.familyId(), lease);
  }

  protected chooseFile(event: Event): void {
    const target = event.target as HTMLInputElement;
    const file = target.files?.item(0);
    target.value = "";
    if (this.saving() || this.uncertain() || !file) return;
    this.error.set("");
    this.notice.set("");
    this.clearDraft();
    if (!["image/jpeg", "image/png"].includes(file.type) || file.size === 0 || file.size > MAX_IMAGE_BYTES) {
      this.error.set("Elige una foto JPG o PNG de hasta 1 MB.");
      return;
    }
    this.draft.set({ file, source: this.objectUrl(file), key: crypto.randomUUID(), altText: "" });
  }

  protected changeAltText(event: Event): void {
    const target = event.target as HTMLInputElement;
    if (!this.saving() && !this.uncertain()) {
      this.draft.update((draft) => draft && ({ ...draft, altText: target.value }));
    }
  }

  protected clearDraft(): void {
    this.releaseUrl(this.draft()?.source);
    this.draft.set(null);
    this.uncertain.set(false);
  }

  protected get canAdd(): boolean {
    return this.images().filter((image) => image.requiresAuthorization).length < MAX_UPLOADS;
  }

  protected source(image: CatalogGalleryImage): string | null {
    if (this.unavailable().has(image.id)) return null;
    if (image.requiresAuthorization) return this.sources().get(image.id) ?? null;
    return /^\/catalog-items\/[a-z\d][a-z\d._-]*$/i.test(image.url) && !image.url.includes("..")
      ? image.url
      : null;
  }

  protected imageUnavailable(id: string): void {
    this.unavailable.update((ids) => new Set(ids).add(id));
  }

  protected async upload(): Promise<void> {
    const draft = this.draft();
    if (!draft || (!this.canAdd && !this.uncertain()) || this.loading()) return;
    await this.write(async (id, lease) => {
      await firstValueFrom(this.api.uploadFamilyImage(id, draft.file, draft.key, draft.altText)
        .pipe(takeUntilDestroyed(this.destroyRef)));
      if (!this.current(id, lease)) return;
      this.clearDraft();
      this.notice.set("Foto guardada.");
      await this.load(id, lease);
    }, true);
  }

  protected async remove(image: CatalogGalleryImage): Promise<void> {
    if (this.uncertain() || !image.requiresAuthorization || this.pendingDelete() !== image.id) return;
    await this.write(async (id, lease) => {
      await firstValueFrom(this.api.deleteFamilyImage(id, image.id).pipe(takeUntilDestroyed(this.destroyRef)));
      if (!this.current(id, lease)) return;
      this.pendingDelete.set(null);
      this.notice.set("Foto retirada.");
      await this.load(id, lease);
    });
  }

  private async write(
    command: (id: string, lease: PlatformSessionLease) => Promise<void>,
    uploading = false,
  ): Promise<void> {
    const lease = this.sessions.captureSessionLease();
    const id = this.familyId();
    if (!lease || !this.current(id, lease) || this.saving() || this.loading()) return;
    this.saving.set(true);
    this.error.set("");
    this.notice.set("");
    try {
      await command(id, lease);
    } catch (error) {
      if (!this.current(id, lease)) return;
      const kind = error instanceof NexaApiError ? error.kind : "unknown";
      const ambiguous = ["network", "timeout", "server", "unknown"].includes(kind);
      if (uploading && ambiguous) {
        this.uncertain.set(true);
        this.error.set("No pudimos confirmar la carga. Reintenta esta misma foto para comprobar el resultado.");
      } else {
        this.uncertain.set(false);
        this.error.set(kind === "forbidden" ? "Tu rol no permite cambiar las fotos."
          : kind === "conflict" ? "La galería cambió. Actualízala antes de continuar."
            : uploading ? "No se pudo guardar la foto. Revisa el formato y el tamaño."
              : "No se pudo confirmar la retirada. Actualiza la galería.");
      }
    } finally {
      if (this.current(id, lease)) this.saving.set(false);
    }
  }

  private async load(id: string, lease: PlatformSessionLease): Promise<void> {
    if (!this.current(id, lease)) return;
    const revision = ++this.revision;
    const stillSelected = () => this.current(id, lease) && revision === this.revision;
    this.loading.set(true);
    this.readFailed.set(false);
    try {
      const images = await firstValueFrom(this.api.listFamilyImages(id).pipe(takeUntilDestroyed(this.destroyRef)));
      if (!stillSelected()) return;
      this.releaseThumbnails();
      this.images.set(images);
      this.loading.set(false);
      await Promise.allSettled(images.filter((image) => image.requiresAuthorization).map(async (image) => {
        const content = await firstValueFrom(this.api.getImage(image).pipe(takeUntilDestroyed(this.destroyRef)));
        if (!stillSelected()) return;
        const source = this.objectUrl(content);
        if (source) this.sources.update((sources) => new Map(sources).set(image.id, source));
      }));
    } catch {
      if (stillSelected()) {
        this.releaseThumbnails();
        this.images.set([]);
        this.readFailed.set(true);
      }
    } finally {
      if (stillSelected()) this.loading.set(false);
    }
  }

  private current(id: string, lease: PlatformSessionLease): boolean {
    return !this.destroyRef.destroyed && this.familyId() === id && this.sessions.isSessionLeaseCurrent(lease);
  }

  private objectUrl(file: Blob): string | null {
    return typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : null;
  }

  private releaseUrl(url: string | null | undefined): void {
    if (url) URL.revokeObjectURL(url);
  }

  private releaseThumbnails(): void {
    for (const source of this.sources().values()) this.releaseUrl(source);
    this.sources.set(new Map());
    this.unavailable.set(new Set());
  }
}
