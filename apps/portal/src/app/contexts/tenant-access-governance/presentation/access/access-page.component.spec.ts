import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, provideRouter } from "@angular/router";
import {
  NexaApiError,
  type BrowserSignInResult,
  type AccessContextResponse,
} from "@nexa/api";
import { Subject } from "rxjs";
import { PortalBuyerEligibilityService } from "../../../customer-buyer-relationships/application/public-api";
import { PortalSessionStore } from "../../application/public-api";
import { AccessPageComponent } from "./access-page.component";

describe("AccessPageComponent sign-in", () => {
  async function beginSignIn() {
    const authentication = new Subject<BrowserSignInResult>();
    const signIn = vi.fn(() => authentication);
    TestBed.configureTestingModule({
      imports: [AccessPageComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { data: {} } } },
        { provide: PortalBuyerEligibilityService, useValue: {} },
        {
          provide: PortalSessionStore,
          useValue: {
            identitySignIn: signIn,
            signOutError: signal(""),
            session: signal(null),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(AccessPageComponent);
    const element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    await fixture.whenStable();
    const field = (id: string) =>
      element.querySelector<HTMLInputElement>(`nexa-text-field#${id} input`)!;
    const input = (id: string, value: string) => {
      field(id).value = value;
      field(id).dispatchEvent(new Event("input", { bubbles: true }));
    };
    const submit = () =>
      element
        .querySelector("form")!
        .dispatchEvent(
          new SubmitEvent("submit", { bubbles: true, cancelable: true }),
        );

    input("portal-identifier", "buyer@example.test");
    input("portal-password", "synthetic password");
    submit();
    await fixture.whenStable();
    return {
      fixture,
      element,
      field,
      input,
      submit,
      authentication,
      signIn,
    };
  }

  it.each([
    [
      new NexaApiError("rate-limited", 429, null),
      "Demasiados intentos de inicio de sesión. Espera unos minutos antes de volver a intentarlo.",
    ],
    [
      new NexaApiError("unauthenticated", 401, {
        detail: "Private provider diagnostics",
      }),
      "No se pudieron verificar tus credenciales. Revísalas e inténtalo de nuevo.",
    ],
  ])(
    "keeps the identity and clears the password after a sign-in rejection",
    async (error, expected) => {
      const {
        fixture,
        element,
        field,
        input,
        submit,
          authentication,
        signIn,
      } = await beginSignIn();
      expect(element.querySelector('[role="status"]')?.textContent?.trim()).toBe("Iniciando sesión…");
      expect(signIn).toHaveBeenCalledWith({ identifier: "buyer@example.test", password: "synthetic password" });
      expect(element.querySelector("#portal-workspace")).toBeNull();

      authentication.error(error);
      await vi.waitFor(() => {
        expect(
          element.querySelector('[role="alert"]')?.textContent?.trim(),
        ).toBe(expected);
      });
      expect(field("portal-identifier").value).toBe("buyer@example.test");
      expect(field("portal-password").value).toBe("");

    },
  );

  it("shows only authorized supplier contexts after identity validation", async () => {
    const { element, authentication } = await beginSignIn();
    const option: AccessContextResponse = {
      membershipId: "member", tenantId: "supplier", tenantName: "Supplier", tenantSlug: "supplier",
      workspaceId: "workspace", workspaceName: "Buyer", workspaceSlug: "buyer-workspace",
    };
    authentication.next({ outcome: "CONTEXT_SELECTION_REQUIRED", accessContexts: [option] });
    await vi.waitFor(() => {
      expect(element.querySelector('[data-testid="buyer-access-context"]')?.textContent).toContain("Supplier");
    });
    expect(element.querySelector("#portal-password")).toBeNull();
  });

  it("reports when identity has no eligible workspace", async () => {
    const { element, authentication, field } = await beginSignIn();
    authentication.next({ outcome: "NO_WORK_CONTEXT" });
    await vi.waitFor(() => {
      expect(element.querySelector('[role="alert"]')?.textContent?.trim()).toBe("Tu cuenta no tiene espacios de compra disponibles.");
    });
    expect(field("portal-password").value).toBe("");
  });
});
