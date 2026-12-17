import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { NexaCatalogImagesApi, NexaCommandRetryStore, NexaPlatformCatalogManagementApi } from "@nexa/api";
import { of } from "rxjs";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";
import { PlatformCatalogManagementPageComponent } from "./platform-catalog-management-page.component";

describe("PlatformCatalogManagementPageComponent", () => {
  it("loads all pages of active brand and category references for family selectors", async () => {
    const lease = { epoch: 1, scope: { userId: "user-1", tenantId: "tenant-1", workspaceId: "workspace-1", membershipId: "member-1", surface: "PLATFORM" } };
    const session = {
      state: signal({
        status: "authenticated",
        session: {
          surface: "PLATFORM",
          user: { userId: "user-1" },
          tenant: { tenantId: "tenant-1" },
          workspace: { workspaceId: "workspace-1" },
          membership: {
            membershipId: "member-1",
            permissions: ["catalog.read", "catalog.taxonomy.manage", "catalog.product.manage", "catalog.price.manage"],
          },
        },
      }),
      captureSessionLease: vi.fn(() => lease),
      isSessionLeaseCurrent: vi.fn(() => true),
    };
    const optionPages = {
      categories: [
        { id: "category-1", name: "Grocery", description: null, status: "ACTIVE" },
        { id: "category-2", name: "Produce", description: null, status: "ACTIVE" },
        { id: "category-3", name: "Inactive category", description: null, status: "INACTIVE" },
      ],
      brands: [
        { id: "brand-1", name: "Northwind", description: null, status: "ACTIVE" },
        { id: "brand-2", name: "Harbor Foods", description: null, status: "ACTIVE" },
        { id: "brand-3", name: "Inactive brand", description: null, status: "INACTIVE" },
      ],
    } as const;
    const pageFor = (items: readonly unknown[], page: number) => ({
      items: items.slice(page * 2, page * 2 + 2),
      page,
      size: 2,
      total: items.length,
    });
    const managementApi = {
      categories: vi.fn((_search = "", page = 0) => of(pageFor(optionPages.categories, page))),
      brands: vi.fn((_search = "", page = 0) => of(pageFor(optionPages.brands, page))),
      families: vi.fn(() => of({ items: [], page: 0, size: 25, total: 0 })),
    };

    TestBed.configureTestingModule({
      imports: [PlatformCatalogManagementPageComponent],
      providers: [
        provideRouter([]),
        { provide: PlatformSessionStore, useValue: session },
        { provide: NexaPlatformCatalogManagementApi, useValue: managementApi },
        { provide: NexaCommandRetryStore, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(PlatformCatalogManagementPageComponent);
    fixture.detectChanges();

    await vi.waitFor(() => {
      expect(managementApi.categories).toHaveBeenCalledWith("", 1);
      expect(managementApi.brands).toHaveBeenCalledWith("", 1);
    });
    fixture.detectChanges();

    const brandFilter = fixture.nativeElement.querySelector('select[name="familyBrandSearch"]') as HTMLSelectElement;
    const categoryFilter = fixture.nativeElement.querySelector('select[name="familyCategorySearch"]') as HTMLSelectElement;
    expect([...brandFilter.options].map((option) => option.textContent?.trim())).toEqual([
      "All brands",
      "Northwind",
      "Harbor Foods",
    ]);
    expect([...categoryFilter.options].map((option) => option.textContent?.trim())).toEqual([
      "All categories",
      "Grocery",
      "Produce",
    ]);
  });

  it.each(["COMPANY_OWNER", "BUSINESS_OPERATIONS_MANAGER"])("leads %s from a saved product to its scoped SKU and gallery", async (role) => {
    const lease = { epoch: 1, scope: { tenantId: "tenant-1" } };
    const family = {
      id: "family-1", code: "P-001", name: "Pimientos rostizados", brandName: "Mercado Norte",
      categoryName: "Conservas", storageFamily: "AMBIENT", status: "DRAFT", skuCount: 0,
    };
    const variant = { id: "variant-1", code: "F-350", name: "Frasco 350 g", skuCount: 0, status: "ACTIVE" };
    const sku = {
      id: "sku-1", skuCode: "P-350", familyId: family.id, variantId: variant.id, variantName: variant.name,
      presentation: "Frasco", unitOfMeasure: "UNIT", packQuantity: 1, status: "DRAFT", currentPrice: null,
    };
    const page = <T>(items: readonly T[]) => ({ items, page: 0, size: 25, total: items.length });
    const api = {
      categories: vi.fn(() => of(page([{ id: "category-1", name: "Conservas", status: "ACTIVE" }]))),
      brands: vi.fn(() => of(page([{ id: "brand-1", name: "Mercado Norte", status: "ACTIVE" }]))),
      families: vi.fn(() => of(page([family]))),
      createFamily: vi.fn(() => of(family)),
      variants: vi.fn(() => of(page([variant]))),
      skus: vi.fn(() => of(page([sku]))),
      createSku: vi.fn(() => of(sku)),
      prices: vi.fn(() => of([])),
    };
    const galleryApi = { listFamilyImages: vi.fn(() => of([])) };
    TestBed.configureTestingModule({
      imports: [PlatformCatalogManagementPageComponent],
      providers: [
        provideRouter([]),
        { provide: PlatformSessionStore, useValue: {
          state: signal({
            status: "authenticated",
            session: {
              surface: "PLATFORM",
              membership: { roles: [role], permissions: ["catalog.read", "catalog.product.manage"] },
            },
          }),
          captureSessionLease: () => lease,
          isSessionLeaseCurrent: (current: object) => current === lease,
        } },
        { provide: NexaPlatformCatalogManagementApi, useValue: api },
        { provide: NexaCatalogImagesApi, useValue: galleryApi },
        { provide: NexaCommandRetryStore, useValue: {} },
      ],
    });
    const fixture = TestBed.createComponent(PlatformCatalogManagementPageComponent);
    const element = fixture.nativeElement as HTMLElement;
    const render = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const click = async (label: string) => {
      const find = () => [...element.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(find()?.disabled).toBe(false);
      });
      find()!.click();
    };
    const fill = (name: string, value: string) => {
      const field = element.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
      field.value = value;
      field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input"));
    };
    await render();
    await click("Nuevo producto");
    await render();
    fill("familyName", family.name);
    fill("familyCode", family.code);
    fill("familyBrand", "brand-1");
    fill("familyCategory", "category-1");
    await render();
    await click("Guardar y continuar");
    await render();

    expect(api.createFamily).toHaveBeenCalledWith(expect.objectContaining({
      code: family.code, name: family.name, brandId: "brand-1", categoryId: "category-1",
    }));
    expect(element.querySelector("#family-workspace-title")?.textContent).toBe(family.name);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(galleryApi.listFamilyImages).toHaveBeenCalledWith(family.id);
      expect(element.querySelector('select[name="skuVariant"]')).not.toBeNull();
    });
    fill("skuCode", sku.skuCode);
    const variants = element.querySelector<HTMLSelectElement>('select[name="skuVariant"]')!;
    variants.selectedIndex = 1;
    variants.dispatchEvent(new Event("change"));
    await render();
    await click("Guardar SKU");
    await render();

    expect(api.createSku).toHaveBeenCalledWith(family.id, expect.objectContaining({ skuCode: sku.skuCode, variantId: variant.id }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain("SKU P-350 guardado");
    });
    expect(element.textContent).toContain("Fotos del producto");
    expect(element.textContent).toContain("View prices");
    expect(element.textContent).not.toContain("Manage price");
    await click("View prices");
    await render();
    expect(api.prices).toHaveBeenCalledWith(sku.id);
    expect(element.querySelector('input[name="priceAmount"]')).toBeNull();
    expect(element.textContent).not.toContain("Create a price");
  });
});
