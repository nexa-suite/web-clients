import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { NexaApiError, NexaCatalogImagesApi, type CatalogGalleryImage } from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";
import { PlatformFamilyGalleryComponent } from "./platform-family-gallery.component";

const front: CatalogGalleryImage = {
  id: "front",
  altText: "Frente",
  url: "/catalog-items/front.png",
  requiresAuthorization: false,
};
const back: CatalogGalleryImage = {
  id: "back",
  altText: "Reverso",
  url: "/api/v1/catalog/product-families/family-1/images/back",
  requiresAuthorization: true,
};

function mount(images: readonly CatalogGalleryImage[] = []) {
  const lease = signal({ epoch: 1, scope: { tenantId: "tenant-1" } });
  const api = {
    listFamilyImages: vi.fn((_id: string) => of(images)),
    uploadFamilyImage: vi.fn((_id: string, _file: File, _key: string, _alt?: string) => of(back)),
    getImage: vi.fn(() => of(new Blob(["photo"], { type: "image/png" }))),
    deleteFamilyImage: vi.fn((_familyId: string, _imageId: string) => of(undefined)),
  };
  TestBed.configureTestingModule({
    imports: [PlatformFamilyGalleryComponent],
    providers: [
      { provide: NexaCatalogImagesApi, useValue: api },
      { provide: PlatformSessionStore, useValue: {
        captureSessionLease: lease,
        isSessionLeaseCurrent: (current: object) => lease() === current,
      } },
    ],
  });
  const fixture = TestBed.createComponent(PlatformFamilyGalleryComponent);
  fixture.componentRef.setInput("familyId", "family-1");
  fixture.detectChanges();
  const element = fixture.nativeElement as HTMLElement;
  const chooseFile = (file: File) => {
    const input = element.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, "files", { configurable: true, value: { item: () => file } });
    input.dispatchEvent(new Event("change"));
    fixture.detectChanges();
  };
  const click = (label: string) => {
    const button = [...element.querySelectorAll("button")].find((item) => item.textContent?.trim() === label);
    if (!button) throw new Error(`No button for ${label}`);
    button.click();
    fixture.detectChanges();
  };
  const render = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const waitFor = async (assert: () => void) => {
    await vi.waitFor(() => {
      fixture.detectChanges();
      assert();
    });
  };
  return { fixture, element, api, lease, chooseFile, click, render, waitFor };
}

describe("PlatformFamilyGalleryComponent", () => {
  it("keeps the file and key after an unconfirmed upload and refreshes the gallery on success", async () => {
    const { api, element, chooseFile, click, render, waitFor } = mount([front]);
    await render();
    const file = new File(["test"], "rear.png", { type: "image/png" });
    chooseFile(file);
    const alt = element.querySelector<HTMLInputElement>('input[type="text"]')!;
    alt.value = "Reverso";
    alt.dispatchEvent(new Event("input"));
    api.uploadFamilyImage.mockReturnValueOnce(throwError(() => new NexaApiError("network", 0, null)));
    click("Guardar foto");
    await render();

    await waitFor(() => expect(element.textContent).toContain("No pudimos confirmar la carga"));
    expect(alt.disabled).toBe(true);
    expect(api.uploadFamilyImage).toHaveBeenCalledWith("family-1", file, expect.any(String), "Reverso");
    api.listFamilyImages.mockReturnValueOnce(of([front, back]));
    click("Reintentar carga");
    await render();

    expect(api.uploadFamilyImage.mock.calls[1]).toEqual(api.uploadFamilyImage.mock.calls[0]);
    expect(api.getImage).toHaveBeenCalledWith(back);
    expect(element.textContent).toContain("Foto guardada.");
    await waitFor(() => expect(element.querySelectorAll(".photo")).toHaveLength(2));
    expect(element.querySelector<HTMLInputElement>('input[type="text"]')).toBeNull();
  });

  it("discards a pending query and the upload draft when the product or session changes", async () => {
    const { api, element, fixture, lease, chooseFile, render } = mount([front]);
    await render();
    chooseFile(new File(["test"], "unsent.png", { type: "image/png" }));
    const stale = new Subject<readonly CatalogGalleryImage[]>();
    api.listFamilyImages.mockReturnValueOnce(stale);
    fixture.componentRef.setInput("familyId", "family-2");
    fixture.detectChanges();
    api.listFamilyImages.mockReturnValueOnce(of([]));
    lease.set({ epoch: 2, scope: { tenantId: "tenant-2" } });
    fixture.detectChanges();
    stale.next([back]);
    stale.complete();
    await render();

    expect(element.textContent).toContain("aún no tiene fotos");
    expect(element.textContent).not.toContain("unsent.png");
    expect(element.textContent).not.toContain("Reverso");
    expect(api.getImage).not.toHaveBeenCalled();
  });

  it("requires confirmation before deleting an uploaded photo and leaves the reference cover intact", async () => {
    const { api, element, click, render, waitFor } = mount([front, back]);
    await render();
    click("Retirar foto");
    expect(api.deleteFamilyImage).not.toHaveBeenCalled();
    api.listFamilyImages.mockReturnValueOnce(of([front]));
    click("Confirmar retirada");
    await render();

    expect(api.deleteFamilyImage).toHaveBeenCalledWith("family-1", "back");
    await waitFor(() => expect(element.querySelectorAll(".photo")).toHaveLength(1));
    expect(element.textContent).toContain("Frente");
    expect(element.textContent).toContain("Portada");
  });
});
