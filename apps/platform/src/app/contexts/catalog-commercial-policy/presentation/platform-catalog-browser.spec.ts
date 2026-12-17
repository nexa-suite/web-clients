import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import {
  NexaCatalogImagesApi,
  NexaPlatformCatalogApi,
  type CatalogGalleryImage,
  type PlatformCatalogFamily,
  type SellableSkuSummary,
} from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
  type PlatformSessionState,
} from "../../tenant-access-governance/application/public-api";
import { PLATFORM_CATALOG_ROUTES } from "../application/platform-catalog.routes";

describe("Platform catalog directory and detail", () => {
  const family: PlatformCatalogFamily = {
    id: "11111111-1111-1111-1111-111111111111",
    code: "FAMILY-LEMON",
    name: "Lemon tart",
    description: "Butter pastry and lemon cream.",
    categoryId: "bakery",
    categoryName: "Bakery",
    brandId: "orchard",
    brandName: "Orchard",
    countryOfOrigin: null,
    manufacturerReference: null,
    supplierReference: null,
    imagePath: null,
    storageFamily: "FROZEN",
    skuCount: 1,
    status: "ACTIVE",
    version: 1,
  };
  const sku: SellableSkuSummary = {
    id: "sku-hidden-uuid",
    familyId: family.id,
    familyCode: family.code,
    familyName: family.name,
    categoryName: "Bakery",
    brandName: "Orchard",
    skuCode: "TART-6",
    gtin: "7750033712345",
    presentation: "Box of 6",
    packagingType: "Box",
    unitOfMeasure: "Pack",
    netWeight: 2,
    grossWeight: null,
    packQuantity: 6,
    temperatureMin: -20,
    temperatureMax: -17,
    shelfLifeDays: 40,
    minimumRemainingShelfLifeDays: 15,
    lotTrackingRequired: true,
    expiryTrackingRequired: true,
    taxCategory: "STANDARD",
    status: "ACTIVE",
    version: 1,
    currentPrice: { amount: 84, currency: "PEN" },
    variantId: null,
    variantCode: null,
    variantName: null,
  };
  const image: CatalogGalleryImage = {
    id: "22222222-2222-2222-2222-222222222222",
    altText: "Packaging side",
    url:
      "/api/v1/catalog/product-families/" +
      family.id +
      "/images/22222222-2222-2222-2222-222222222222",
    requiresAuthorization: true,
  };

  async function setup() {
    const state = signal<PlatformSessionState>({
      status: "authenticated",
      session: {
        surface: "PLATFORM",
        user: { userId: "user" },
        tenant: { tenantId: "tenant" },
        workspace: { workspaceId: "workspace" },
        membership: {
          membershipId: "membership",
          permissions: ["catalog.read"],
        },
      },
    });
    const lease: PlatformSessionLease = {
      epoch: 1,
      scope: {
        userId: "user",
        tenantId: "tenant",
        workspaceId: "workspace",
        membershipId: "membership",
        surface: "PLATFORM",
      },
    };
    const api = {
      family: vi.fn(() => of(family)),
      families: vi.fn((_search: string, page: number) =>
        of({ items: [family], page, size: 24, total: 90 }),
      ),
      familySkus: vi.fn(() =>
        of({ items: [sku], page: 0, size: 25, total: 1 }),
      ),
      taxonomy: vi.fn((kind: string) =>
        of({
          page: 0,
          size: 25,
          total: 1,
          items:
            kind === "brands"
              ? [{ id: "orchard", name: "Orchard", status: "ACTIVE" }]
              : [{ id: "bakery", name: "Bakery", status: "ACTIVE" }],
        }),
      ),
    };
    const gallery = {
      listFamilyImages: vi.fn(() =>
        of([
          {
            id: "front",
            altText: "Front photo",
            url: "/catalog-items/tart.png",
            requiresAuthorization: false,
          },
          image,
          {
            id: "bad",
            altText: "Untrusted",
            url: "https://remote.example/photos/lemon.png",
            requiresAuthorization: false,
          },
        ]),
      ),
      getImage: vi.fn(() => of(new Blob(["image"], { type: "image/png" }))),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter(PLATFORM_CATALOG_ROUTES),
        { provide: NexaPlatformCatalogApi, useValue: api },
        { provide: NexaCatalogImagesApi, useValue: gallery },
        {
          provide: PlatformSessionStore,
          useValue: {
            state,
            captureSessionLease: () =>
              state().status === "authenticated" ? lease : null,
            isSessionLeaseCurrent: () => state().status === "authenticated",
          },
        },
      ],
    });
    return {
      harness: await RouterTestingHarness.create(),
      api,
      gallery,
      state,
    };
  }

  async function waitForDetail(harness: RouterTestingHarness, content: string) {
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.routeNativeElement?.textContent).toContain(content);
    });
  }

  it("leads with brand, opens a dedicated SKU detail and preserves filters on return", async () => {
    const { harness, api } = await setup();
    await harness.navigateByUrl("/catalog?brand=Orchard&search=tart&page=1");
    harness.detectChanges();
    expect(api.families).toHaveBeenCalledWith("tart", 1, "Orchard", "");
    const card =
      harness.routeNativeElement?.querySelector<HTMLAnchorElement>(
        "a.catalog-card",
      );
    expect(card?.querySelector(".catalog-card__brand")?.textContent).toBe(
      "Orchard",
    );
    expect(card?.querySelector("h3")?.textContent).toBe(family.name);
    expect(card?.getAttribute("href")).toContain(
      "/catalog/families/" + family.id,
    );

    await harness.navigateByUrl(card!.getAttribute("href")!);
    await waitForDetail(harness, sku.skuCode);
    expect(harness.routeNativeElement?.querySelector("h1")?.textContent).toBe(
      family.name,
    );
    expect(harness.routeNativeElement?.textContent).toContain(sku.skuCode);
    expect(harness.routeNativeElement?.textContent).toContain(
      family.description,
    );
    expect(harness.routeNativeElement?.textContent).not.toContain(sku.id);
    const back = harness.routeNativeElement
      ?.querySelector<HTMLAnchorElement>(".catalog-back")
      ?.getAttribute("href");
    await harness.navigateByUrl(back!);
    harness.detectChanges();
    const returned = TestBed.inject(Router).parseUrl(
      TestBed.inject(Router).url,
    );
    expect(returned.queryParams).toEqual({
      search: "tart",
      brand: "Orchard",
      page: "1",
    });
    expect(api.families).toHaveBeenLastCalledWith("tart", 1, "Orchard", "");
  });

  it("loads gallery photos on demand, keeps foreign URLs out and revokes downloaded blobs", async () => {
    const { harness, gallery, state } = await setup();
    const createUrl = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:catalog-test");
    const revokeUrl = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation(() => {});
    try {
      await harness.navigateByUrl("/catalog/families/" + family.id);
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(harness.routeNativeElement?.querySelector(".detail-gallery__stage img")).not.toBeNull();
      });
      const page = harness.routeNativeElement!;
      expect(
        page.querySelector(".detail-gallery__stage img")?.getAttribute("src"),
      ).toBe("/catalog-items/tart.png");
      expect(page.querySelector('[aria-label="Show Untrusted"]')).toBeNull();
      expect(gallery.getImage).not.toHaveBeenCalled();
      page
        .querySelector<HTMLButtonElement>('[aria-label="Show Packaging side"]')
        ?.click();
      await harness.fixture.whenStable();
      harness.detectChanges();
      expect(gallery.getImage).toHaveBeenCalledWith(image);
      expect(
        page.querySelector(".detail-gallery__stage img")?.getAttribute("src"),
      ).toBe("blob:catalog-test");

      state.set({ status: "idle" });
      harness.detectChanges();
      expect(page.querySelector(".detail-gallery__stage img")).toBeNull();
      expect(page.textContent).not.toContain(family.name);
      expect(revokeUrl).toHaveBeenCalledWith("blob:catalog-test");
    } finally {
      createUrl.mockRestore();
      revokeUrl.mockRestore();
    }
  });

  it("reports photo errors without dropping a separately loaded product or its SKU", async () => {
    const { harness, gallery } = await setup();
    gallery.listFamilyImages.mockReturnValueOnce(
      throwError(() => new Error("unavailable")),
    );
    await harness.navigateByUrl("/catalog/families/" + family.id);
    await waitForDetail(harness, "Additional photos could not be loaded.");
    await waitForDetail(harness, sku.skuCode);
    const page = harness.routeNativeElement!;
    expect(page.textContent).toContain(
      "Additional photos could not be loaded.",
    );
    expect(page.textContent).toContain(sku.skuCode);
    Array.from(page.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("Retry photos"))
      ?.click();
    await harness.fixture.whenStable();
    harness.detectChanges();
    expect(
      page.querySelector(".detail-gallery__stage img")?.getAttribute("alt"),
    ).toBe("Front photo");
  });

  it("discards a protected photo response that completes after a workspace change", async () => {
    const { harness, gallery, state } = await setup();
    const photo = new Subject<Blob>();
    gallery.getImage.mockReturnValueOnce(photo);
    const createUrl = vi.spyOn(URL, "createObjectURL");
    try {
      await harness.navigateByUrl("/catalog/families/" + family.id);
      await vi.waitFor(() => {
        harness.detectChanges();
        expect(harness.routeNativeElement?.querySelector('[aria-label="Show Packaging side"]')).not.toBeNull();
      });
      harness.routeNativeElement
        ?.querySelector<HTMLButtonElement>('[aria-label="Show Packaging side"]')
        ?.click();
      expect(gallery.getImage).toHaveBeenCalledWith(image);
      state.set({ status: "idle" });
      harness.detectChanges();
      photo.next(new Blob(["stale"], { type: "image/png" }));
      photo.complete();
      await harness.fixture.whenStable();
      expect(createUrl).not.toHaveBeenCalled();
    } finally {
      createUrl.mockRestore();
    }
  });
});
