import type { Routes } from "@angular/router";

export const PLATFORM_OWN_PROFILE_ROUTES: Routes = [{
  path: "profile",
  loadComponent: () => import("./platform-own-profile-page.component")
    .then(module => module.PlatformOwnProfilePageComponent),
  title: "My profile | Nexa Platform",
}];
