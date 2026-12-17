import { Routes } from "@angular/router";
import {
  PORTAL_CONVERSATION_ROUTE,
  PORTAL_PERSONAL_ADDRESSES_ROUTE,
  requirePortalBuyer,
  requirePortalBuyerChild,
} from "./contexts/customer-buyer-relationships/presentation/public-api";
import { PORTAL_ACCESS_ROUTES, PORTAL_OWN_PROFILE_ROUTES } from "./contexts/tenant-access-governance/presentation/public-api";
import { requirePortalCapability } from "./core/portal-capability.guard";
import { PORTAL_ACCESS_RULES } from "./core/portal-access-policy";

export const routes: Routes = [
  ...PORTAL_ACCESS_ROUTES,
  { path: "", pathMatch: "full", redirectTo: "home" },
  {
    path: "",
    canActivate: [requirePortalBuyer],
    canActivateChild: [requirePortalBuyerChild],
    loadComponent: () =>
      import("./shell/portal-shell.component").then(
        (module) => module.PortalShellComponent,
      ),
    children: [
      {
        path: "home",
        title: "Purchasing workspace | Nexa Buyer Portal",
        loadComponent: () => import("./compositions/home/buyer-home.component").then(module => module.BuyerHomeComponent),
      },
      ...PORTAL_OWN_PROFILE_ROUTES,
      PORTAL_CONVERSATION_ROUTE,
      PORTAL_PERSONAL_ADDRESSES_ROUTE,
      {
        path: "notifications",
        loadChildren: () =>
          import("./contexts/notifications/application/public-api").then(
            (module) => module.PORTAL_NOTIFICATION_ROUTES,
          ),
      },
      {
        path: "deliveries",
        loadChildren: () => import("./contexts/fulfillment-delivery/application/public-api").then(module => module.PORTAL_DELIVERY_ROUTES),
      },
      {
        path: "documents",
        loadChildren: () =>
          import("./contexts/business-documents/application/public-api").then(
            (module) => module.PORTAL_BUSINESS_DOCUMENT_ROUTES,
          ),
      },
      {
        path: "",
        loadChildren: () =>
          import("./contexts/sales-commitment/application/public-api").then(
            (module) => module.PORTAL_SALES_COMMITMENT_ROUTES,
          ),
      },
      {
        path: "wallet",
        canActivate: [requirePortalCapability],
        data: { portalAccessRule: PORTAL_ACCESS_RULES.wallet },
        loadComponent: () =>
          import("./compositions/wallet/buyer-wallet-page.component").then(
            (module) => module.BuyerWalletPageComponent,
          ),
      },
      {
        path: "catalog",
        loadChildren: () =>
          import("./contexts/catalog-commercial-policy/application/public-api").then(
            (module) => module.PORTAL_CATALOG_ROUTES,
          ),
      },
    ],
  },
  { path: "**", redirectTo: "home" },
];
