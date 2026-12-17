import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NexaApiError, NexaAuthenticationApi } from "@nexa/api";
import { NexaButton, NexaLogo, NexaSurface, NexaTextField } from "nexa-ui";

@Component({
  selector: "platform-accept-invitation",
  imports: [NexaButton, NexaLogo, NexaSurface, NexaTextField],
  templateUrl: "./accept-invitation-page.component.html",
  styleUrl: "./recovery-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AcceptInvitationPageComponent {
  private readonly document = inject(DOCUMENT);
  private readonly api = inject(NexaAuthenticationApi);
  private readonly destroyRef = inject(DestroyRef);
  private token = this.takeTokenFromUrl();

  protected readonly status = signal<"ready" | "unavailable" | "complete">(
    this.token ? "ready" : "unavailable",
  );
  protected readonly password = signal("");
  protected readonly error = signal("");
  protected readonly busy = signal(false);

  protected accept(event: Event): void {
    event.preventDefault();
    const token = this.token;
    if (!token || this.busy()) return;

    const password = this.password();
    if (!password || new TextEncoder().encode(password).length > 72 || /\p{Cc}/u.test(password)) {
      this.error.set("Enter your account password or choose a password up to 72 bytes.");
      return;
    }

    this.error.set("");
    this.busy.set(true);
    this.api.acceptWorkforceInvitation({ token, password })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.token = "";
          this.password.set("");
          this.busy.set(false);
          this.status.set("complete");
        },
        error: (failure: unknown) => {
          this.busy.set(false);
          this.error.set(
            failure instanceof NexaApiError &&
              [400, 401, 403, 404, 409, 410, 422].includes(failure.status ?? 0)
              ? "Check your password and use the latest invitation. If it still fails, ask your administrator for help."
              : "We couldn’t confirm the invitation. Try again or sign in if you already accepted it.",
          );
        },
      });
  }

  private takeTokenFromUrl(): string {
    const view = this.document.defaultView;
    if (!view) return "";
    const url = new URL(view.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const token = fragment.get("token") ?? url.searchParams.get("token") ?? "";
    if (fragment.has("token") || url.searchParams.has("token")) {
      url.searchParams.delete("token");
      url.hash = "";
      view.history.replaceState(view.history.state, "", url.pathname + url.search);
    }
    return token.trim();
  }
}
