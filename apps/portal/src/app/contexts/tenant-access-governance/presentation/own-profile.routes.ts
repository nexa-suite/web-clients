import type { Routes } from "@angular/router";

export const PORTAL_OWN_PROFILE_ROUTES: Routes = [{
  path: "profile",
  loadComponent: () => import("./portal-own-profile-page.component")
    .then(module => module.PortalOwnProfilePageComponent),
  title: "My profile | Nexa Buyer Portal",
}];
