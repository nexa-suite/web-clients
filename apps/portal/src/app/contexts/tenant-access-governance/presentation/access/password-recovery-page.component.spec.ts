import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, provideRouter } from "@angular/router";
import { NexaApiError, NexaAuthenticationApi } from "@nexa/api";
import { of, throwError } from "rxjs";
import { PasswordRecoveryPageComponent } from "./password-recovery-page.component";

function setup(reset: boolean, path: string) {
  window.history.replaceState(null, "", path);
  const api = { requestPasswordReset: vi.fn(), resetPassword: vi.fn() };
  TestBed.configureTestingModule({
    imports: [PasswordRecoveryPageComponent],
    providers: [
      provideRouter([]),
      { provide: ActivatedRoute, useValue: { snapshot: { data: { reset } } } },
      { provide: NexaAuthenticationApi, useValue: api },
    ],
  });
  const fixture = TestBed.createComponent(PasswordRecoveryPageComponent);
  fixture.detectChanges();
  const page = fixture.nativeElement as HTMLElement;
  function fill(id: string, value: string) {
    const input = page.querySelector<HTMLInputElement>("#" + id)!;
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function submit() {
    page
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
    fixture.detectChanges();
  }
  return { api, page, fill, submit };
}

describe("PasswordRecoveryPageComponent", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("uses the Portal surface and returns a generic confirmation", () => {
    const { api, page, fill, submit } = setup(false, "/forgot-password");
    api.requestPasswordReset.mockReturnValue(
      throwError(() => new NexaApiError("not-found", 404, null)),
    );
    fill("portal-recovery-email", "buyer@example.test");
    submit();

    expect(api.requestPasswordReset).toHaveBeenCalledWith({
      email: "buyer@example.test",
      surface: "PORTAL",
    });
    expect(page.querySelector('[role="status"]')?.textContent).toContain(
      "Si el correo corresponde",
    );
  });

  it("keeps the token in memory after removing it from the URL", () => {
    const { api, page, fill, submit } = setup(
      true,
      "/reset-password?token=stale#token=fixture-reset-token",
    );
    api.resetPassword.mockReturnValue(of(undefined));
    expect(window.location.pathname).toBe("/reset-password");
    expect(window.location.search + window.location.hash).toBe("");
    expect(page.textContent).not.toContain("fixture-reset-token");

    fill("portal-new-password", "Fixture-long-passphrase");
    fill("portal-confirm-password", "Different-long-passphrase");
    submit();
    expect(api.resetPassword).not.toHaveBeenCalled();

    fill("portal-confirm-password", "Fixture-long-passphrase");
    submit();
    expect(api.resetPassword).toHaveBeenCalledWith({
      token: "fixture-reset-token",
      newPassword: "Fixture-long-passphrase",
    });
    expect(page.querySelector("h1")?.textContent).toContain(
      "Contraseña actualizada",
    );
  });

  it("directs expired or consumed links to request a new one", () => {
    const { api, page, fill, submit } = setup(
      true,
      "/reset-password#token=used-token",
    );
    api.resetPassword.mockReturnValue(
      throwError(
        () =>
          new NexaApiError("validation", 400, {
            code: "RESET_INVALID",
            type: "",
            title: "",
            status: 400,
            detail: "",
            instance: "",
          }),
      ),
    );
    fill("portal-new-password", "Fixture-long-passphrase");
    fill("portal-confirm-password", "Fixture-long-passphrase");
    submit();

    expect(page.querySelector("h1")?.textContent).toContain(
      "Enlace no disponible",
    );
    expect(page.querySelector('a[href="/forgot-password"]')).not.toBeNull();
    expect(page.querySelector('input[type="password"]')).toBeNull();
  });
});
