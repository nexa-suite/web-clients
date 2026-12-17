import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, provideRouter } from "@angular/router";
import {
  NexaApiError,
  type SessionResponse,
  type WorkspacePreviewResponse,
} from "@nexa/api";
import { Subject } from "rxjs";
import { PortalBuyerEligibilityService } from "../../../customer-buyer-relationships/application/public-api";
import { PortalSessionStore } from "../../application/public-api";
import { AccessPageComponent } from "./access-page.component";

describe("AccessPageComponent sign-in", () => {
  async function beginSignIn() {
    const preview = new Subject<WorkspacePreviewResponse>();
    const authentication = new Subject<SessionResponse>();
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
            signIn,
            previewWorkspace: () => preview,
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
    input("portal-workspace", "disposable-space");
    submit();
    await fixture.whenStable();
    return {
      fixture,
      element,
      field,
      input,
      submit,
      preview,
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
      "No se pudieron verificar tus datos y tu espacio. Revísalos e inténtalo de nuevo.",
    ],
  ])(
    "keeps the workspace and identity after a sign-in rejection",
    async (error, expected) => {
      const {
        fixture,
        element,
        field,
        input,
        submit,
        preview,
        authentication,
        signIn,
      } = await beginSignIn();
      expect(
        element.querySelector('[role="status"]')?.textContent?.trim(),
      ).toBe("Comprobando tu espacio…");
      expect(signIn).not.toHaveBeenCalled();

      preview.next({ recognized: true, loginAvailable: true });
      await vi.waitFor(() => {
        expect(
          element.querySelector('[role="status"]')?.textContent?.trim(),
        ).toBe("Iniciando sesión…");
      });
      expect(signIn).toHaveBeenCalledOnce();

      authentication.error(error);
      await vi.waitFor(() => {
        expect(
          element.querySelector('[role="alert"]')?.textContent?.trim(),
        ).toBe(expected);
      });
      expect(field("portal-identifier").value).toBe("buyer@example.test");
      expect(field("portal-password").value).toBe("");

      input("portal-password", "next synthetic password");
      submit();
      await fixture.whenStable();
      expect(field("portal-workspace").value).toBe("disposable-space");
    },
  );

  it("keeps the workspace ready to retry when its preview is rate limited", async () => {
    const { element, field, preview, signIn } = await beginSignIn();
    preview.error(new NexaApiError("rate-limited", 429, null));
    await vi.waitFor(() => {
      expect(element.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
        "Demasiadas consultas del espacio. Espera unos minutos antes de volver a intentarlo.",
      );
    });
    expect(field("portal-workspace").value).toBe("disposable-space");
    expect(field("portal-workspace").disabled).toBe(false);
    expect(signIn).not.toHaveBeenCalled();
  });
});
