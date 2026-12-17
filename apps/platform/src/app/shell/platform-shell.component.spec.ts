import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import { Component, signal } from "@angular/core";
import { NexaOrganizationProfileApi } from "@nexa/api";
import { EMPTY } from "rxjs";
import type { SessionResponse } from "@nexa/api";
import { PlatformShellComponent } from "./platform-shell.component";

function setSession(
  fixture: ComponentFixture<PlatformShellComponent>,
  session: SessionResponse,
): void {
  fixture.componentRef.setInput("session", {
    ...session,
    surface: session.surface ?? "PLATFORM",
    user: { userId: "user-1", ...session.user },
    tenant: { tenantId: "tenant-1", ...session.tenant },
    workspace: { workspaceId: "workspace-1", ...session.workspace },
    membership: { membershipId: "membership-1", ...session.membership },
  } satisfies SessionResponse);
}

describe("PlatformShellComponent", () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PlatformShellComponent],
      providers: [
        provideRouter([]),
        { provide: NexaOrganizationProfileApi, useValue: { brandRevision: signal(0), brand: () => EMPTY } },
      ],
    }).compileComponents();
  });

  it("renders neutral shell chrome and an authenticated route outlet without session claims", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("Nexa Platform");
    expect(fixture.nativeElement.querySelector("nexa-logo")).not.toBeNull();
    expect(fixture.nativeElement.querySelector("router-outlet")).not.toBeNull();
    expect(fixture.nativeElement.querySelector("nexa-button")).toBeNull();
    expect(fixture.nativeElement.textContent).not.toContain(
      "Active business context",
    );
  });

  it("renders only the identity and business context returned by the session", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    const session: SessionResponse = {
      user: { displayName: "Alex Rivera", email: "alex@example.test" },
      tenant: { tenantSlug: "north-distribution" },
      workspace: { workspaceSlug: "main" },
    };
    setSession(fixture, session);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("Alex Rivera");
    expect(fixture.nativeElement.textContent).toContain(
      "Active business context",
    );
    expect(fixture.nativeElement.textContent).toContain(
      "Tenant: north-distribution",
    );
    expect(fixture.nativeElement.textContent).toContain("Workspace: main");
    expect(
      fixture.nativeElement.querySelector(
        'nav[aria-label="Platform navigation"]',
      ),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector("nexa-button")?.textContent,
    ).toContain("Sign out");
  });

  it("uses server session names for the active business context when present", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      tenant: {
        tenantName: "North Distribution",
        tenantSlug: "north-distribution",
      },
      workspace: { workspaceName: "Main Warehouse", workspaceSlug: "main" },
    } satisfies SessionResponse);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      "Tenant: North Distribution (north-distribution)",
    );
    expect(fixture.nativeElement.textContent).toContain(
      "Workspace: Main Warehouse (main)",
    );
  });

  it("shows the operational overview link only for an API-returned supported read permission", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      membership: { roles: ["LOGISTICS"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        'a[href="/operations/overview"]',
      ),
    ).toBeNull();

    setSession(fixture, {
      membership: { permissions: ["dispatch.read"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        'a[href="/operations/overview"]',
      )?.textContent,
    ).toContain("Operations overview");
  });

  it("shows Sales and Fulfillment links from API permission hints, never from role names", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      membership: { roles: ["SALES_MANAGER", "WAREHOUSE_OPERATOR"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        'nav[aria-label="Platform navigation"]',
      ),
    ).toBeNull();

    setSession(fixture, {
      membership: {
        permissions: ["sales.purchase_request.read", "fulfillment.read"],
      },
    } satisfies SessionResponse);
    fixture.detectChanges();

    const navigation = fixture.nativeElement.querySelector(
      'nav[aria-label="Platform navigation"]',
    ) as HTMLElement;
    expect(
      navigation.querySelector('a[href="/sales/purchase-requests"]')
        ?.textContent,
    ).toContain("Purchase requests");
    expect(
      navigation.querySelector('a[href="/fulfillment-delivery"]')
        ?.textContent,
    ).toContain("Fulfillment");
    expect(
      navigation.querySelector('a[href="/operations/overview"]'),
    ).toBeNull();
  });

  it("does not treat the unsupported sales.read string as Sales authorization", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      membership: { permissions: ["sales.read"] },
    } satisfies SessionResponse);
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(
        'a[href="/sales/purchase-requests"]',
      ),
    ).toBeNull();
  });

  it("shows credit configuration from Platform surface and its dedicated API permission hint", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    const link = () => fixture.nativeElement.querySelector('a[href="/credit-configuration"]');

    setSession(fixture, {
      surface: "PLATFORM",
      membership: { roles: ["BUSINESS_OPERATIONS_MANAGER"], permissions: ["client.credit.manage"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()).toBeNull();

    setSession(fixture, {
      surface: "PLATFORM",
      membership: { roles: ["TENANT_ADMIN"], permissions: ["client.credit.configuration.manage"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()).toBeNull();

    setSession(fixture, {
      surface: "PLATFORM",
      membership: { roles: ["COMPANY_OWNER"], permissions: ["client.credit.configuration.manage"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()?.textContent).toContain("Credit configuration");

    setSession(fixture, {
      surface: "PORTAL",
      membership: { roles: ["COMPANY_OWNER"], permissions: ["client.credit.configuration.manage"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()).toBeNull();
  });

  it("shows wallet refund navigation only for Platform sessions with reconciliation permission", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    const link = () =>
      fixture.nativeElement.querySelector('a[href="/wallet-refunds"]');

    setSession(fixture, {
      surface: "PLATFORM",
      membership: {
        roles: ["SALES"],
        permissions: [],
      },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()).toBeNull();

    setSession(fixture, {
      surface: "PLATFORM",
      membership: {
        roles: ["BUSINESS_OPERATIONS_MANAGER"],
        permissions: ["payment.reconcile"],
      },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()?.textContent).toContain("Wallet refunds");

    setSession(fixture, {
      surface: "PORTAL",
      membership: {
        roles: ["COMPANY_OWNER"],
        permissions: ["payment.reconcile"],
      },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()).toBeNull();
  });

  it("gates workforce and role navigation independently by returned permissions", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      membership: { roles: ["TENANT_ADMINISTRATOR", "COMPANY_OWNER"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    const link = (path: string) =>
      fixture.nativeElement.querySelector(`a[href="${path}"]`);
    expect(link("/organization/access")).toBeNull();
    expect(link("/organization/roles")).toBeNull();

    setSession(fixture, {
      membership: { permissions: ["tenant.member.read"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link("/organization/access")).not.toBeNull();
    expect(link("/organization/roles")).toBeNull();

    setSession(fixture, {
      membership: { permissions: ["tenant.role.read"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link("/organization/access")).toBeNull();
    expect(link("/organization/roles")).not.toBeNull();
  });

  it("shows Warehouse grant navigation only for supported Platform roles with the returned permission", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    const link = () => fixture.nativeElement.querySelector(
      'a[href="/organization/warehouse-access"]',
    );

    setSession(fixture, {
      surface: "PLATFORM",
      membership: { roles: ["LOGISTICS"], permissions: ["tenant.role.assign"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()).toBeNull();

    setSession(fixture, {
      surface: "PLATFORM",
      membership: { roles: ["TENANT_ADMIN"], permissions: ["tenant.role.assign"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()?.textContent).toContain("Warehouse access");

    setSession(fixture, {
      surface: "PLATFORM",
      membership: { roles: ["TENANT_ADMIN"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()).toBeNull();

    setSession(fixture, {
      surface: "PORTAL",
      membership: { roles: ["COMPANY_OWNER"], permissions: ["tenant.role.assign"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()).toBeNull();
  });

  it("shows support-consent navigation only for the active Company Owner role", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    const link = () => fixture.nativeElement.querySelector(
      'a[href="/organization/support-consents"]',
    );

    setSession(fixture, {
      surface: "PLATFORM",
      membership: { roles: ["COMPANY_OWNER"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()?.textContent).toContain("Support consent");

    setSession(fixture, {
      surface: "PLATFORM",
      membership: { roles: ["TENANT_ADMIN"], permissions: ["tenant:read"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()).toBeNull();

    setSession(fixture, {
      surface: "PORTAL",
      membership: { permissions: ["tenant:read"] },
    } satisfies SessionResponse);
    fixture.detectChanges();
    expect(link()).toBeNull();
  });

  it("uses the returned email when the session has no display name", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      user: { email: "alex@example.test" },
    } satisfies SessionResponse);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("alex@example.test");
  });

  it("emits sign out without applying session or authorization behavior", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      user: { displayName: "Alex Rivera" },
    } satisfies SessionResponse);
    const signOut = vi.fn();
    fixture.componentInstance.signOut.subscribe(signOut);
    fixture.detectChanges();

    const button = fixture.nativeElement.querySelector(
      "nexa-button button",
    ) as HTMLButtonElement;
    button.click();

    expect(signOut).toHaveBeenCalledOnce();
  });

  it("does not render duplicate navigation targets when active API capabilities overlap", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      membership: {
        roles: ["COMPANY_OWNER", "BUSINESS_OPERATIONS_MANAGER"],
        permissions: [
          "tenant.member.read",
          "tenant.role.read",
          "tenant.role.assign",
          "client.credit.configuration.manage",
          "payment.reconcile",
          "document.read",
          "document.generate",
          "sales.order.read",
          "sales.purchase_request.read",
          "fulfillment.read",
          "dispatch.read",
          "logistics.read",
        ],
      },
    });
    fixture.detectChanges();

    const links = Array.from(
      fixture.nativeElement.querySelectorAll(
        'nav[aria-label="Platform navigation"] a[href]',
      ),
    ) as HTMLAnchorElement[];
    const targets = links.map((link) => link.getAttribute("href"));
    expect(new Set(targets).size).toBe(targets.length);
  });

  it("toggles compact sidebar mode and opens/closes the mobile navigation drawer", () => {
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      user: { displayName: "Alex Rivera" },
      tenant: { tenantName: "North Distribution", tenantSlug: "north-distribution" },
      workspace: { workspaceName: "Main", workspaceSlug: "main" },
      membership: { permissions: ["sales.purchase_request.read"] },
    });
    fixture.detectChanges();

    const collapseToggle = fixture.nativeElement.querySelector(
      ".platform-shell__collapse-toggle",
    ) as HTMLButtonElement;
    const initialExpanded = collapseToggle.getAttribute("aria-expanded");
    expect(initialExpanded === "true" || initialExpanded === "false").toBe(true);
    collapseToggle.click();
    fixture.detectChanges();
    const toggledExpanded = collapseToggle.getAttribute("aria-expanded");
    expect(toggledExpanded).not.toBe(initialExpanded);
    expect(
      fixture.nativeElement.querySelector(".platform-shell--compact") !== null,
    ).toBe(toggledExpanded === "false");
    collapseToggle.click();
    fixture.detectChanges();
    expect(collapseToggle.getAttribute("aria-expanded")).toBe(initialExpanded);

    const mobileTrigger = fixture.nativeElement.querySelector(
      '[data-testid="platform-mobile-nav-trigger"]',
    ) as HTMLButtonElement;
    mobileTrigger.click();
    fixture.detectChanges();
    const dialog = fixture.nativeElement.querySelector(
      "#platform-mobile-nav-dialog",
    ) as HTMLDialogElement | null;
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Purchase requests");

    dialog?.dispatchEvent(new Event("cancel", { cancelable: true }));
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector("#platform-mobile-nav-dialog"),
    ).toBeNull();
  });
});

@Component({ standalone: true, template: "" })
class DummyPlatformRouteComponent {}

describe("PlatformShellComponent active route and focus management", () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PlatformShellComponent],
      providers: [
        provideRouter([{ path: "**", component: DummyPlatformRouteComponent }]),
        { provide: NexaOrganizationProfileApi, useValue: { brandRevision: signal(0), brand: () => EMPTY } },
      ],
    }).compileComponents();
  });

  it("activates the most specific authorized area and sets aria-current='page' on subroutes", async () => {
    const router = TestBed.inject(Router);
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      membership: {
        permissions: [
          "document.read",
          "document.generate",
          "catalog.read",
          "catalog.product.manage",
          "sales.purchase_request.read",
          "sales.order.read",
        ],
      },
    });
    fixture.detectChanges();

    const link = (href: string) =>
      fixture.nativeElement.querySelector(
        `nav[aria-label="Platform navigation"] a[href="${href}"]`,
      ) as HTMLAnchorElement;
    const isActive = (href: string) => {
      const anchor = link(href);
      return (
        anchor.classList.contains("platform-shell__navigation-link--active") &&
        anchor.getAttribute("aria-current") === "page"
      );
    };

    await router.navigateByUrl("/documents/doc-1");
    fixture.detectChanges();
    expect(isActive("/documents")).toBe(true);
    expect(isActive("/documents/order-summary")).toBe(false);

    await router.navigateByUrl("/documents/order-summary");
    fixture.detectChanges();
    expect(isActive("/documents/order-summary")).toBe(true);
    expect(isActive("/documents")).toBe(false);

    await router.navigateByUrl("/catalog/products/sku-1");
    fixture.detectChanges();
    expect(isActive("/catalog")).toBe(true);
    expect(isActive("/catalog/manage")).toBe(false);

    await router.navigateByUrl("/catalog/families/fam-1");
    fixture.detectChanges();
    expect(isActive("/catalog")).toBe(true);
    expect(isActive("/catalog/manage")).toBe(false);

    await router.navigateByUrl("/catalog/manage");
    fixture.detectChanges();
    expect(isActive("/catalog/manage")).toBe(true);
    expect(isActive("/catalog")).toBe(false);

    await router.navigateByUrl("/sales/purchase-requests/pr-1");
    fixture.detectChanges();
    expect(isActive("/sales/purchase-requests")).toBe(true);

    await router.navigateByUrl("/sales/orders/so-1");
    fixture.detectChanges();
    expect(isActive("/sales/orders")).toBe(true);
  });

  it("closes the mobile drawer on Escape and restores focus to the trigger, and closes on NavigationEnd", async () => {
    const router = TestBed.inject(Router);
    const fixture = TestBed.createComponent(PlatformShellComponent);
    setSession(fixture, {
      user: { displayName: "Alex Rivera" },
      membership: { permissions: ["document.read"] },
    });
    fixture.detectChanges();

    const mobileTrigger = fixture.nativeElement.querySelector(
      '[data-testid="platform-mobile-nav-trigger"]',
    ) as HTMLButtonElement;
    mobileTrigger.focus();
    mobileTrigger.click();
    fixture.detectChanges();

    const dialog = fixture.nativeElement.querySelector(
      "#platform-mobile-nav-dialog",
    ) as HTMLDialogElement;
    expect(dialog).not.toBeNull();

    dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector("#platform-mobile-nav-dialog"),
    ).toBeNull();
    expect(document.activeElement).toBe(mobileTrigger);

    mobileTrigger.click();
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector("#platform-mobile-nav-dialog"),
    ).not.toBeNull();

    await router.navigateByUrl("/documents/doc-1");
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector("#platform-mobile-nav-dialog"),
    ).toBeNull();
  });
});
