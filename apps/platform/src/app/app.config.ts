import {
  ApplicationConfig,
  inject,
  provideAppInitializer,
  provideZonelessChangeDetection,
} from "@angular/core";
import { provideRouter, withInMemoryScrolling } from "@angular/router";
import { provideNexaHttp } from "@nexa/api";
import { routes } from "./app.routes";
import { PlatformSessionStore } from "./contexts/tenant-access-governance/application/public-api";
import { readPlatformRuntimeConfiguration } from "./core/platform-runtime-config";

const platformRuntime = readPlatformRuntimeConfiguration();

export const appConfig: ApplicationConfig = {
  providers: [
    provideZonelessChangeDetection(),
    provideRouter(routes, withInMemoryScrolling({ scrollPositionRestoration: "enabled" })),
    provideAppInitializer(() => {
      void inject(PlatformSessionStore).restoreSession().subscribe();
    }),
    provideNexaHttp({
      apiBaseUrl: platformRuntime.apiBaseUrl,
      surface: "PLATFORM",
    }),
  ],
};
