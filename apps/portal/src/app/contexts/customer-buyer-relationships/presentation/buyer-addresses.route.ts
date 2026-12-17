import type { Route } from "@angular/router";
import { requirePortalCapability } from "../../../core/portal-capability.guard";
import { PORTAL_ACCESS_RULES } from "../../../core/portal-access-policy";

export const PORTAL_PERSONAL_ADDRESSES_ROUTE: Route = {
  path: "addresses",
  title: "Direcciones de entrega | Nexa Buyer",
  canActivate: [requirePortalCapability],
  data: { portalAccessRule: PORTAL_ACCESS_RULES.personalAddresses },
  loadComponent: () =>
    import("./buyer-addresses-page.component").then(module => module.BuyerAddressesPageComponent),
};
