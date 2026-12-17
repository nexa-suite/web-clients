import type { Routes } from "@angular/router";
import { requirePortalCapability } from "../../../core/portal-capability.guard";
import { PORTAL_ACCESS_RULES } from "../../../core/portal-access-policy";

export const PORTAL_NOTIFICATION_ROUTES: Routes = [
  {
    path: "",
    title: "Notifications | Nexa Buyer",
    canActivate: [requirePortalCapability],
    data: { portalAccessRule: PORTAL_ACCESS_RULES.notifications },
    loadComponent: () =>
      import("./buyer-notifications-page.component").then(
        (module) => module.BuyerNotificationsPageComponent,
      ),
  },
];
