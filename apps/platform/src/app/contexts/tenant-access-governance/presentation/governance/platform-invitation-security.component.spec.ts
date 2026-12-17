import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import {
  NexaApiError,
  NexaTenantAccessGovernanceApi,
  type TenantSecuritySettings,
} from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
} from "../../application/public-api";
import { PlatformInvitationSecurityComponent } from "./platform-invitation-security.component";

describe("PlatformInvitationSecurityComponent", () => {
  const baseline: TenantSecuritySettings = {
    passwordMinLength: 12,
    sessionDurationMinutes: 245,
    invitationExpirationHours: 48,
    requiredEmailDomain: null,
    version: 3,
  };

  async function setup(role = "TENANT_ADMIN") {
    const lease = signal<PlatformSessionLease>({
      epoch: 1,
      scope: {
        userId: "user-1",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        membershipId: "admin-1",
        surface: "PLATFORM",
      },
    });
    const api = {
      getSecuritySettings: vi.fn(() => of(baseline)),
      updateSecuritySettings: vi.fn(() => of({ body: baseline })),
    };
    TestBed.configureTestingModule({
      imports: [PlatformInvitationSecurityComponent],
      providers: [
        provideRouter([]),
        { provide: NexaTenantAccessGovernanceApi, useValue: api },
        {
          provide: PlatformSessionStore,
          useValue: {
            captureSessionLease: lease,
            isSessionLeaseCurrent: (candidate: PlatformSessionLease) =>
              candidate === lease(),
            state: () => {
              const { scope } = lease();
              return {
                status: "authenticated",
                session: {
                  surface: "PLATFORM",
                  user: { userId: scope.userId },
                  tenant: { tenantId: scope.tenantId },
                  workspace: { workspaceId: scope.workspaceId },
                  membership: {
                    membershipId: scope.membershipId,
                    roles: [role],
                    permissions: [
                      "tenant.security.manage",
                      "tenant.workspace.manage",
                    ],
                  },
                },
              };
            },
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(
      PlatformInvitationSecurityComponent,
    );
    const element: HTMLElement = fixture.nativeElement;
    const render = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const field = (name: string) =>
      element.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    const edit = async (name: string, value: string) => {
      const input = field(name);
      input.value = value;
      input.dispatchEvent(new Event("input"));
      await render();
    };
    const submit = () =>
      element.querySelector<HTMLButtonElement>("button[type=submit]")!;
    await render();
    return { api, lease, element, render, field, edit, submit };
  }

  it("validates the form and keeps the server session duration out of the form", async () => {
    const { api, element, render, field, edit, submit } = await setup();
    expect(api.getSecuritySettings).toHaveBeenCalledOnce();
    expect(submit().disabled).toBe(true);
    expect(element.querySelectorAll("input")).toHaveLength(3);
    expect(element.textContent).not.toContain("245");

    await edit("passwordMinLength", "11");
    expect(field("passwordMinLength").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(submit().disabled).toBe(true);
    await edit("passwordMinLength", "73");
    expect(field("passwordMinLength").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(submit().disabled).toBe(true);
    await edit("passwordMinLength", "14");
    await edit("requiredEmailDomain", "@example.test");
    expect(field("requiredEmailDomain").getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(submit().disabled).toBe(true);

    await edit("requiredEmailDomain", "  Example.TEST ");
    await edit("invitationExpirationHours", "36");
    const update = {
      passwordMinLength: 14,
      requiredEmailDomain: "example.test",
      invitationExpirationHours: 36,
      sessionDurationMinutes: 245,
    };
    api.updateSecuritySettings.mockReturnValueOnce(
      of({ body: { ...update, version: 4 } }),
    );
    submit().click();
    await render();

    expect(api.updateSecuritySettings).toHaveBeenCalledWith(update, 3);
    expect(field("requiredEmailDomain").value).toBe("example.test");
    expect(element.querySelector("[role=status]")?.textContent).toContain(
      "Configuración de invitaciones guardada.",
    );
    expect(submit().disabled).toBe(true);
  });

  it("requires a server reload after conflict and supports clearing a domain", async () => {
    const { api, element, render, field, edit, submit } = await setup();
    await edit("invitationExpirationHours", "36");
    api.updateSecuritySettings.mockReturnValueOnce(
      throwError(() => new NexaApiError("conflict", 409, null)),
    );
    submit().click();
    await render();

    expect(submit().disabled).toBe(true);
    expect(element.querySelector("[role=alert]")?.textContent).toContain(
      "Otra persona",
    );
    const latest = {
      ...baseline,
      requiredEmailDomain: "existing.test",
      sessionDurationMinutes: 120,
      version: 4,
    };
    api.getSecuritySettings.mockReturnValueOnce(of(latest));
    [...element.querySelectorAll("button")]
      .find((button) =>
        button.textContent?.includes("Cargar valores actuales"),
      )!
      .click();
    await render();

    expect(field("requiredEmailDomain").value).toBe("existing.test");
    expect(field("invitationExpirationHours").value).toBe("48");
    await edit("requiredEmailDomain", "");
    const { version, ...cleared } = { ...latest, requiredEmailDomain: null };
    api.updateSecuritySettings.mockReturnValueOnce(
      of({ body: { ...cleared, version: version + 1 } }),
    );
    submit().click();
    await render();
    expect(api.updateSecuritySettings).toHaveBeenLastCalledWith(cleared, 4);
  });

  it("does not apply a save response from a previous tenant", async () => {
    const { api, lease, element, render, field, edit, submit } = await setup();
    const inFlight = new Subject<{ body: TenantSecuritySettings }>();
    api.updateSecuritySettings.mockReturnValueOnce(inFlight);
    await edit("requiredEmailDomain", "old-tenant.test");
    submit().click();

    api.getSecuritySettings.mockReturnValueOnce(
      of({ ...baseline, requiredEmailDomain: "new-tenant.test" }),
    );
    lease.update((value) => ({
      epoch: 2,
      scope: {
        ...value.scope,
        tenantId: "tenant-2",
        workspaceId: "workspace-2",
      },
    }));
    await render();
    inFlight.next({
      body: { ...baseline, requiredEmailDomain: "old-tenant.test", version: 4 },
    });
    await render();

    expect(field("requiredEmailDomain").value).toBe("new-tenant.test");
    expect(element.textContent).not.toContain(
      "Configuración de invitaciones guardada.",
    );
  });

  it("does not read settings when the technical role is missing", async () => {
    const { api, element } = await setup("COMPANY_OWNER");
    expect(api.getSecuritySettings).not.toHaveBeenCalled();
    expect(element.querySelector("form")).toBeNull();
  });
});
