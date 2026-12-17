import type { Routes } from "@angular/router";
import { PLATFORM_ACCESS_RULES } from "../../../core/platform-access-policy";
import { requirePlatformCapability } from "../../../core/platform-capability.guard";
export const PLATFORM_CATALOG_ROUTES: Routes = [
  {
    path: "catalog/families/:id",
    canActivate: [requirePlatformCapability],
    data: {
      platformAccessRule: PLATFORM_ACCESS_RULES.catalog,
      catalogSubject: "family",
    },
    loadComponent: () =>
      import("../presentation/platform-catalog-detail-page.component").then(
        (module) => module.PlatformCatalogDetailPageComponent,
      ),
    title: "Product | Nexa Platform",
  },
  {
    path: "catalog/products/:id",
    canActivate: [requirePlatformCapability],
    data: {
      platformAccessRule: PLATFORM_ACCESS_RULES.catalog,
      catalogSubject: "product",
    },
    loadComponent: () =>
      import("../presentation/platform-catalog-detail-page.component").then(
        (module) => module.PlatformCatalogDetailPageComponent,
      ),
    title: "Product | Nexa Platform",
  },
  {
    path: "catalog",
    canActivate: [requirePlatformCapability],
    data: { platformAccessRule: PLATFORM_ACCESS_RULES.catalog },
    loadComponent: () =>
      import("../presentation/platform-catalog-page.component").then(
        (module) => module.PlatformCatalogPageComponent,
      ),
    title: "Catalog | Nexa Platform",
  },
];
