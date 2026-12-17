import { HttpClient, HttpParams } from "@angular/common/http";
import { Injectable, inject } from "@angular/core";
import { Observable, throwError } from "rxjs";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";

export interface CatalogGalleryImage {
  readonly id: string;
  readonly altText: string | null;
  readonly url: string;
  readonly requiresAuthorization: boolean;
}

const uuid = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
const protectedPath = new RegExp(
  `^/api/v1(/catalog/product-families/${uuid}/images/${uuid})(\\?skuId=${uuid})?$`,
  "i",
);

@Injectable({ providedIn: "root" })
export class NexaCatalogImagesApi {
  private readonly http = inject(HttpClient);
  private readonly apiBaseUrl = inject(NEXA_API_HTTP_CONFIGURATION).apiBaseUrl;

  listFamilyImages(familyId: string, skuId?: string): Observable<readonly CatalogGalleryImage[]> {
    const params = skuId ? new HttpParams().set("skuId", skuId) : undefined;
    return this.http.get<readonly CatalogGalleryImage[]>(this.familyImages(familyId), { params });
  }

  getImage(image: CatalogGalleryImage): Observable<Blob> {
    const url = image.requiresAuthorization ? protectedPath.exec(image.url) : null;
    if (!url) return throwError(() => new Error("Invalid catalog image location."));
    return this.http.get(this.apiBaseUrl + url[1] + (url[2] ?? ""), { responseType: "blob" });
  }

  uploadFamilyImage(familyId: string, file: File, idempotencyKey: string, altText?: string):
      Observable<CatalogGalleryImage> {
    const body = new FormData();
    body.append("file", file);
    if (altText?.trim()) body.append("altText", altText.trim());
    return this.http.post<CatalogGalleryImage>(this.familyImages(familyId), body, {
      headers: { "Idempotency-Key": idempotencyKey },
    });
  }

  deleteFamilyImage(familyId: string, imageId: string): Observable<void> {
    return this.http.delete<void>(this.familyImages(familyId) + "/" + encodeURIComponent(imageId));
  }

  private familyImages(familyId: string): string {
    return `${this.apiBaseUrl}/catalog/product-families/${encodeURIComponent(familyId)}/images`;
  }
}
