import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { NexaAccessTokenStore } from "../../../http/access-token.store";
import { provideNexaHttp } from "../../../http/nexa-http";
import { NexaCatalogImagesApi } from "./catalog-images-api";

describe("NexaCatalogImagesApi", () => {
  const family = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const imageId = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
  const sku = "cccccccc-cccc-4ccc-cccc-cccccccccccc";
  const familyUrl = `/api/v1/catalog/product-families/${family}/images`;
  let http: HttpTestingController;
  let api: NexaCatalogImagesApi;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideNexaHttp({ apiBaseUrl: "/api/v1", surface: "PORTAL" }), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    api = TestBed.inject(NexaCatalogImagesApi);
    TestBed.inject(NexaAccessTokenStore).set("disposable-buyer");
  });

  afterEach(() => http.verify());

  it("keeps both the gallery and image reads scoped to the exact Buyer SKU", () => {
    api.listFamilyImages(family, sku).subscribe();
    const list = http.expectOne(familyUrl + "?skuId=" + sku);
    const image = { id: imageId, altText: "Vista lateral", url: familyUrl + "/" + imageId + "?skuId=" + sku, requiresAuthorization: true };
    list.flush([image]);
    api.getImage(image).subscribe();
    const read = http.expectOne(image.url);
    expect(read.request.responseType).toBe("blob");
    expect(read.request.headers.get("Authorization")).toBe("Bearer disposable-buyer");
    read.flush(new Blob(["image"], { type: "image/png" }));
  });

  it("never sends authorization to an external image URL", () => {
    const error = vi.fn();
    api.getImage({ id: imageId, altText: null, url: "https://external.example" + familyUrl, requiresAuthorization: true })
      .subscribe({ error });
    expect(error).toHaveBeenCalledOnce();
    http.expectNone(() => true);
  });

  it("uploads one multipart file with the idempotency key and description", () => {
    const file = new File(["bytes"], "front.png", { type: "image/png" });
    api.uploadFamilyImage(family, file, "upload-request-key", " Vista frontal ").subscribe();
    const write = http.expectOne(familyUrl);
    expect(write.request.method).toBe("POST");
    expect(write.request.headers.get("Idempotency-Key")).toBe("upload-request-key");
    expect((write.request.body as FormData).get("file")).toEqual(file);
    expect((write.request.body as FormData).get("altText")).toBe("Vista frontal");
    write.flush({ id: imageId });
  });
});
