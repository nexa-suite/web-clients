import { signal } from "@angular/core";
import { NexaCatalogImagesApi, type CatalogGalleryImage } from "@nexa/api";
import { TestBed } from "@angular/core/testing";
import {
  ActivatedRoute,
  convertToParamMap,
  provideRouter,
} from "@angular/router";
import { of } from "rxjs";
import {
  PortalSessionStore,
  type PortalSessionLease,
  type PortalSessionState,
} from "../../tenant-access-governance/application/public-api";
import type {
  BuyerCatalogItem,
  CatalogDetailState,
} from "../application/catalog.models";
import { CatalogStore } from "../application/catalog.store";
import { BuyerRequestSelectionStore } from "../../sales-commitment/application/public-api";
import { CatalogDetailPageComponent } from "./catalog-detail-page.component";

describe("CatalogDetailPageComponent", () => {
  const item: BuyerCatalogItem = {
    catalogItemId: "CAT-1001",
    skuCode: "SKU-1001",
    itemName: "Ambient item",
    brandName: "Nexa brand",
    categoryName: "Grocery",
    presentation: "Box of 10",
    productFamilyName: "Family",
    unitOfMeasure: "EA",
    packagingType: "BOX",
    coldChainRequirement: "None",
    status: "ACTIVE",
    currentOfferPrice: { amount: "238.50", currency: "PEN" },
    sellableAvailability: 6.5,
    availabilityStatus: "AVAILABLE",
    pricingAsOf: "2026-10-09T10:15:00Z",
    availabilityAsOf: "2026-10-09T10:14:00Z",
  };

  function createFixture(detail: CatalogDetailState, photos: readonly CatalogGalleryImage[] = []) {
    const store = {
      detail: () => detail,
      loadDetail: vi.fn(),
      refreshDetail: vi.fn(),
    };
    const lease: PortalSessionLease = {
      epoch: 1,
      scope: {
        userId: "user-1",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        membershipId: "membership-1",
        surface: "PORTAL",
      },
    };
    const sessions = {
      state: signal<PortalSessionState>({ status: "idle" }),
      captureSessionLease: () => lease,
      isSessionLeaseCurrent: () => true,
    };
    const galleryApi = { listFamilyImages: vi.fn(() => of(photos)), getImage: vi.fn() };
    TestBed.configureTestingModule({
      imports: [CatalogDetailPageComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { paramMap: { get: () => "CAT-1001" } },
            paramMap: of(convertToParamMap({ catalogItemId: "CAT-1001" })),
          },
        },
        { provide: CatalogStore, useValue: store },
        { provide: PortalSessionStore, useValue: sessions },
        { provide: NexaCatalogImagesApi, useValue: galleryApi },
        {
          provide: BuyerRequestSelectionStore,
          useValue: {
            add: vi.fn(),
            has: vi.fn(() => false),
            quantityFor: vi.fn(() => 0),
            productCount: () => 0,
            canDraft: () => false,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(CatalogDetailPageComponent);
    fixture.detectChanges();
    return { fixture, store, galleryApi };
  }

  it("uses the exact published SKU to list selectable angles and ignores foreign asset URLs", () => {
    const photos = [
      { id: "front", altText: "Vista frontal", url: "/catalog-items/front.jpg", requiresAuthorization: false },
      { id: "back", altText: "Vista posterior", url: "/catalog-items/back.jpg", requiresAuthorization: false },
      { id: "foreign", altText: "Foreign", url: "https://other.example/photo.jpg", requiresAuthorization: false },
    ];
    const { fixture, galleryApi } = createFixture({
      kind: "loaded", item: { ...item, productFamilyId: "family-1", sellableSkuId: "sku-1" }, errorMessage: null,
    }, photos);
    const page: HTMLElement = fixture.nativeElement;
    expect(galleryApi.listFamilyImages).toHaveBeenCalledWith("family-1", "sku-1");
    expect(page.querySelector(".detail-art img")?.getAttribute("alt")).toBe("Vista frontal");
    const buttons = page.querySelectorAll<HTMLButtonElement>(".detail-photo-picker button");
    expect(buttons).toHaveLength(2);
    buttons[1].click();
    fixture.detectChanges();
    expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
    expect(page.querySelector(".detail-art img")?.getAttribute("src")).toBe("/catalog-items/back.jpg");
  });

  it("renders Buyer price, availability, status, and server timestamps as received", () => {
    const { fixture, store } = createFixture({
      kind: "loaded",
      item,
      errorMessage: null,
    });
    const content = fixture.nativeElement.textContent as string;

    expect(store.loadDetail).toHaveBeenCalledWith("CAT-1001");
    expect(content).toContain("PEN 238.50");
    expect(content).toContain("6.5 EA");
    expect(content).toContain("Available");
    expect(content).toContain("ACTIVE");
    expect(content).toContain("2026-10-09T10:15:00Z");
    expect(content).toContain("2026-10-09T10:14:00Z");
  });

  it("shows a sellable item without draft controls for a read-only Buyer", () => {
    const { fixture } = createFixture({ kind: "loaded", item: { ...item, sellableSkuId: "sku-1" }, errorMessage: null });
    expect(fixture.nativeElement.textContent).toContain(item.itemName);
    expect(fixture.nativeElement.querySelector(".detail-request-actions")).toBeNull();
  });

  it("labels missing commercial values unavailable", () => {
    const { fixture } = createFixture({
      kind: "loaded",
      item: {
        ...item,
        currentOfferPrice: null,
        sellableAvailability: null,
        availabilityStatus: null,
        pricingAsOf: null,
        availabilityAsOf: null,
      },
      errorMessage: null,
    });
    const content = fixture.nativeElement.textContent as string;

    expect(content.match(/Unavailable/g)).toHaveLength(4);
    expect(content).toContain("To be confirmed");
  });
});
