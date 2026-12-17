import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  OnInit,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { DatePipe, DecimalPipe } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import { firstValueFrom } from "rxjs";
import {
  NexaApiError,
  NexaCommandRetryStore,
  NexaPlatformCatalogManagementApi,
  type CatalogCommandPage,
  type CreateBrandRequest,
  type CreateCategoryRequest,
  type CreateCatalogPromotionRequest,
  type CreateProductFamilyRequest,
  type CreateProductVariantRequest,
  type CreateSellableSkuRequest,
  type CreateSkuPriceRequest,
  type ManagedBrand,
  type ManagedCategory,
  type ManagedCatalogProduct,
  type ManagedCatalogPromotion,
  type RegisterCatalogProductRequest,
  type ProductFamilySummary,
  type ProductVariantSummary,
  type SellableSkuSummary,
  type SkuPrice,
  type PlatformCatalogTaxonomy,
} from "@nexa/api";
import { NexaButton, NexaSurface } from "nexa-ui";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
} from "../../tenant-access-governance/application/public-api";
import { catalogCommandRetryIdentity } from "../application/catalog-command-retry";
import { PlatformFamilyGalleryComponent } from "./platform-family-gallery.component";

type CatalogUnknownCreate =
  | { readonly resource: "family"; readonly code: string }
  | {
      readonly resource: "variant";
      readonly familyId: string;
      readonly code: string;
    }
  | {
      readonly resource: "sku";
      readonly familyId: string;
      readonly code: string;
    };

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

type TaxonomyEditor =
  | {
      readonly kind: "category";
      readonly value: ManagedCategory;
      readonly draft: Mutable<CreateCategoryRequest>;
    }
  | {
      readonly kind: "brand";
      readonly value: ManagedBrand;
      readonly draft: Mutable<CreateBrandRequest>;
    };

const emptyCategory = (): Mutable<CreateCategoryRequest> => ({
  parentId: null,
  slug: "",
  name: "",
  description: "",
});
const emptyBrand = (): Mutable<CreateBrandRequest> => ({
  slug: "",
  name: "",
  description: "",
});
const emptyProduct = (): Mutable<RegisterCatalogProductRequest> => ({
  catalogItemId: "", productCode: "", slug: "", name: "", description: "",
  categoryId: "", brandId: "", storageTemperature: "AMBIENT", presentation: "", unitOfMeasure: "",
});
const emptyPromotion = () => ({
  slug: "", name: "", discountValue: null as number | null, categoryId: "",
  startsAt: null as string | null, endsAt: null as string | null, minimumQuantity: 1 as number | null,
});
const emptyFamily = (): Mutable<CreateProductFamilyRequest> => ({
  code: "",
  name: "",
  description: "",
  categoryId: "",
  brandId: "",
  countryOfOrigin: "",
  manufacturerReference: "",
  supplierReference: "",
  storageFamily: "AMBIENT",
});
const emptyVariant = (): Mutable<CreateProductVariantRequest> => ({
  code: "",
  name: "",
  description: "",
});
const emptySku = (): Mutable<CreateSellableSkuRequest> => ({
  variantId: null,
  skuCode: "",
  gtin: "",
  presentation: "",
  packagingType: "",
  unitOfMeasure: "",
  netWeight: null,
  grossWeight: null,
  packQuantity: 1,
  temperatureMin: null,
  temperatureMax: null,
  shelfLifeDays: 0,
  minimumRemainingShelfLifeDays: 0,
  lotTrackingRequired: false,
  expiryTrackingRequired: false,
  taxCategory: "STANDARD",
});
const emptyPrice = (): Mutable<CreateSkuPriceRequest> => ({
  amount: 0,
  currency: "PEN",
  validFrom: null,
  validUntil: null,
  sourceCode: "",
  sourceDescription: "",
});

