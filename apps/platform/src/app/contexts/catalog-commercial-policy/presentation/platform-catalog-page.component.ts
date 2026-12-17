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
import { FormsModule } from "@angular/forms";
import { DecimalPipe } from "@angular/common";
import { ActivatedRoute, Params, Router, RouterLink } from "@angular/router";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { firstValueFrom } from "rxjs";
import {
  NexaApiError,
  NexaPlatformCatalogApi,
  type CatalogCommandPage,
  type PlatformCatalogFamily,
  type PlatformCatalogPage,
  type PlatformCatalogTaxonomy,
  type PlatformCatalogTaxonomyPage,
} from "@nexa/api";
import {
  NexaButton,
  NexaLoadingSkeleton,
  NexaStatusChip,
  NexaSurface,
} from "nexa-ui";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";
import {
  catalogAssetPath,
  catalogStatus,
  catalogStorage,
} from "./platform-catalog-display";

type Browse = "products" | "records" | "brands" | "categories";
type Directory =
  | { kind: "products"; page: CatalogCommandPage<PlatformCatalogFamily> }
  | { kind: "records"; page: PlatformCatalogPage }
  | { kind: "brands" | "categories"; page: PlatformCatalogTaxonomyPage };

@Component({
  selector: "platform-catalog-page",
  imports: [
    FormsModule,
    DecimalPipe,
    RouterLink,
    NexaButton,
    NexaLoadingSkeleton,
    NexaStatusChip,
    NexaSurface,
  ],
  templateUrl: "./platform-catalog-page.component.html",
  styleUrl: "./platform-catalog-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformCatalogPageComponent implements OnInit {
  private readonly api = inject(NexaPlatformCatalogApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private lease: ReturnType<PlatformSessionStore["captureSessionLease"]> = null;
  private request = 0;
  private filtersRequest = 0;
  private filtersLoaded = false;

  protected readonly directory = signal<Directory | null>(null);
  protected readonly brandOptions = signal<readonly PlatformCatalogTaxonomy[]>(
    [],
  );
  protected readonly categoryOptions = signal<
    readonly PlatformCatalogTaxonomy[]
  >([]);
  protected readonly filterOptionsLoading = signal(false);
  protected readonly filterOptionsError = signal("");
  protected readonly imageFailures = signal<ReadonlySet<string>>(new Set());
  protected readonly productCards = computed(() => {
    const directory = this.directory();
    if (directory?.kind === "products") {
      return directory.page.items.map((family) => ({
        id: family.id,
        name: family.name,
        brand: family.brandName,
        category: family.categoryName,
        storage: family.storageFamily,
        status: family.status,
        image: catalogAssetPath(family.imagePath),
        route: "families",
        skuCount: family.skuCount,
        price: null,
      }));
    }
    if (directory?.kind === "records") {
      return directory.page.items.map((product) => ({
        id: product.id,
        name: product.name,
        brand: product.brandName,
        category: product.categoryName,
        storage: product.storageTemperature,
        status: product.status,
        image: catalogAssetPath(product.imagePath),
        route: "products",
        skuCount: null,
        price: product.currentPrice,
      }));
    }
    return [];
  });
  protected readonly committedFilters = signal<Params>({});
  protected readonly busy = signal(true);
  protected readonly error = signal("");
  protected readonly statusLabel = catalogStatus;
  protected readonly storageLabel = catalogStorage;
  protected kind: Browse = "products";
  protected search = "";
  protected status = "";
  protected brand = "";
  protected category = "";

  constructor() {
    effect(() => {
      const state = this.sessions.state();
      if (
        state.status === "authenticated" &&
        (!this.lease || this.sessions.isSessionLeaseCurrent(this.lease))
      )
        return;
      this.request++;
      this.filtersRequest++;
      this.lease = null;
      this.directory.set(null);
      this.brandOptions.set([]);
      this.categoryOptions.set([]);
      this.filtersLoaded = false;
      this.filterOptionsLoading.set(false);
      this.filterOptionsError.set("");
      this.imageFailures.set(new Set());
      this.error.set("");
      this.busy.set(false);
    });
  }

  ngOnInit(): void {
    this.route.queryParamMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((query) => {
        this.kind = browseKind(query.get("view"));
        this.search = query.get("search")?.slice(0, 140) ?? "";
        this.status =
          this.kind === "records"
            ? (query.get("status")?.slice(0, 24) ?? "")
            : "";
        this.brand = query.get("brand")?.slice(0, 140) ?? "";
        this.category = query.get("category")?.slice(0, 140) ?? "";
        const requested = Number(query.get("page") ?? "0");
        const page =
          Number.isSafeInteger(requested) &&
          requested > 0 &&
          requested <= 100000
            ? requested
            : 0;
        this.committedFilters.set(this.query(page));
        void this.fetch(page);
        if (this.kind === "products" || this.kind === "records")
          void this.loadFilterOptions();
      });
  }

  protected refresh(): void {
    this.filtersLoaded = false;
    if (this.kind === "products" || this.kind === "records")
      void this.loadFilterOptions();
    void this.fetch(
      this.directory()?.page.page ??
        Number(this.committedFilters()["page"] ?? 0),
    );
  }

  protected imageFailed(path: string): void {
    this.imageFailures.update((previous) => new Set([...previous, path]));
  }

  protected apply(page = 0): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: this.query(page),
    });
  }

  protected changeKind(kind: Browse): void {
    this.kind = kind;
    this.clearFilters();
  }

  protected chooseTaxonomy(
    item: PlatformCatalogTaxonomy,
    kind: "brands" | "categories",
  ): void {
    this.kind = "products";
    this.search = "";
    this.status = "";
    this.brand = kind === "brands" ? item.name : "";
    this.category = kind === "categories" ? item.name : "";
    this.apply();
  }

  protected clearFilters(): void {
    this.search = "";
    this.status = "";
    this.brand = "";
    this.category = "";
    this.apply();
  }

  private query(page: number): Params {
    const filters: Params = {};
    if (this.kind !== "products") filters["view"] = this.kind;
    if (this.search.trim()) filters["search"] = this.search.trim();
    if (this.kind === "products" || this.kind === "records") {
      if (this.brand) filters["brand"] = this.brand;
      if (this.category) filters["category"] = this.category;
    }
    if (this.kind === "records" && this.status) filters["status"] = this.status;
    if (page > 0) filters["page"] = page;
    return filters;
  }

  private async fetch(page: number): Promise<void> {
    const lease = this.sessions.captureSessionLease();
    if (!lease) {
      this.busy.set(false);
      return;
    }
    this.lease = lease;
    const version = ++this.request;
    const current = () =>
      !this.destroyRef.destroyed &&
      version === this.request &&
      this.sessions.isSessionLeaseCurrent(lease);
    const { kind, search, brand, category, status } = this;
    this.busy.set(true);
    this.directory.set(null);
    this.error.set("");
    this.imageFailures.set(new Set());
    try {
      let next: Directory;
      if (kind === "products") {
        next = {
          kind,
          page: await firstValueFrom(
            this.api.families(search.trim(), page, brand, category),
          ),
        };
      } else if (kind === "records") {
        next = {
          kind,
          page: await firstValueFrom(
            this.api.list(search, page, status, brand, category),
          ),
        };
      } else {
        next = {
          kind,
          page: await firstValueFrom(
            this.api.taxonomy(kind, search.trim(), page),
          ),
        };
      }
      if (current()) this.directory.set(next);
    } catch (failure) {
      if (current())
        this.error.set(
          failure instanceof NexaApiError && failure.kind === "forbidden"
            ? "Your membership cannot read this catalog."
            : "The catalog could not be loaded. Refresh to try again.",
        );
    } finally {
      if (current()) this.busy.set(false);
    }
  }

  private async loadFilterOptions(): Promise<void> {
    if (this.filtersLoaded || this.filterOptionsLoading()) return;
    const lease = this.sessions.captureSessionLease();
    if (!lease) return;
    const version = ++this.filtersRequest;
    const current = () =>
      !this.destroyRef.destroyed &&
      version === this.filtersRequest &&
      this.sessions.isSessionLeaseCurrent(lease);
    this.filterOptionsLoading.set(true);
    this.filterOptionsError.set("");
    try {
      const [categories, brands] = await Promise.all([
        this.listAllTaxonomy("categories", current),
        this.listAllTaxonomy("brands", current),
      ]);
      if (!current()) return;
      this.categoryOptions.set(
        categories.filter((option) => option.status === "ACTIVE"),
      );
      this.brandOptions.set(
        brands.filter((option) => option.status === "ACTIVE"),
      );
      this.filtersLoaded = true;
    } catch {
      if (current())
        this.filterOptionsError.set(
          "Brand and category filters are unavailable. Refresh to try again.",
        );
    } finally {
      if (current()) this.filterOptionsLoading.set(false);
    }
  }

  private async listAllTaxonomy(
    kind: "categories" | "brands",
    current: () => boolean,
  ): Promise<PlatformCatalogTaxonomy[]> {
    const values: PlatformCatalogTaxonomy[] = [];
    let page = 0;
    let total = 0;
    do {
      if (!current()) return [];
      const result = await firstValueFrom(this.api.taxonomy(kind, "", page));
      if (
        result.page !== page ||
        result.size < 1 ||
        result.total < result.items.length ||
        result.items.length > result.size
      ) {
        throw new Error("Catalog filter page is invalid");
      }
      if (page === 0) total = result.total;
      else if (result.total !== total)
        throw new Error("Catalog filter page changed");
      values.push(...result.items);
      if (values.length < total && result.items.length === 0)
        throw new Error("Catalog filter page is empty");
      page++;
    } while (values.length < total);
    const unique = [
      ...new Map(values.map((value) => [value.id, value])).values(),
    ];
    if (unique.length !== total)
      throw new Error("Catalog filter totals changed");
    return unique;
  }
}

function browseKind(value: string | null): Browse {
  return value === "records" || value === "brands" || value === "categories"
    ? value
    : "products";
}
