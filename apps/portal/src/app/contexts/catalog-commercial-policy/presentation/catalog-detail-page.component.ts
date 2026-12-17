import { DOCUMENT } from "@angular/common";
import { takeUntilDestroyed, toObservable } from "@angular/core/rxjs-interop";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  Injector,
  inject,
  OnInit,
  signal,
} from "@angular/core";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { NexaCatalogImagesApi, type CatalogGalleryImage } from "@nexa/api";
import {
  NexaButton,
  NexaNumericStepper,
  NexaStatusChip,
  NexaSurface,
  startForegroundRefresh,
} from "nexa-ui";
import { catchError, filter, from, map, of, take } from "rxjs";
import type { Subscription } from "rxjs";
import { PortalSessionStore, type PortalSessionLease } from "../../tenant-access-governance/application/public-api";
import { BuyerRequestSelectionStore } from "../../sales-commitment/application/public-api";
import type { BuyerCatalogItem } from "../application/public-api";
import { CatalogStore } from "../application/public-api";
import { catalogImageFraming } from "./catalog-image-framing";

interface GalleryScope {
  familyId: string;
  skuId: string;
}

@Component({
  selector: "portal-catalog-detail-page",
  standalone: true,
  imports: [NexaButton, NexaNumericStepper, NexaStatusChip, NexaSurface, RouterLink],
  templateUrl: "./catalog-detail-page.component.html",
  styleUrl: "./catalog-detail-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CatalogDetailPageComponent implements OnInit {
  protected readonly store = inject(CatalogStore);
  protected readonly requestSelection = inject(BuyerRequestSelectionStore);
  protected readonly route = inject(ActivatedRoute);
  protected readonly imageFraming = catalogImageFraming;
  protected readonly quantity = signal(1);
  protected readonly selectionError = signal("");
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly sessions = inject(PortalSessionStore);
  private readonly imagesApi = inject(NexaCatalogImagesApi);
  private polling?: Subscription;
  private readonly mediaScope = computed<GalleryScope | null>(() => {
    const detail = this.store.detail();
    const item = detail.kind === "loaded" ? detail.item : null;
    return item?.productFamilyId && item.sellableSkuId
      ? { familyId: item.productFamilyId, skuId: item.sellableSkuId }
      : null;
  }, { equal: (a, b) => a?.familyId === b?.familyId && a?.skuId === b?.skuId });
  private readonly galleryResult = signal<{
    scope: GalleryScope;
    lease: PortalSessionLease;
    rows: readonly CatalogGalleryImage[];
  } | null>(null);
  private readonly selectedMediaId = signal("");
  private readonly mediaSource = signal<{ image: CatalogGalleryImage; url: string } | null>(null);
  private readonly galleryAttempt = signal(0);
  protected readonly galleryError = signal(false);
  protected readonly mediaError = signal(false);
  protected readonly gallery = computed(() => {
    const result = this.galleryResult();
    return result && result.scope === this.mediaScope() && this.sessions.isSessionLeaseCurrent(result.lease)
      ? result.rows : [];
  });
  protected readonly selectedMedia = computed<CatalogGalleryImage | null>(() =>
    this.gallery().find(image => image.id === this.selectedMediaId()) ?? this.gallery()[0] ?? null,
  );
  protected readonly selectedImage = computed(() => {
    const selected = this.selectedMedia();
    if (!selected) {
      const primary = this.store.detail().item?.image;
      return primary ? { ...primary, altText: null } : null;
    }
    if (selected.requiresAuthorization) {
      const source = this.mediaSource();
      return source?.image === selected ? { url: source.url, fileName: "", altText: selected.altText } : null;
    }
    return { url: selected.url, fileName: selected.url.split("/").pop() ?? "", altText: selected.altText };
  });

  constructor() {
    effect(onCleanup => {
      const scope = this.mediaScope();
      const lease = this.sessions.captureSessionLease();
      this.galleryAttempt();
      this.galleryResult.set(null);
      this.selectedMediaId.set("");
      this.galleryError.set(false);
      if (!scope || !lease) return;
      const request = this.imagesApi.listFamilyImages(scope.familyId, scope.skuId).subscribe({
        next: rows => {
          if (!this.sessions.isSessionLeaseCurrent(lease)) return;
          if (!Array.isArray(rows)) {
            this.galleryError.set(true);
            return;
          }
          this.galleryResult.set({ scope, lease, rows: rows.filter(image =>
            image.requiresAuthorization ||
            (/^\/catalog-items\/[A-Za-z0-9][A-Za-z0-9._-]*\.(?:png|jpe?g|webp)$/i.test(image.url)
              && !image.url.includes(".."))) });
        },
        error: () => {
          if (this.sessions.isSessionLeaseCurrent(lease)) this.galleryError.set(true);
        },
      });
      onCleanup(() => request.unsubscribe());
    });
    effect(onCleanup => {
      const selected = this.selectedMedia();
      const lease = this.sessions.captureSessionLease();
      this.mediaSource.set(null);
      this.mediaError.set(false);
      if (!selected?.requiresAuthorization || !lease) return;
      let objectUrl: string | undefined;
      const request = this.imagesApi.getImage(selected).subscribe({
        next: blob => {
          if (!this.sessions.isSessionLeaseCurrent(lease)) return;
          objectUrl = URL.createObjectURL(blob);
          this.mediaSource.set({ image: selected, url: objectUrl });
        },
        error: () => {
          if (this.sessions.isSessionLeaseCurrent(lease)) this.mediaError.set(true);
        },
      });
      onCleanup(() => {
        request.unsubscribe();
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      });
    });
  }

  protected selectMedia(image: CatalogGalleryImage): void {
    this.selectedMediaId.set(image.id);
  }

  protected retryGallery(): void {
    this.galleryAttempt.update(attempt => attempt + 1);
  }

  protected addToRequest(item: BuyerCatalogItem): void {
    const result = this.requestSelection.add(item, this.quantity());
    this.selectionError.set(result === "line-limit" ? "Tu solicitud llegó al límite de productos."
      : result === "unavailable" || result === "no-session" ? "No se pudo agregar el producto." : "");
    if (result === "added" || result === "incremented") this.quantity.set(1);
  }

  ngOnInit(): void {
    this.route.paramMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const catalogItemId = params.get("catalogItemId");
        this.polling?.unsubscribe();
        this.quantity.set(1);
        this.selectionError.set("");
        if (!catalogItemId) return;
        void this.store.loadDetail(catalogItemId);
        this.startPolling(catalogItemId);
      });
  }

  private startPolling(catalogItemId: string): void {
    const lease = this.sessions.captureSessionLease();
    if (!lease) return;
    const stopWhen = toObservable(this.sessions.state, {
      injector: this.injector,
    }).pipe(
      filter(() => !this.sessions.isSessionLeaseCurrent(lease)),
      take(1),
    );
    this.polling = startForegroundRefresh({
      document: this.document,
      destroyRef: this.destroyRef,
      stopWhen,
      refresh: () => {
        if (
          !this.sessions.isSessionLeaseCurrent(lease) ||
          this.store.detail().kind === "loading"
        ) {
          return of(this.sessions.isSessionLeaseCurrent(lease));
        }
        return from(this.store.refreshDetail(catalogItemId)).pipe(
          map(() => this.sessions.isSessionLeaseCurrent(lease)),
          catchError(() => of(true)),
        );
      },
    });
  }
}