@Component({
  selector: "platform-catalog-management-page",
  standalone: true,
  imports: [DatePipe, DecimalPipe, FormsModule, NexaButton, NexaSurface, RouterLink, PlatformFamilyGalleryComponent],
  templateUrl: "./platform-catalog-management-page.component.html",
  styleUrl: "./platform-catalog-management-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformCatalogManagementPageComponent implements OnInit {
  private readonly api = inject(NexaPlatformCatalogManagementApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly retryStore = inject(NexaCommandRetryStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly familyFormSection = viewChild<ElementRef<HTMLElement>>("familyFormSection");
  private readonly familyWorkspace = viewChild<ElementRef<HTMLElement>>("familyWorkspace");
  private readonly skuSection = viewChild<ElementRef<HTMLElement>>("skuSection");
  private readonly photoSection = viewChild<ElementRef<HTMLElement>>("photoSection");
  private activeLease: PlatformSessionLease | null = null;

  protected readonly busy = signal(false);
  protected readonly error = signal("");
  protected readonly notice = signal("");
  protected readonly unknownCreate = signal<CatalogUnknownCreate | null>(null);
  protected readonly categoryLookups = signal<readonly PlatformCatalogTaxonomy[]>([]);
  protected readonly brandLookups = signal<readonly PlatformCatalogTaxonomy[]>([]);
  protected readonly activeCategoryLookups = computed(() =>
    this.categoryLookups().filter((category) => category.status === "ACTIVE"),
  );
  protected readonly activeBrandLookups = computed(() =>
    this.brandLookups().filter((brand) => brand.status === "ACTIVE"),
  );
  protected readonly categories = signal<readonly ManagedCategory[]>([]);
  protected readonly brands = signal<readonly ManagedBrand[]>([]);
  protected readonly categoryListPage = signal<{ page: number; size: number; total: number } | null>(null);
  protected readonly brandListPage = signal<{ page: number; size: number; total: number } | null>(null);
  protected readonly categoryPageIndex = signal(0);
  protected readonly brandPageIndex = signal(0);
  protected readonly families = signal<readonly ProductFamilySummary[]>([]);
  protected readonly familyListPage = signal<{ page: number; size: number; total: number } | null>(null);
  protected readonly familyPageIndex = signal(0);
  protected readonly variants = signal<readonly ProductVariantSummary[]>([]);
  protected readonly skus = signal<readonly SellableSkuSummary[]>([]);
  protected readonly prices = signal<readonly SkuPrice[]>([]);
  protected readonly selectedFamily = signal<ProductFamilySummary | null>(null);
  protected readonly selectedSku = signal<SellableSkuSummary | null>(null);
  protected readonly creatingFamily = signal(false);
  protected readonly taxonomyEditor = signal<TaxonomyEditor | null>(null);
  protected readonly products = signal<CatalogCommandPage<ManagedCatalogProduct> | null>(null);
  protected readonly promotions = signal<CatalogCommandPage<ManagedCatalogPromotion> | null>(null);

  protected productDraft = emptyProduct();
  protected promotionDraft = emptyPromotion();
  protected productSearch = "";
  protected categoryDraft: Mutable<CreateCategoryRequest> = emptyCategory();
  protected brandDraft: Mutable<CreateBrandRequest> = emptyBrand();
  protected familyDraft: Mutable<CreateProductFamilyRequest> = emptyFamily();
  protected variantDraft: Mutable<CreateProductVariantRequest> = emptyVariant();
  protected skuDraft: Mutable<CreateSellableSkuRequest> = emptySku();
  protected priceDraft: Mutable<CreateSkuPriceRequest> = emptyPrice();
  protected categoryLookupSearch = "";
  protected brandLookupSearch = "";
  protected familySearch = "";
  protected familyBrandSearch = "";
  protected familyCategorySearch = "";

  constructor() {
    effect(() => {
      const state = this.sessions.state();
      if (
        state.status !== "authenticated" ||
        (this.activeLease &&
          !this.sessions.isSessionLeaseCurrent(this.activeLease))
      ) {
        this.clearWorkspace();
      }
    });
  }

  ngOnInit(): void {
    void this.refresh();
  }

  protected get canManageTaxonomy(): boolean {
    return this.hasPermission("catalog.taxonomy.manage");
  }

  protected get canManageProducts(): boolean {
    return this.hasPermission("catalog.product.manage");
  }

  protected get canManagePrices(): boolean {
    return this.hasPermission("catalog.price.manage");
  }

  protected get canReadPromotions(): boolean {
    return this.hasPermission("catalog.promotion.read");
  }

  protected get canManagePromotions(): boolean {
    return this.canReadPromotions && this.hasPermission("catalog.promotion.manage");
  }

  protected async loadProducts(page = 0): Promise<void> {
    if (!this.canManageProducts) return;
    await this.run((current) => this.loadProductPage(current, page));
  }

  protected async loadPromotions(page = 0): Promise<void> {
    if (!this.canReadPromotions) return;
    await this.run((current) => this.loadPromotionPage(current, page));
  }

  protected async registerProduct(): Promise<void> {
    if (!this.canManageProducts) return;
    const draft = this.productDraft;
    const request: RegisterCatalogProductRequest = {
      ...draft,
      catalogItemId: draft.catalogItemId.trim(),
      productCode: draft.productCode.trim(),
      slug: draft.slug.trim(),
      name: draft.name.trim(),
      description: draft.description.trim(),
      presentation: draft.presentation.trim(),
      unitOfMeasure: draft.unitOfMeasure.trim(),
    };
    await this.run(async (current, lease) => {
      const retry = await catalogCommandRetryIdentity(
        this.retryStore, this.sessions, lease, "register-product", request.catalogItemId, request,
      );
      if (!current()) return;
      if (!retry) {
        this.error.set("Enter a catalog item ID to generate a scoped retry key.");
        return;
      }
      const created = await firstValueFrom(this.api.registerProduct(request, retry.key));
      if (!current()) return;
      this.retryStore.remove(retry.storageKey);
      this.productDraft = emptyProduct();
      this.productSearch = created.catalogItemId;
      this.notice.set(`Product ${created.name} was registered as a draft.`);
      await this.loadProductPage(current, 0);
    });
  }

  protected async createPromotion(): Promise<void> {
    if (!this.canManagePromotions) return;
    const draft = this.promotionDraft;
    if (draft.discountValue === null || draft.minimumQuantity === null) return;
    const request: CreateCatalogPromotionRequest = {
      slug: draft.slug.trim(), name: draft.name.trim(), discountType: "PERCENTAGE",
      discountValue: draft.discountValue, currency: null, startsAt: this.toInstant(draft.startsAt),
      endsAt: this.toInstant(draft.endsAt), minimumQuantity: draft.minimumQuantity,
      stackingPolicy: "EXCLUSIVE", priority: 0, categoryIds: [draft.categoryId],
    };
    await this.run(async (current, lease) => {
      const retry = await catalogCommandRetryIdentity(
        this.retryStore, this.sessions, lease, "create-promotion", request.slug, request,
      );
      if (!current()) return;
      if (!retry) {
        this.error.set("Enter a promotion slug to generate a scoped retry key.");
        return;
      }
      const created = await firstValueFrom(this.api.createPromotion(request, retry.key));
      if (!current()) return;
      this.retryStore.remove(retry.storageKey);
      this.promotionDraft = emptyPromotion();
      this.notice.set(`Promotion ${created.name} was created as a draft.`);
      await this.loadPromotionPage(current, 0);
    });
  }

  protected async transitionPromotion(
    promotion: ManagedCatalogPromotion,
    action: "activations" | "schedules" | "pauses" | "resumptions",
  ): Promise<void> {
    if (!this.canManagePromotions) return;
    await this.run(async (current) => {
      const updated = await firstValueFrom(this.api.changePromotionStatus(promotion.id, promotion.version, action));
      if (!current()) return;
      this.promotions.update((page) => page && {
        ...page, items: page.items.map((item) => item.id === updated.id ? updated : item),
      });
      this.notice.set(`Promotion ${updated.name}: ${updated.status.toLowerCase()}.`);
    });
  }

  private async loadProductPage(current: () => boolean, page: number): Promise<void> {
    const result = await firstValueFrom(this.api.products(this.productSearch, page));
    if (current()) this.products.set(result);
  }

  private async loadPromotionPage(current: () => boolean, page: number): Promise<void> {
    const result = await firstValueFrom(this.api.promotions(page));
    if (current()) this.promotions.set(result);
  }

  protected async refresh(): Promise<void> {
    await this.run(async (current) => {
      await Promise.all([
        this.refreshTaxonomyData(current),
        this.refreshFamilyList(current),
        this.refreshLookups(current),
        ...(this.canReadPromotions ? [this.loadPromotionPage(current, this.promotions()?.page ?? 0)] : []),
        ...(this.canManageProducts && this.products() ? [this.loadProductPage(current, this.products()?.page ?? 0)] : []),
      ]);
      if (current() && this.unknownCreate()) {
        await this.reconcileUnknownCreate(current);
      }
    });
  }

  protected async searchFamilies(): Promise<void> {
    this.familyPageIndex.set(0);
    await this.run((current) => this.refreshFamilyList(current));
  }

  protected async changeFamilyPage(offset: number): Promise<void> {
    const page = this.familyListPage();
    if (!page) return;
    const nextPage = page.page + offset;
    if (nextPage < 0 || nextPage * page.size >= page.total) return;
    this.familyPageIndex.set(nextPage);
    await this.run((current) => this.refreshFamilyList(current));
  }

  protected async searchLookups(kind: "categories" | "brands"): Promise<void> {
    if (kind === "categories") this.categoryPageIndex.set(0);
    else this.brandPageIndex.set(0);
    await this.run(async (current) => {
      await Promise.all([
        this.refreshLookups(current, kind),
        this.refreshTaxonomyData(current),
      ]);
    });
  }

  protected async changeTaxonomyPage(kind: "categories" | "brands", offset: number): Promise<void> {
    const page = kind === "categories" ? this.categoryListPage() : this.brandListPage();
    if (!page) return;
    const nextPage = page.page + offset;
    if (nextPage < 0 || nextPage * page.size >= page.total) return;
    if (kind === "categories") this.categoryPageIndex.set(nextPage);
    else this.brandPageIndex.set(nextPage);
    await this.run(async (current) => {
      await Promise.all([
        this.refreshTaxonomyData(current),
        this.refreshLookups(current, kind),
      ]);
    });
  }

  protected async createCategory(): Promise<void> {
    if (!this.canManageTaxonomy) return;
    const request = this.normalizeCategory(this.categoryDraft);
    await this.run(async (current, lease) => {
      const retry = await catalogCommandRetryIdentity(
        this.retryStore,
        this.sessions,
        lease,
        "create-category",
        "taxonomy",
        request,
      );
      if (!current()) return;
      if (!retry) {
        this.error.set("A scoped retry key is not available; no category was sent.");
        return;
      }
      const created = await firstValueFrom(
        this.api.createCategory(request, retry.key),
      );
      if (!current()) return;
      this.retryStore.remove(retry.storageKey);
      this.categoryDraft = emptyCategory();
      this.notice.set(`Category ${created.name} was created.`);
      await this.refreshTaxonomyData(current);
      if (!current()) return;
      await this.refreshLookups(current, "categories");
    });
  }

  protected async createBrand(): Promise<void> {
    if (!this.canManageTaxonomy) return;
    const request = this.normalizeBrand(this.brandDraft);
    await this.run(async (current, lease) => {
      const retry = await catalogCommandRetryIdentity(
        this.retryStore,
        this.sessions,
        lease,
        "create-brand",
        "taxonomy",
        request,
      );
      if (!current()) return;
      if (!retry) {
        this.error.set("A scoped retry key is not available; no brand was sent.");
        return;
      }
      const created = await firstValueFrom(this.api.createBrand(request, retry.key));
      if (!current()) return;
      this.retryStore.remove(retry.storageKey);
      this.brandDraft = emptyBrand();
      this.notice.set(`Brand ${created.name} was created.`);
      await this.refreshTaxonomyData(current);
      if (!current()) return;
      await this.refreshLookups(current, "brands");
    });
  }

  protected editCategory(value: ManagedCategory): void {
    if (!this.canManageTaxonomy) return;
    this.taxonomyEditor.set({
      kind: "category",
      value,
      draft: {
        parentId: value.parentId,
        slug: value.slug,
        name: value.name,
        description: value.description,
      },
    });
  }

  protected editBrand(value: ManagedBrand): void {
    if (!this.canManageTaxonomy) return;
    this.taxonomyEditor.set({
      kind: "brand",
      value,
      draft: {
        slug: value.slug,
        name: value.name,
        description: value.description,
      },
    });
  }

  protected cancelTaxonomyEdit(): void {
    this.taxonomyEditor.set(null);
    this.products.set(null);
    this.promotions.set(null);
    this.productDraft = emptyProduct();
    this.promotionDraft = emptyPromotion();
    this.productSearch = "";
  }

  protected async saveTaxonomyEdit(): Promise<void> {
    const editor = this.taxonomyEditor();
    if (!editor || !this.canManageTaxonomy) return;
    await this.run(async (current) => {
      if (editor.kind === "category") {
        await firstValueFrom(
          this.api.updateCategory(
            editor.value.id,
            editor.value.version,
            this.normalizeCategory(editor.draft),
          ),
        );
        if (!current()) return;
        this.notice.set(`Category ${editor.draft.name.trim()} was updated.`);
      } else {
        await firstValueFrom(
          this.api.updateBrand(
            editor.value.id,
            editor.value.version,
            this.normalizeBrand(editor.draft),
          ),
        );
        if (!current()) return;
        this.notice.set(`Brand ${editor.draft.name.trim()} was updated.`);
      }
      this.taxonomyEditor.set(null);
      await this.refreshTaxonomyData(current);
      if (!current()) return;
      await this.refreshLookups(current);
    });
  }

  protected async toggleCategory(value: ManagedCategory): Promise<void> {
    if (!this.canManageTaxonomy) return;
    const status = value.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    await this.run(async (current) => {
      const updated = await firstValueFrom(
        this.api.changeCategoryStatus(value.id, value.version, status),
      );
      if (!current()) return;
      this.notice.set(`Category ${updated.name} is ${updated.status.toLowerCase()}.`);
      await this.refreshTaxonomyData(current);
      if (!current()) return;
      await this.refreshLookups(current, "categories");
    });
  }

  protected async toggleBrand(value: ManagedBrand): Promise<void> {
    if (!this.canManageTaxonomy) return;
    const status = value.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    await this.run(async (current) => {
      const updated = await firstValueFrom(
        this.api.changeBrandStatus(value.id, value.version, status),
      );
      if (!current()) return;
      this.notice.set(`Brand ${updated.name} is ${updated.status.toLowerCase()}.`);
      await this.refreshTaxonomyData(current);
      if (!current()) return;
      await this.refreshLookups(current, "brands");
    });
  }

  protected async createFamily(): Promise<void> {
    if (
      !this.canManageProducts ||
      this.unknownCreate()?.resource === "family"
    )
      return;
    const request = this.normalizeFamily(this.familyDraft);
    await this.run(async (current) => {
      let created: ProductFamilySummary;
      try {
        created = await firstValueFrom(this.api.createFamily(request));
      } catch (cause: unknown) {
        if (current() && this.isAmbiguous(cause)) {
          this.unknownCreate.set({ resource: "family", code: request.code });
          this.error.set(
            `The result for family ${request.code} is uncertain. Creation is blocked while the server list is checked.`,
          );
          await this.reconcileUnknownCreate(current);
          return;
        }
        throw cause;
      }
      if (!current()) return;
      this.familyDraft = emptyFamily();
      this.creatingFamily.set(false);
      this.beginFamily(created);
      this.upsertFamily(created);
      this.notice.set(`Guardaste ${created.name}. Ya puedes añadir un SKU y sus fotos.`);
      this.focusAfterRender(this.familyWorkspace);
      await Promise.all([
        this.refreshFamilyList(current),
        this.loadFamilyChildren(created, current),
      ]);
    });
  }

  protected async toggleFamily(value: ProductFamilySummary): Promise<void> {
    if (!this.canManageProducts) return;
    const status = value.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    await this.run(async (current) => {
      const updated = await firstValueFrom(
        this.api.changeFamilyStatus(value.id, value.version, status),
      );
      if (!current()) return;
      this.upsertFamily(updated);
      this.notice.set(`Family ${updated.code} is ${updated.status.toLowerCase()}.`);
      if (this.selectedFamily()?.id === updated.id) {
        this.selectedFamily.set(updated);
      }
    });
  }

  protected async selectFamily(value: ProductFamilySummary): Promise<void> {
    await this.run(async (current) => {
      this.beginFamily(value);
      this.focusAfterRender(this.familyWorkspace);
      await this.loadFamilyChildren(value, current);
    });
  }

  protected openFamilyCreation(): void {
    if (!this.canManageProducts) return;
    this.creatingFamily.set(true);
    this.focusAfterRender(this.familyFormSection);
  }

  protected focusFamilyPart(part: "sku" | "photos"): void {
    this.focusAfterRender(part === "sku" ? this.skuSection : this.photoSection);
  }

  private focusAfterRender(section: () => ElementRef<HTMLElement> | undefined): void {
    afterNextRender({
      write: () => section()?.nativeElement.focus(),
    }, { injector: this.injector });
  }

  private beginFamily(family: ProductFamilySummary): void {
    if (this.selectedFamily()?.id === family.id) return;
    this.selectedFamily.set(family);
    this.selectedSku.set(null);
    this.variants.set([]);
    this.skus.set([]);
    this.prices.set([]);
    this.variantDraft = emptyVariant();
    this.skuDraft = emptySku();
    this.priceDraft = emptyPrice();
  }

  protected async createVariant(): Promise<void> {
    const family = this.selectedFamily();
    if (
      !family ||
      !this.canManageProducts ||
      this.unknownCreate()?.resource === "variant"
    )
      return;
    const request = this.normalizeVariant(this.variantDraft);
    await this.run(async (current, lease) => {
      const retry = await catalogCommandRetryIdentity(
        this.retryStore,
        this.sessions,
        lease,
        "create-variant",
        family.id,
        request,
      );
      if (!current()) return;
      if (!retry) {
        this.error.set("A scoped retry key is not available; no variant was sent.");
        return;
      }
      try {
        const created = await firstValueFrom(
          this.api.createVariant(family.id, request, retry.key),
        );
        if (!current()) return;
        this.retryStore.remove(retry.storageKey);
        this.variantDraft = emptyVariant();
        this.notice.set(`Variant ${created.code} was created for ${family.code}.`);
        await this.refreshFamilyChildren(current, "variants");
      } catch (cause: unknown) {
        if (current() && this.isAmbiguous(cause)) {
          this.unknownCreate.set({
            resource: "variant",
            familyId: family.id,
            code: request.code,
          });
          this.error.set(
            `The result for variant ${request.code} is uncertain. Creation is blocked while the server list is checked.`,
          );
          await this.reconcileUnknownCreate(current);
          return;
        }
        throw cause;
      }
    });
  }

  protected async createSku(): Promise<void> {
    const family = this.selectedFamily();
    if (
      !family ||
      !this.canManageProducts ||
      this.unknownCreate()?.resource === "sku"
    )
      return;
    const request = this.normalizeSku(this.skuDraft);
    await this.run(async (current) => {
      let created: SellableSkuSummary;
      try {
        created = await firstValueFrom(
          this.api.createSku(family.id, request),
        );
      } catch (cause: unknown) {
        if (current() && this.isAmbiguous(cause)) {
          this.unknownCreate.set({
            resource: "sku",
            familyId: family.id,
            code: request.skuCode,
          });
          this.error.set(
            `The result for SKU ${request.skuCode} is uncertain. Creation is blocked while the server list is checked.`,
          );
          await this.reconcileUnknownCreate(current);
          return;
        }
        throw cause;
      }
      if (!current()) return;
      this.skuDraft = emptySku();
      this.selectedSku.set(created);
      this.prices.set([]);
      this.skus.update((items) => [created, ...items.filter((item) => item.id !== created.id)]);
      this.notice.set(`SKU ${created.skuCode} guardado. Puedes añadir fotos o definir el precio.`);
      await Promise.all([
        this.refreshFamilyChildren(current, "skus"),
        this.refreshPrices(created.id, current),
      ]);
    });
  }

  protected async toggleSku(value: SellableSkuSummary): Promise<void> {
    if (!this.canManageProducts) return;
    const status = value.status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    await this.run(async (current) => {
      const updated = await firstValueFrom(
        this.api.changeSkuStatus(value.id, value.version, status),
      );
      if (!current()) return;
      this.skus.update((items) =>
        items.map((item) => (item.id === updated.id ? updated : item)),
      );
      if (this.selectedSku()?.id === updated.id) this.selectedSku.set(updated);
      this.notice.set(`SKU ${updated.skuCode} is ${updated.status.toLowerCase()}.`);
    });
  }

  protected async selectSku(value: SellableSkuSummary): Promise<void> {
    this.selectedSku.set(value);
    await this.run((current) => this.refreshPrices(value.id, current));
  }

  protected async createPrice(): Promise<void> {
    const sku = this.selectedSku();
    if (!sku || !this.canManagePrices) return;
    const request = this.normalizePrice(this.priceDraft);
    await this.run(async (current, lease) => {
      const retry = await catalogCommandRetryIdentity(
        this.retryStore,
        this.sessions,
        lease,
        "create-price",
        sku.id,
        request,
      );
      if (!current()) return;
      if (!retry) {
        this.error.set("A scoped retry key is not available; no price was sent.");
        return;
      }
      const created = await firstValueFrom(
        this.api.createPrice(sku.id, request, retry.key),
      );
      if (!current()) return;
      this.retryStore.remove(retry.storageKey);
      this.priceDraft = emptyPrice();
      this.notice.set(`A ${created.currency} price was added to ${sku.skuCode}.`);
      await this.refreshPrices(sku.id, current);
    });
  }

  protected async checkUnknownCreate(): Promise<void> {
    await this.run((current) => this.reconcileUnknownCreate(current));
  }

  protected async retryUnknownVariant(): Promise<void> {
    const unknown = this.unknownCreate();
    if (
      !unknown ||
      unknown.resource !== "variant" ||
      this.variantDraft.code.trim() !== unknown.code ||
      !this.canManageProducts
    )
      return;
    const request = this.normalizeVariant(this.variantDraft);
    await this.run(async (current, lease) => {
      const retry = await catalogCommandRetryIdentity(
        this.retryStore,
        this.sessions,
        lease,
        "create-variant",
        unknown.familyId,
        request,
      );
      if (!current()) return;
      if (!retry) {
        this.error.set("A scoped retry key is not available; no variant was sent.");
        return;
      }
      try {
        const created = await firstValueFrom(
          this.api.createVariant(unknown.familyId, request, retry.key),
        );
        if (!current()) return;
        this.retryStore.remove(retry.storageKey);
        this.unknownCreate.set(null);
        this.variantDraft = emptyVariant();
        this.notice.set(`Variant ${created.code} is present for its family.`);
        await this.refreshFamilyChildren(current, "variants");
      } catch (cause: unknown) {
        if (current() && this.isAmbiguous(cause)) {
          this.error.set(
            `The variant result is still uncertain. Check the server list before retrying this same command.`,
          );
          await this.reconcileUnknownCreate(current);
          return;
        }
        throw cause;
      }
    });
  }

  protected closeNotice(): void {
    this.notice.set("");
  }

  private async run(
    action: (
      current: () => boolean,
      lease: PlatformSessionLease,
    ) => Promise<void>,
  ): Promise<void> {
    const lease = this.sessions.captureSessionLease();
    if (!lease || this.busy()) return;
    this.activeLease = lease;
    const current = () =>
      !this.destroyRef.destroyed && this.sessions.isSessionLeaseCurrent(lease);
    this.busy.set(true);
    this.error.set("");
    this.notice.set("");
    try {
      await action(current, lease);
    } catch (cause: unknown) {
      if (current()) this.error.set(this.messageFor(cause));
    } finally {
      if (current()) this.busy.set(false);
    }
  }

  private async refreshTaxonomyData(current: () => boolean): Promise<void> {
    const [categories, brands] = await Promise.all([
      firstValueFrom(this.api.categories(this.categoryLookupSearch.trim(), this.categoryPageIndex())),
      firstValueFrom(this.api.brands(this.brandLookupSearch.trim(), this.brandPageIndex())),
    ]);
    if (!current()) return;
    this.categories.set(categories.items);
    this.brands.set(brands.items);
    this.categoryListPage.set({ page: categories.page, size: categories.size, total: categories.total });
    this.brandListPage.set({ page: brands.page, size: brands.size, total: brands.total });
  }

  private async refreshLookups(
    current: () => boolean,
    kind?: "categories" | "brands",
  ): Promise<void> {
    const categoriesPromise =
      !kind || kind === "categories"
        ? this.listAllTaxonomy("categories", current)
        : null;
    const brandsPromise =
      !kind || kind === "brands"
        ? this.listAllTaxonomy("brands", current)
        : null;
    const [categories, brands] = await Promise.all([
      categoriesPromise,
      brandsPromise,
    ]);
    if (!current()) return;
    if (categories) this.categoryLookups.set(categories);
    if (brands) this.brandLookups.set(brands);
  }

  private async listAllTaxonomy(
    kind: "categories" | "brands",
    current: () => boolean,
  ): Promise<PlatformCatalogTaxonomy[]> {
    const options: PlatformCatalogTaxonomy[] = [];
    let page = 0;
    let total = 0;
    do {
      if (!current()) return [];
      const result = await firstValueFrom(
        kind === "categories"
          ? this.api.categories("", page)
          : this.api.brands("", page),
      );
      if (!current()) return [];
      if (
        result.page !== page ||
        !Number.isSafeInteger(result.size) ||
        result.size < 1 ||
        !Number.isSafeInteger(result.total) ||
        result.total < result.items.length ||
        result.items.length > result.size
      ) {
        throw new NexaApiError("unknown", null, null);
      }
      if (page === 0) total = result.total;
      else if (result.total !== total) throw new NexaApiError("unknown", null, null);
      options.push(...result.items);
      if (options.length < total && result.items.length === 0) {
        throw new NexaApiError("unknown", null, null);
      }
      page += 1;
    } while (options.length < total);

    const unique = [...new Map(options.map((option) => [option.id, option])).values()];
    if (unique.length !== total) throw new NexaApiError("unknown", null, null);
    return unique;
  }

  private async refreshFamilyList(current: () => boolean): Promise<void> {
    const page = await firstValueFrom(
      this.api.families(
        this.familySearch.trim(),
        this.familyPageIndex(),
        this.familyBrandSearch.trim(),
        this.familyCategorySearch.trim(),
      ),
    );
    if (!current()) return;
    this.families.set(page.items);
    this.familyListPage.set({ page: page.page, size: page.size, total: page.total });
    const selected = this.selectedFamily();
    if (selected) {
      const refreshed = page.items.find((item) => item.id === selected.id);
      if (refreshed) this.selectedFamily.set(refreshed);
    }
  }

  private async loadFamilyChildren(
    family: ProductFamilySummary,
    current: () => boolean,
  ): Promise<void> {
    const [variants, skus] = await Promise.all([
      firstValueFrom(this.api.variants(family.id)),
      firstValueFrom(this.api.skus(family.id)),
    ]);
    if (!current()) return;
    this.variants.set(variants.items);
    this.skus.set(skus.items);
  }

  private async refreshFamilyChildren(
    current: () => boolean,
    only?: "variants" | "skus",
  ): Promise<void> {
    const family = this.selectedFamily();
    if (!family) return;
    const variantsPromise =
      !only || only === "variants"
        ? firstValueFrom(this.api.variants(family.id))
        : null;
    const skusPromise =
      !only || only === "skus"
        ? firstValueFrom(this.api.skus(family.id))
        : null;
    const [variants, skus] = await Promise.all([variantsPromise, skusPromise]);
    if (!current()) return;
    if (variants) this.variants.set(variants.items);
    if (skus) this.skus.set(skus.items);
  }

  private async refreshPrices(
    skuId: string,
    current: () => boolean,
  ): Promise<void> {
    const prices = await firstValueFrom(this.api.prices(skuId));
    if (!current()) return;
    if (this.selectedSku()?.id === skuId) this.prices.set(prices);
  }

  private async reconcileUnknownCreate(
    current: () => boolean,
  ): Promise<void> {
    const unknown = this.unknownCreate();
    if (!unknown) return;
    try {
      if (unknown.resource === "family") {
        const page = await firstValueFrom(this.api.families(unknown.code, 0));
        if (!current()) return;
        const match = page.items.find((item) => item.code === unknown.code);
        if (match) {
          this.unknownCreate.set(null);
          this.creatingFamily.set(false);
          this.beginFamily(match);
          this.familyDraft = emptyFamily();
          this.notice.set(
            `Family ${unknown.code} is present in the server list and selected for review.`,
          );
          this.error.set("");
          this.focusAfterRender(this.familyWorkspace);
          await this.loadFamilyChildren(match, current);
          return;
        }
      } else if (unknown.resource === "variant") {
        const page = await firstValueFrom(
          this.api.variants(unknown.familyId, unknown.code, 0),
        );
        if (!current()) return;
        const match = page.items.find((item) => item.code === unknown.code);
        if (match) {
          this.unknownCreate.set(null);
          this.variantDraft = emptyVariant();
          this.notice.set(
            `Variant ${unknown.code} is present in the server list for this family.`,
          );
          this.error.set("");
          this.variants.set(page.items);
          return;
        }
        if (current()) {
          this.error.set(
            `No matching variant appeared yet. Retry the unchanged command to reuse its idempotency key.`,
          );
        }
        return;
      } else {
        const page = await firstValueFrom(
          this.api.skus(unknown.familyId, unknown.code, 0),
        );
        if (!current()) return;
        const match = page.items.find((item) => item.skuCode === unknown.code);
        if (match) {
          this.unknownCreate.set(null);
          this.notice.set(
            `SKU ${unknown.code} is present in the server list and selected for review.`,
          );
          this.error.set("");
          if (this.selectedFamily()?.id === unknown.familyId) {
            this.skuDraft = emptySku();
            this.selectedSku.set(match);
            this.skus.set(page.items);
            await this.refreshPrices(match.id, current);
          }
          return;
        }
      }
      if (current()) {
        this.error.set(
          `No matching ${unknown.resource} appeared in the server list. Creation stays blocked; check again before deciding what to do.`,
        );
      }
    } catch {
      if (current()) {
        this.error.set(
          `The ${unknown.resource} result is uncertain and its server list could not be read. Creation stays blocked.`,
        );
      }
    }
  }

  private normalizeCategory(value: CreateCategoryRequest): CreateCategoryRequest {
    return {
      parentId: value.parentId || null,
      slug: value.slug.trim(),
      name: value.name.trim(),
      description: this.nullable(value.description),
    };
  }

  private normalizeBrand(value: CreateBrandRequest): CreateBrandRequest {
    return {
      slug: value.slug.trim(),
      name: value.name.trim(),
      description: this.nullable(value.description),
    };
  }

  private normalizeFamily(value: CreateProductFamilyRequest): CreateProductFamilyRequest {
    return {
      ...value,
      code: value.code.trim(),
      name: value.name.trim(),
      description: this.nullable(value.description),
      countryOfOrigin: this.nullable(value.countryOfOrigin)?.toUpperCase() ?? null,
      manufacturerReference: this.nullable(value.manufacturerReference),
      supplierReference: this.nullable(value.supplierReference),
    };
  }

  private normalizeVariant(value: CreateProductVariantRequest): CreateProductVariantRequest {
    return {
      code: value.code.trim(),
      name: value.name.trim(),
      description: this.nullable(value.description),
    };
  }

  private normalizeSku(value: CreateSellableSkuRequest): CreateSellableSkuRequest {
    return {
      ...value,
      variantId: value.variantId || null,
      skuCode: value.skuCode.trim(),
      gtin: this.nullable(value.gtin),
      presentation: this.nullable(value.presentation),
      packagingType: this.nullable(value.packagingType),
      unitOfMeasure: this.nullable(value.unitOfMeasure),
      taxCategory: this.nullable(value.taxCategory)?.toUpperCase() ?? null,
    };
  }

  private normalizePrice(value: CreateSkuPriceRequest): CreateSkuPriceRequest {
    return {
      ...value,
      currency: value.currency.trim().toUpperCase(),
      validFrom: this.toInstant(value.validFrom),
      validUntil: this.toInstant(value.validUntil),
      sourceCode: this.nullable(value.sourceCode),
      sourceDescription: this.nullable(value.sourceDescription),
    };
  }

  private nullable(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
  }

  private toInstant(value: string | null): string | null {
    if (!value) return null;
    const instant = new Date(value);
    return Number.isNaN(instant.getTime()) ? value : instant.toISOString();
  }

  private upsertFamily(value: ProductFamilySummary): void {
    this.families.update((items) =>
      items.map((item) => (item.id === value.id ? value : item)),
    );
  }

  private hasPermission(permission: string): boolean {
    const state = this.sessions.state();
    return (
      state.status === "authenticated" &&
      state.session.surface === "PLATFORM" &&
      state.session.membership?.permissions?.includes(permission) === true
    );
  }

  private isAmbiguous(cause: unknown): boolean {
    return (
      cause instanceof NexaApiError &&
      ["network", "timeout", "server", "unknown"].includes(cause.kind)
    );
  }

  private messageFor(cause: unknown): string {
    if (!(cause instanceof NexaApiError)) {
      return "Catalog command could not be completed. Refresh the records and try again.";
    }
    switch (cause.kind) {
      case "forbidden":
        return "The server denied this catalog command. Check your membership permission.";
      case "validation":
        return "The server rejected the values. Review the fields and try again.";
      case "conflict":
      case "precondition":
        return "The record changed on the server. Refresh it before trying again.";
      case "network":
      case "timeout":
      case "server":
        return "The server result may be incomplete. Refresh the records before repeating this command.";
      default:
        return "Catalog command could not be completed. Refresh the records and try again.";
    }
  }

  private clearWorkspace(): void {
    this.categories.set([]);
    this.brands.set([]);
    this.categoryListPage.set(null);
    this.brandListPage.set(null);
    this.categoryPageIndex.set(0);
    this.brandPageIndex.set(0);
    this.categoryLookups.set([]);
    this.brandLookups.set([]);
    this.families.set([]);
    this.familyListPage.set(null);
    this.familyPageIndex.set(0);
    this.variants.set([]);
    this.skus.set([]);
    this.prices.set([]);
    this.products.set(null);
    this.promotions.set(null);
    this.selectedFamily.set(null);
    this.selectedSku.set(null);
    this.creatingFamily.set(false);
    this.productDraft = emptyProduct();
    this.promotionDraft = emptyPromotion();
    this.categoryDraft = emptyCategory();
    this.brandDraft = emptyBrand();
    this.familyDraft = emptyFamily();
    this.variantDraft = emptyVariant();
    this.skuDraft = emptySku();
    this.priceDraft = emptyPrice();
    this.productSearch = "";
    this.familySearch = "";
    this.familyCategorySearch = "";
    this.familyBrandSearch = "";
    this.categoryLookupSearch = "";
    this.brandLookupSearch = "";
    this.taxonomyEditor.set(null);
    this.unknownCreate.set(null);
    this.error.set("");
    this.notice.set("");
    this.busy.set(false);
    this.activeLease = null;
  }
}
