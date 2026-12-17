import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { NexaAuthenticationApi } from "@nexa/api";
import { of } from "rxjs";
import { AcceptInvitationPageComponent } from "./accept-invitation-page.component";

describe("AcceptInvitationPageComponent", () => {
  const acceptWorkforceInvitation = vi.fn(() => of({}));

  beforeEach(() => {
    acceptWorkforceInvitation.mockClear();
    TestBed.configureTestingModule({
      imports: [AcceptInvitationPageComponent],
      providers: [
        provideRouter([]),
        { provide: NexaAuthenticationApi, useValue: { acceptWorkforceInvitation } },
      ],
    });
  });

  afterEach(() => window.history.replaceState(null, "", "/"));

  it.each(["#token", "?token"])("accepts a link using %s and removes the token from history", (prefix) => {
    window.history.replaceState(null, "", `/accept-invitation${prefix}=test-invite`);
    const fixture = TestBed.createComponent(AcceptInvitationPageComponent);
    fixture.detectChanges();
    expect(window.location.href).not.toContain("test-invite");
    expect(acceptWorkforceInvitation).not.toHaveBeenCalled();

    const input: HTMLInputElement = fixture.nativeElement.querySelector("input");
    input.value = "test-password-only";
    input.dispatchEvent(new Event("input"));
    const form: HTMLFormElement = fixture.nativeElement.querySelector("form");
    form.dispatchEvent(new Event("submit"));
    fixture.detectChanges();

    expect(acceptWorkforceInvitation).toHaveBeenCalledExactlyOnceWith({
      token: "test-invite",
      password: "test-password-only",
    });
    expect(fixture.nativeElement.textContent).toContain("Invitation accepted");
    expect(fixture.nativeElement.textContent).not.toContain("test-invite");
  });

  it("offers a safe exit when no invitation was supplied", () => {
    window.history.replaceState(null, "", "/accept-invitation");
    const fixture = TestBed.createComponent(AcceptInvitationPageComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector("form")).toBeNull();
    expect(fixture.nativeElement.textContent).toContain("Back to sign in");
    expect(acceptWorkforceInvitation).not.toHaveBeenCalled();
  });
});
