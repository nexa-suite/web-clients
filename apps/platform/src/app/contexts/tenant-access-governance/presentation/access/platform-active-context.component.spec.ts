import { signal, type WritableSignal } from "@angular/core";
import { TestBed, type ComponentFixture } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import { Subject, of } from "rxjs";
import type { AccessContextResponse, SessionResponse } from "@nexa/api";
import { NexaPlatformClientAccountsApi, NexaSalesCommitmentApi } from "@nexa/api";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
  type PlatformSessionState,
} from "../../application/platform-session.store";
import { PlatformActiveContextComponent } from "./platform-active-context.component";

describe("PlatformActiveContextComponent", () => {
  let fixture: ComponentFixture<PlatformActiveContextComponent>;
  let sessionState: WritableSignal<PlatformSessionState>;
  let sessionStore: {
    state: WritableSignal<PlatformSessionState>;
    captureSessionLease: ReturnType<typeof vi.fn>;
    isSessionLeaseCurrent: ReturnType<typeof vi.fn>;
    listAccessContexts: ReturnType<typeof vi.fn>;
    selectAccessContext: ReturnType<typeof vi.fn>;
  };

  const currentSession: SessionResponse = {
    user: { userId: "user-1", displayName: "Owner" },
    tenant: {
      tenantId: "tenant-1",
      tenantName: "Tenant One",
      tenantSlug: "tenant-one",
    },
    workspace: {
      workspaceId: "workspace-1",
      workspaceName: "Workspace One",
      workspaceSlug: "workspace-one",
    },
    membership: {
      membershipId: "membership-1",
      roles: ["COMPANY_OWNER"],
      permissions: ["tenant.read"],
    },
    surface: "PLATFORM",
  };

  const switchedSession: SessionResponse = {
    user: { userId: "user-1", displayName: "Owner" },
    tenant: {
      tenantId: "tenant-2",
      tenantName: "Tenant Two",
      tenantSlug: "tenant-two",
    },
    workspace: {
      workspaceId: "workspace-2",
      workspaceName: "Workspace Two",
      workspaceSlug: "workspace-two",
    },
    membership: {
      membershipId: "membership-2",
      roles: ["COMPANY_OWNER"],
      permissions: ["tenant.read"],
    },
    surface: "PLATFORM",
  };

  const currentContext: AccessContextResponse = {
    membershipId: "membership-1",
    tenantId: "tenant-1",
    tenantName: "Tenant One",
    tenantSlug: "tenant-one",
    workspaceId: "workspace-1",
    workspaceName: "Workspace One",
    workspaceSlug: "workspace-one",
  };

  const alternateContext: AccessContextResponse = {
    membershipId: "membership-2",
    tenantId: "tenant-2",
    tenantName: "Tenant Two",
    tenantSlug: "tenant-two",
    workspaceId: "workspace-2",
    workspaceName: "Workspace Two",
    workspaceSlug: "workspace-two",
  };

  beforeEach(async () => {
    sessionState = signal<PlatformSessionState>({ status: "idle" });
    const lease: PlatformSessionLease = {
      epoch: 1,
      scope: {
        userId: "user-1",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        membershipId: "membership-1",
        surface: "PLATFORM",
      },
    };
    sessionStore = {
      state: sessionState,
      captureSessionLease: vi.fn(() => lease),
      isSessionLeaseCurrent: vi.fn(() => true),
      listAccessContexts: vi.fn(() => of([currentContext])),
      selectAccessContext: vi.fn(() => of(currentSession)),
    };

    await TestBed.configureTestingModule({
      imports: [PlatformActiveContextComponent],
      providers: [
        provideRouter([]),
        { provide: PlatformSessionStore, useValue: sessionStore },
        { provide: NexaPlatformClientAccountsApi, useValue: { list: () => of({ total: 6 }) } },
        {
          provide: NexaSalesCommitmentApi,
          useValue: {
            listPurchaseRequests: () => of({ items: [], total: 2 }),
            listSalesOrders: () => of({ items: [], total: 3 }),
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(PlatformActiveContextComponent);
  });

  it("lists contexts only after authentication and keeps the single current context selectable", async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    expect(sessionStore.listAccessContexts).not.toHaveBeenCalled();

    sessionState.set({ status: "authenticated", session: currentSession });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(sessionStore.listAccessContexts).toHaveBeenCalledOnce();
    const select = fixture.nativeElement.querySelector(
      '[data-testid="eligible-context-select"]',
    ) as HTMLSelectElement;
    expect(select.labels?.[0]?.textContent?.trim()).toBe(
      "Eligible business context",
    );
    expect(select.value).toBe("membership-1");
    expect(select.options).toHaveLength(2);
    expect(select.options[1].textContent).toContain("Tenant One");
    const submit = fixture.nativeElement.querySelector(
      '[data-testid="select-access-context-button"] button',
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
  });

  it("submits the selected membership through the store and blocks another command while it is pending", async () => {
    sessionStore.listAccessContexts.mockReturnValue(
      of([currentContext, alternateContext]),
    );
    const selection = new Subject<SessionResponse>();
    sessionStore.selectAccessContext.mockImplementation(
      (membershipId: string) => {
        sessionState.set({
          status: "selecting-context",
          session: currentSession,
        });
        return selection.asObservable();
      },
    );

    sessionState.set({ status: "authenticated", session: currentSession });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const select = fixture.nativeElement.querySelector(
      '[data-testid="eligible-context-select"]',
    ) as HTMLSelectElement;
    select.value = "membership-2";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    fixture.detectChanges();
    const form = fixture.nativeElement.querySelector(
      ".context-selection-form",
    ) as HTMLFormElement;
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
    fixture.detectChanges();

    expect(sessionStore.selectAccessContext).toHaveBeenCalledWith(
      "membership-2",
    );
    const submit = fixture.nativeElement.querySelector(
      '[data-testid="select-access-context-button"] button',
    ) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(submit.getAttribute("aria-busy")).toBe("true");

    sessionState.set({ status: "authenticated", session: switchedSession });
    selection.next(switchedSession);
    selection.complete();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(submit.disabled).toBe(false);
    expect(submit.getAttribute("aria-busy")).toBe("false");
  });
  it("returns to sign-in after the active session becomes unavailable", async () => {
    sessionState.set({ status: "unauthenticated" });
    fixture.detectChanges();
    await fixture.whenStable();
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, "navigateByUrl").mockResolvedValue(true);
    const button = fixture.nativeElement.querySelector(
      "nexa-button a",
    ) as HTMLAnchorElement;
    expect(button.textContent).toContain("Return to sign in");
    button.click();
    expect(navigate).toHaveBeenCalledOnce();
    const target = navigate.mock.calls[0][0];
    expect(
      typeof target === "string" ? target : router.serializeUrl(target),
    ).toBe("/sign-in");
  });

  it("shows an explicit empty-workspace guidance state when no Platform module permissions are granted", async () => {
    sessionState.set({
      status: "authenticated",
      session: {
        ...currentSession,
        membership: {
          membershipId: "membership-1",
          roles: [],
          permissions: [],
        },
      },
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const emptyState = fixture.nativeElement.querySelector(
      '[data-testid="platform-empty-workspace-state"]',
    ) as HTMLElement | null;
    expect(emptyState).not.toBeNull();
    expect(emptyState?.textContent).toContain(
      "No operational areas are enabled for this membership yet",
    );
  });

  it("renders workspace shortcut cards only for API-permitted Platform areas", async () => {
    sessionState.set({
      status: "authenticated",
      session: {
        ...currentSession,
        membership: {
          membershipId: "membership-1",
          roles: ["SALES"],
          permissions: ["sales.purchase_request.read", "client.read"],
        },
      },
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const shortcuts = fixture.nativeElement.querySelector(
      '[data-testid="authorized-workspace-areas"]',
    ) as HTMLElement;
    expect(shortcuts.textContent).toContain("Purchase requests");
    expect(shortcuts.textContent).toContain("Client accounts");
    expect(shortcuts.textContent).not.toContain("Inventory");
    const disclosure = shortcuts.querySelector(
      "details.workspace-areas-disclosure",
    ) as HTMLDetailsElement | null;
    expect(disclosure).not.toBeNull();
    expect(disclosure?.open).toBe(false);
    expect(disclosure?.textContent).toContain(
      "Explorar todos los módulos del espacio",
    );
    const overview: HTMLElement = fixture.nativeElement.querySelector(".commercial-overview");
    expect(overview.textContent).toContain("6");
    expect(overview.textContent).toContain("Solicitudes por revisar");
    expect(overview.textContent).not.toContain("Pedidos en preparación");
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="platform-empty-workspace-state"]',
      ),
    ).toBeNull();
  });

  it("renders setup banner at top and workspace areas expanded for Tenant Admin", async () => {
    sessionState.set({
      status: "authenticated",
      session: {
        ...currentSession,
        membership: {
          membershipId: "membership-admin",
          roles: ["TENANT_ADMIN"],
          permissions: ["tenant.workspace.manage", "tenant.member.read"],
        },
      },
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector(".commercial-overview"),
    ).toBeNull();
    const setupEntry = fixture.nativeElement.querySelector(
      ".setup-entry",
    ) as HTMLElement | null;
    expect(setupEntry).not.toBeNull();
    expect(setupEntry?.textContent).toContain(
      "Administración técnica del espacio",
    );
    const shortcuts = fixture.nativeElement.querySelector(
      '[data-testid="authorized-workspace-areas"]',
    ) as HTMLElement;
    expect(
      shortcuts.querySelector("details.workspace-areas-disclosure"),
    ).toBeNull();
    expect(shortcuts.querySelector(".workspace-areas-grid")).not.toBeNull();
  });

  it("renders supervised commercial dashboard on landing for Business Operations Manager", async () => {
    sessionState.set({
      status: "authenticated",
      session: {
        ...currentSession,
        membership: {
          membershipId: "membership-bom",
          roles: ["BUSINESS_OPERATIONS_MANAGER"],
          permissions: ["sales.order.supervised.read", "client.credit.configuration.manage"],
        },
      },
    });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const overview: HTMLElement | null =
      fixture.nativeElement.querySelector(".commercial-overview");
    expect(overview).not.toBeNull();
    expect(overview?.textContent).toContain("Supervisión comercial");
  });
});
