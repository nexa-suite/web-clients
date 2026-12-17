import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { provideNexaHttp } from "@nexa/api";
import { of } from "rxjs";
import { routes } from "./app.routes";
import { PLATFORM_BUSINESS_DOCUMENT_ROUTES } from "./contexts/business-documents/application/public-api";
import { PLATFORM_FULFILLMENT_ROUTES } from "./contexts/fulfillment-delivery/application/public-api";
import { PLATFORM_PAYMENT_ROUTES } from "./contexts/payments/application/public-api";
import { PLATFORM_SALES_COMMITMENT_ROUTES } from "./contexts/sales-commitment/application/public-api";
import {
  PlatformSessionStore,
  type PlatformSessionState,
} from "./contexts/tenant-access-governance/application/public-api";

function exportedName(value: unknown): string | undefined {
  return typeof value === "function"
    ? value.name.replace(/^_+/, "")
    : undefined;
}

describe("Platform root route composition", () => {
  it("keeps sign-in, recovery, and invitation acceptance outside the authenticated shell", () => {
    expect(routes.slice(0, 4).map((route) => route.path)).toEqual([
      "sign-in",
      "reset-password",
      "forgot-password",
      "accept-invitation",
    ]);
  });

  it("protects the shell and mounts business routes under its authenticated children", () => {
    const shellRoute = routes.find((route) => route.path === "");

    expect(shellRoute?.component).toBeUndefined();
    expect(shellRoute?.loadComponent).toBeTypeOf("function");
    expect(shellRoute?.canActivate?.map(exportedName)).toContain(
      "requirePlatformAuthentication",
    );
    expect(shellRoute?.canActivateChild?.map(exportedName)).toContain(
      "requirePlatformAuthenticationForChild",
    );

    const children = shellRoute?.children ?? [];
    const homeRoute = children.find((route) => route.path === "");
    expect(homeRoute?.component).toBeUndefined();
    expect(homeRoute?.loadComponent).toBeTypeOf("function");
    expect(children.some((route) => route.path === "access-denied")).toBe(true);
    expect(children.some((route) => route.path === "operations/overview")).toBe(
      true,
    );

    for (const route of PLATFORM_SALES_COMMITMENT_ROUTES) {
      expect(children).toContain(route);
    }
    for (const route of [
      ...PLATFORM_FULFILLMENT_ROUTES,
      ...PLATFORM_BUSINESS_DOCUMENT_ROUTES,
      ...PLATFORM_PAYMENT_ROUTES,
    ]) {
      expect(children).toContain(route);
    }
  });

  function configureRouter(state: PlatformSessionState): void {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        provideNexaHttp({ apiBaseUrl: "/api/v1", surface: "PLATFORM" }),
        {
          provide: PlatformSessionStore,
          useValue: {
            state: signal(state),
            restoreSession: () => of(state),
            captureSessionLease: () => null,
          },
        },
      ],
    });
  }

  it("redirects an unauthenticated feature deep link to sign-in with its return URL", async () => {
    configureRouter({ status: "unauthenticated" });
    const deepLink = "/operations/overview?timeframe=week";
    const harness = await RouterTestingHarness.create(deepLink);
    const router = TestBed.inject(Router);
    const redirect = router.parseUrl(router.url);

    expect(router.url).toMatch(/^\/sign-in\?/);
    expect(redirect.queryParams["returnUrl"]).toBe(deepLink);
    expect(harness.routeNativeElement?.tagName.toLowerCase()).toBe(
      "platform-sign-in-page",
    );
  });

  it("loads the authenticated home inside the shell and keeps capabilities enforced", async () => {
    configureRouter({
      status: "authenticated",
      session: {
        workspace: { workspaceName: "Test workspace" },
        surface: "PLATFORM",
      },
    });
    const harness = await RouterTestingHarness.create("/");

    expect(harness.routeNativeElement?.tagName.toLowerCase()).toBe(
      "platform-session-shell",
    );
    expect(
      harness.routeNativeElement?.querySelector("platform-active-context h1")
        ?.textContent,
    ).toBe("Test workspace");

    await harness.navigateByUrl("/operations/overview");
    expect(TestBed.inject(Router).url).toBe("/access-denied");
    expect(
      harness.routeNativeElement?.querySelector("platform-access-denied"),
    ).not.toBeNull();
  });
});
