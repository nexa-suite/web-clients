import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  effect,
  inject,
  signal,
} from "@angular/core";
import { DecimalPipe } from "@angular/common";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { firstValueFrom } from "rxjs";
import {
  NexaApiError,
  NexaCatalogImagesApi,
  NexaPlatformCatalogApi,
  type CatalogCommandPage,
  type CatalogGalleryImage,
  type PlatformCatalogFamily,
  type PlatformCatalogProduct,
  type SellableSkuSummary,
} from "@nexa/api";
import {
  NexaButton,
  NexaLoadingSkeleton,
  NexaStatusChip,
  NexaSurface,
} from "nexa-ui";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";
import type { PlatformSessionLease } from "../../tenant-access-governance/application/public-api";
import {
  catalogAssetPath,
  catalogStatus,
  catalogStorage,
} from "./platform-catalog-display";

type Detail =
  | { kind: "family"; entry: PlatformCatalogFamily }
  | { kind: "product"; entry: PlatformCatalogProduct };

type DetailRequest = { lease: PlatformSessionLease; id: string };

@Component({
  selector: "platform-catalog-detail-page",
  imports: [
    RouterLink,
    DecimalPipe,
    NexaButton,
    NexaLoadingSkeleton,
    NexaStatusChip,
    NexaSurface,
  ],
  templateUrl: "./platform-catalog-detail-page.component.html",
  styleUrl: "./platform-catalog-detail-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformCatalogDetailPageComponent implements OnInit {
  private readonly api = inject(NexaPlatformCatalogApi);
  private readonly imagesApi = inject(NexaCatalogImagesApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private request: DetailRequest | null = null;
  private readonly objectUrls = new Map<string, string>();
  private readonly inFlight = new Set<string>();

  protected readonly detail = signal<Detail | null>(null);
  protected readonly busy = signal(true);
  protected readonly error = signal("");
  protected readonly skus =
    signal<CatalogCommandPage<SellableSkuSummary> | null>(null);
  protected readonly skusBusy = signal(false);
  protected readonly skusError = signal("");
  protected readonly gallery = signal<readonly CatalogGalleryImage[]>([]);
  protected readonly selectedIndex = signal(0);
  protected readonly galleryBusy = signal(false);
  protected readonly galleryError = signal("");
  protected readonly resolvedImages = signal<ReadonlyMap<string, string>>(
    new Map(),
  );
  protected readonly unavailableImages = signal<ReadonlySet<string>>(new Set());
  protected readonly statusLabel = catalogStatus;
  protected readonly storageLabel = catalogStorage;
  protected readonly selectedImage = computed(
    () => this.gallery()[this.selectedIndex()] ?? null,
  );
  protected readonly backQuery = {
    ...(this.route.snapshot.data["catalogSubject"] === "product"
      ? { view: "records" }
      : {}),
    ...this.route.snapshot.queryParams,
  };

  constructor() {
    this.destroyRef.onDestroy(() => this.releaseGallery());
    effect(() => {
      this.sessions.state();
      if (
        this.request &&
        !this.sessions.isSessionLeaseCurrent(this.request.lease)
      ) {
        this.request = null;
        this.reset();
        this.busy.set(false);
        this.error.set(
          "The active workspace changed. Return to the catalog to continue.",
        );
      }
    });
  }

  ngOnInit(): void {
    this.route.paramMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => void this.load(params.get("id") ?? ""));
  }

  protected retry(): void {
    void this.load(this.route.snapshot.paramMap.get("id") ?? "");
  }

  protected async loadSkus(page: number): Promise<void> {
    const request = this.request;
    if (
      !request ||
      this.detail()?.kind !== "family" ||
      this.skusBusy() ||
      !this.current(request)
    )
      return;
    this.skusBusy.set(true);
    this.skusError.set("");
    try {
      const response = await firstValueFrom(
        this.api
          .familySkus(request.id, page)
          .pipe(takeUntilDestroyed(this.destroyRef)),
      );
      if (this.current(request)) this.skus.set(response);
    } catch (failure) {
      if (!this.current(request)) return;
      if (
        failure instanceof NexaApiError &&
        ["forbidden", "not-found", "unauthenticated"].includes(failure.kind)
      ) {
        this.skus.set(null);
      }
      this.skusError.set("SKUs could not be loaded.");
    } finally {
      if (this.current(request)) this.skusBusy.set(false);
    }
  }

  protected async retryGallery(): Promise<void> {
    const request = this.request;
    const detail = this.detail();
    if (
      !request ||
      !detail ||
      detail.kind !== "family" ||
      !this.current(request) ||
      this.galleryBusy()
    )
      return;
    this.galleryBusy.set(true);
    this.galleryError.set("");
    try {
      const gallery = await firstValueFrom(
        this.imagesApi
          .listFamilyImages(request.id)
          .pipe(takeUntilDestroyed(this.destroyRef)),
      );
      if (!this.current(request)) return;
      const genuine = gallery.filter(
        (image) => image.requiresAuthorization || catalogAssetPath(image.url),
      );
      this.setGallery(
        genuine.length ? genuine : this.primaryPhoto(detail.entry.imagePath),
      );
    } catch (failure) {
      if (!this.current(request)) return;
      if (failure instanceof NexaApiError && failure.kind === "not-found") {
        this.setGallery(this.primaryPhoto(detail.entry.imagePath));
      } else {
        this.releaseGallery();
        this.galleryError.set("Additional photos could not be loaded.");
      }
    } finally {
      if (this.current(request)) this.galleryBusy.set(false);
    }
  }

  protected selectPhoto(index: number): void {
    const image = this.gallery()[index];
    if (!image) return;
    this.selectedIndex.set(index);
    if (image.requiresAuthorization) void this.fetchPhoto(image);
  }

  protected goToPhoto(offset: number): void {
    const size = this.gallery().length;
    if (size > 0)
      this.selectPhoto((this.selectedIndex() + offset + size) % size);
  }

  protected imageSource(image: CatalogGalleryImage): string | null {
    if (this.unavailableImages().has(image.id)) return null;
    return image.requiresAuthorization
      ? (this.resolvedImages().get(image.id) ?? null)
      : catalogAssetPath(image.url);
  }

  protected imageFailed(id: string): void {
    this.unavailableImages.update((value) => new Set([...value, id]));
  }

  protected retryPhoto(image: CatalogGalleryImage): void {
    const url = this.objectUrls.get(image.id);
    if (url) {
      URL.revokeObjectURL(url);
      this.objectUrls.delete(image.id);
      this.resolvedImages.set(new Map(this.objectUrls));
    }
    this.unavailableImages.update((value) => {
      const next = new Set(value);
      next.delete(image.id);
      return next;
    });
    void this.fetchPhoto(image);
  }

  private async fetchPhoto(image: CatalogGalleryImage): Promise<void> {
    const request = this.request;
    if (
      !request ||
      !this.current(request) ||
      this.objectUrls.has(image.id) ||
      this.inFlight.has(image.id) ||
      this.unavailableImages().has(image.id)
    )
      return;
    this.inFlight.add(image.id);
    try {
      const blob = await firstValueFrom(
        this.imagesApi
          .getImage(image)
          .pipe(takeUntilDestroyed(this.destroyRef)),
      );
      if (!this.current(request) || !this.gallery().includes(image)) return;
      const url = URL.createObjectURL(blob);
      this.objectUrls.set(image.id, url);
      this.resolvedImages.set(new Map(this.objectUrls));
    } catch {
      if (this.current(request) && this.gallery().includes(image))
        this.imageFailed(image.id);
    } finally {
      if (this.current(request) && this.gallery().includes(image))
        this.inFlight.delete(image.id);
    }
  }

  private async load(id: string): Promise<void> {
    this.reset();
    this.request = null;
    this.busy.set(false);
    const lease = this.sessions.captureSessionLease();
    if (!lease || !id) {
      this.error.set("This product is unavailable in the active workspace.");
      return;
    }
    const request = { lease, id };
    this.request = request;
    this.busy.set(true);
    try {
      let detail: Detail;
      if (this.route.snapshot.data["catalogSubject"] === "product") {
        detail = {
          kind: "product",
          entry: await firstValueFrom(
            this.api.detail(id).pipe(takeUntilDestroyed(this.destroyRef)),
          ),
        };
      } else {
        detail = {
          kind: "family",
          entry: await firstValueFrom(
            this.api.family(id).pipe(takeUntilDestroyed(this.destroyRef)),
          ),
        };
      }
      if (!this.current(request)) return;
      if (detail.entry.id !== id) throw new Error("Product identity mismatch");
      this.detail.set(detail);
      this.setGallery(this.primaryPhoto(detail.entry.imagePath));
      if (detail.kind === "family") {
        void this.retryGallery();
        void this.loadSkus(0);
      }
    } catch (failure) {
      if (this.current(request)) {
        this.error.set(
          failure instanceof NexaApiError &&
            ["forbidden", "not-found"].includes(failure.kind)
            ? "This product is unavailable in the active workspace."
            : "The product could not be loaded. Try again.",
        );
      }
    } finally {
      if (this.current(request)) this.busy.set(false);
    }
  }

  private setGallery(images: readonly CatalogGalleryImage[]): void {
    this.releaseGallery();
    this.gallery.set([
      ...new Map(images.map((image) => [image.id, image])).values(),
    ]);
    this.selectPhoto(0);
  }

  private primaryPhoto(path: string | null | undefined): CatalogGalleryImage[] {
    const url = catalogAssetPath(path);
    return url
      ? [{ id: "primary", url, altText: null, requiresAuthorization: false }]
      : [];
  }

  private reset(): void {
    this.releaseGallery();
    this.detail.set(null);
    this.error.set("");
    this.skus.set(null);
    this.skusBusy.set(false);
    this.skusError.set("");
    this.galleryError.set("");
    this.galleryBusy.set(false);
  }

  private releaseGallery(): void {
    for (const url of this.objectUrls.values()) URL.revokeObjectURL(url);
    this.objectUrls.clear();
    this.inFlight.clear();
    this.resolvedImages.set(new Map());
    this.unavailableImages.set(new Set());
    this.selectedIndex.set(0);
    this.gallery.set([]);
  }

  private current(request: DetailRequest): boolean {
    return (
      !this.destroyRef.destroyed &&
      this.request === request &&
      this.sessions.isSessionLeaseCurrent(request.lease)
    );
  }
}
