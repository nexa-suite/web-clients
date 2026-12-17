import { Component, computed, signal } from "@angular/core";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { Router, provideRouter, type Routes } from "@angular/router";
import { NexaOrganizationProfileApi } from "@nexa/api";
import { EMPTY } from "rxjs";
import type { SessionResponse } from "@nexa/api";
import {
  PortalSessionStore,
  type PortalSessionState,
} from "../contexts/tenant-access-governance/application/public-api";
import { PortalBuyerEligibilityService } from "../contexts/customer-buyer-relationships/application/public-api";
import { BuyerNotificationsStore } from "../contexts/notifications/application/public-api";
import { PortalShellComponent } from "./portal-shell.component";

const TRACKING_READ = "buyer.tracking.read";

function authenticatedBuyer(permissions: readonly string[]): PortalSessionState {
  return {
    status: "authenticated",
    session: {
      surface: "PORTAL",
      user: { userId: "user-1" },
      tenant: { tenantId: "tenant-1" },
      workspace: { workspaceId: "workspace-1" },
      membership: { membershipId: "membership-1", roles: ["BUYER"], permissions },
    } as SessionResponse,
  };
}

function createShell(initialState: PortalSessionState, routes: Routes = []) {
  const state = signal(initialState);
  const session = {
    state,
    session: computed(() => {
      const current = state();
      return current.status === "authenticated" || current.status === "signing-out"
        ? current.session
        : null;
    }),
    captureSessionLease: () => null,
    signOutError: signal(""),
    signOut: vi.fn(),
  };

  TestBed.configureTestingModule({
    imports: [PortalShellComponent],
    providers: [
      provideRouter(routes),
      { provide: NexaOrganizationProfileApi, useValue: { brand: () => EMPTY } },
      { provide: PortalSessionStore, useValue: session },
      {
        provide: BuyerNotificationsStore,
        useValue: { canRead: signal(false), unreadCount: signal(null) },
      },
      {
        provide: PortalBuyerEligibilityService,
        useValue: { currentAccount: signal(null) },
      },
    ],
  });

  const fixture = TestBed.createComponent(PortalShellComponent);
  fixture.detectChanges();
  return { fixture, state };
}

function deliveriesLink(fixture: ComponentFixture<PortalShellComponent>) {
  const nativeElement = fixture.nativeElement as HTMLElement;
  return Array.from(
    nativeElement.querySelectorAll<HTMLAnchorElement>(
      ".buyer-navigation a",
    ),
  ).find((link) => link.textContent?.trim() === "My deliveries");
}

describe("PortalShellComponent delivery navigation", () => {
  it("keeps primary mobile destinations in the bottom bar and other allowed routes in the sheet", () => {
    const { fixture, state } = createShell(authenticatedBuyer(["catalog.read", "buyer.order.read", TRACKING_READ]));
    const host: HTMLElement = fixture.nativeElement;
    const dock = host.querySelector<HTMLElement>(".buyer-dock")!;
    expect([...dock.querySelectorAll("a")].map(link => link.getAttribute("href")))
      .toEqual(["/home", "/catalog", "/orders"]);
    const dialog = host.querySelector<HTMLDialogElement>(".buyer-more")!;
    expect(dialog.open).toBe(false);
    expect([...dialog.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual(["/deliveries"]);
    expect(host.querySelector('a[routerLink="/profile"]')).not.toBeNull();
    expect(host.querySelector(".pi-sign-out")).toBeNull();
    state.set(authenticatedBuyer(["catalog.read", "buyer.order.read"]));
    fixture.detectChanges();
    expect(dock.querySelector("button")).toBeNull();
    expect(dialog.querySelector("a")).toBeNull();
  });

  it("does not show My deliveries to an eligible Buyer without tracking permission", () => {
    const { fixture } = createShell(authenticatedBuyer(["buyer.sales.read"]));

    expect(deliveriesLink(fixture)).toBeUndefined();
  });

  it("shows My deliveries when the active Buyer session has the canonical tracking permission", () => {
    const { fixture } = createShell(authenticatedBuyer([TRACKING_READ]));

    expect(deliveriesLink(fixture)).toBeDefined();
  });

  it("hides My deliveries when the current session no longer has authority", () => {
    const { fixture, state } = createShell(authenticatedBuyer([TRACKING_READ]));
    expect(deliveriesLink(fixture)).toBeDefined();

    state.set({ status: "invalidated" });
    fixture.detectChanges();

    expect(deliveriesLink(fixture)).toBeUndefined();
  });

  it("shows separate Buyer pages only from capabilities returned for the active session", () => {
    const { fixture } = createShell(
      authenticatedBuyer([
        "catalog.read",
        "payment.read",
        "buyer.sales.read",
        "buyer.order.read",
        "document.read",
        TRACKING_READ,
      ]),
    );

    const links = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLAnchorElement>(
        ".buyer-navigation a[href]",
      ),
    );
    const targets = links.map((link) => link.getAttribute("href"));
    expect(targets).toEqual([
      "/catalog",
      "/requests",
      "/orders",
      "/deliveries",
      "/wallet",
      "/messages",
      "/documents",
    ]);
    expect(new Set(targets).size).toBe(targets.length);
    expect(links.map((link) => link.textContent?.trim())).toEqual([
      "Catalog",
      "My requests",
      "My orders",
      "My deliveries",
      "My wallet",
      "Messages",
      "Documents",
    ]);
  });

  it("does not expose capability navigation from role names or incomplete scope", () => {
    const { fixture, state } = createShell(
      authenticatedBuyer(["catalog.read", "buyer.sales.read"]),
    );
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '.buyer-navigation a[href="/catalog"]',
      ),
    ).not.toBeNull();

    state.set({
      status: "authenticated",
      session: {
        surface: "PORTAL",
        membership: {
          roles: ["BUYER"],
          permissions: ["catalog.read", "buyer.sales.read"],
        },
      } as SessionResponse,
    });
    fixture.detectChanges();

    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '.buyer-navigation a[href]',
      ),
    ).toBeNull();
  });

  it("matches subroutes for primary and secondary destinations and sets aria-current", async () => {
    @Component({ standalone: true, template: "" })
    class DummyPortalRouteComponent {}

    const { fixture } = createShell(
      authenticatedBuyer([
        "catalog.read",
        "buyer.sales.read",
        "buyer.order.read",
        TRACKING_READ,
      ]),
      [{ path: "**", component: DummyPortalRouteComponent }],
    );
    const router = TestBed.inject(Router);
    const host = fixture.nativeElement as HTMLElement;

    await router.navigateByUrl("/catalog/item-1");
    fixture.detectChanges();
    const catalogDesktop = host.querySelector('.buyer-navigation a[href="/catalog"]')!;
    const catalogDock = host.querySelector('.buyer-dock a[href="/catalog"]')!;
    const homeDock = host.querySelector('.buyer-dock a[href="/home"]')!;
    const moreButton = host.querySelector<HTMLButtonElement>(".buyer-dock button")!;
    expect(catalogDesktop.classList.contains("active")).toBe(true);
    expect(catalogDesktop.getAttribute("aria-current")).toBe("page");
    expect(catalogDock.classList.contains("active")).toBe(true);
    expect(homeDock.classList.contains("active")).toBe(false);
    expect(moreButton.classList.contains("active")).toBe(false);

    await router.navigateByUrl("/orders/order-1");
    fixture.detectChanges();
    const ordersDesktop = host.querySelector('.buyer-navigation a[href="/orders"]')!;
    const ordersDock = host.querySelector('.buyer-dock a[href="/orders"]')!;
    expect(ordersDesktop.classList.contains("active")).toBe(true);
    expect(ordersDesktop.getAttribute("aria-current")).toBe("page");
    expect(ordersDock.classList.contains("active")).toBe(true);

    await router.navigateByUrl("/deliveries/del-1");
    fixture.detectChanges();
    const deliveriesSheetLink = host.querySelector('.buyer-more nav a[href="/deliveries"]')!;
    expect(moreButton.classList.contains("active")).toBe(true);
    expect(moreButton.getAttribute("aria-current")).toBe("page");
    expect(deliveriesSheetLink.classList.contains("active")).toBe(true);
    expect(deliveriesSheetLink.getAttribute("aria-current")).toBe("page");

    await router.navigateByUrl("/requests/new");
    fixture.detectChanges();
    const requestsSheetLink = host.querySelector('.buyer-more nav a[href="/requests"]')!;
    expect(moreButton.classList.contains("active")).toBe(true);
    expect(moreButton.getAttribute("aria-current")).toBe("page");
    expect(requestsSheetLink.classList.contains("active")).toBe(true);
    expect(requestsSheetLink.getAttribute("aria-current")).toBe("page");
  });

  it("closes the Más sheet on Escape and returns focus to the Más trigger button", async () => {
    @Component({ standalone: true, template: "" })
    class DummyPortalRouteComponent {}

    const { fixture } = createShell(
      authenticatedBuyer(["catalog.read", "buyer.order.read", TRACKING_READ]),
      [{ path: "**", component: DummyPortalRouteComponent }],
    );
    const router = TestBed.inject(Router);
    const host = fixture.nativeElement as HTMLElement;
    const moreButton = host.querySelector<HTMLButtonElement>(".buyer-dock button")!;
    const dialog = host.querySelector<HTMLDialogElement>("#buyer-more")!;

    moreButton.focus();
    moreButton.click();
    fixture.detectChanges();
    expect(dialog.open).toBe(true);
    expect(moreButton.getAttribute("aria-expanded")).toBe("true");

    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    fixture.detectChanges();
    expect(dialog.open).toBe(false);
    expect(moreButton.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(moreButton);

    moreButton.click();
    fixture.detectChanges();
    expect(dialog.open).toBe(true);

    await router.navigateByUrl("/deliveries/del-1");
    fixture.detectChanges();
    expect(dialog.open).toBe(false);
  });
});
