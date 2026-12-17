import { DOCUMENT } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { NexaApiError, NexaAuthenticationApi } from "@nexa/api";
import { NexaButton, NexaLogo, NexaTextField } from "nexa-ui";

type RecoveryStage = "request" | "reset" | "invalid" | "complete";

@Component({
  selector: "portal-password-recovery-page",
  imports: [NexaButton, NexaLogo, NexaTextField, RouterLink],
  templateUrl: "./password-recovery-page.component.html",
  styleUrl: "./access-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PasswordRecoveryPageComponent {
  private readonly api = inject(NexaAuthenticationApi);
  private readonly document = inject(DOCUMENT);
  private readonly destroyRef = inject(DestroyRef);
  private authToken: string | null = null;

  protected readonly email = signal("");
  protected readonly password = signal("");
  protected readonly confirmation = signal("");
  protected readonly stage = signal<RecoveryStage>("request");
  protected readonly busy = signal(false);
  protected readonly requested = signal(false);
  protected readonly error = signal("");

  constructor() {
    const isReset = inject(ActivatedRoute).snapshot.data["reset"] === true;
    if (isReset) {
      this.authToken = this.readAndRemoveToken();
      this.stage.set(this.authToken ? "reset" : "invalid");
    }
  }

  protected requestLink(event: SubmitEvent): void {
    event.preventDefault();
    if (this.busy() || this.requested()) return;
    const email = this.email().trim();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      this.error.set("Ingresa un correo válido.");
      return;
    }

    this.error.set("");
    this.busy.set(true);
    this.api
      .requestPasswordReset({ email, surface: "PORTAL" })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => this.finishRequest(),
        error: (error: unknown) => {
          if (error instanceof NexaApiError && error.kind === "rate-limited") {
            this.busy.set(false);
            this.error.set("Espera unos minutos antes de volver a intentarlo.");
          } else if (error instanceof NexaApiError && error.kind === "network") {
            this.busy.set(false);
            this.error.set("No pudimos confirmar la solicitud. Revisa tu conexión y vuelve a intentarlo.");
          } else {
            this.finishRequest();
          }
        },
      });
  }

  protected resetPassword(event: SubmitEvent): void {
    event.preventDefault();
    if (this.busy() || !this.authToken) return;
    const password = this.password();
    if (
      password.length < 12 ||
      new TextEncoder().encode(password).length > 72 ||
      /\p{Cc}/u.test(password)
    ) {
      this.error.set(
        "Usa al menos 12 caracteres y hasta 72 bytes. Algunos símbolos y letras acentuadas ocupan más de un byte.",
      );
      return;
    }
    if (password !== this.confirmation()) {
      this.error.set("Las contraseñas deben coincidir.");
      return;
    }

    this.error.set("");
    this.busy.set(true);
    this.api
      .resetPassword({ token: this.authToken, newPassword: password })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.authToken = null;
          this.password.set("");
          this.confirmation.set("");
          this.stage.set("complete");
          this.busy.set(false);
        },
        error: (error: unknown) => {
          this.busy.set(false);
          if (
            error instanceof NexaApiError &&
            error.problem?.code === "RESET_INVALID"
          ) {
            this.authToken = null;
            this.password.set("");
            this.confirmation.set("");
            this.stage.set("invalid");
            return;
          }
          this.error.set(resetErrorMessage(error));
        },
      });
  }

  private finishRequest(): void {
    this.email.set("");
    this.busy.set(false);
    this.requested.set(true);
  }

  protected startAnotherRequest(): void {
    this.requested.set(false);
  }

  private readAndRemoveToken(): string | null {
    const view = this.document.defaultView;
    if (!view) return null;
    const url = new URL(view.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    const token =
      fragment.get("token")?.trim() || url.searchParams.get("token")?.trim();
    if (fragment.has("token") || url.searchParams.has("token")) {
      url.searchParams.delete("token");
      url.hash = "";
      view.history.replaceState(
        view.history.state,
        "",
        url.pathname + url.search,
      );
    }
    return token || null;
  }
}

function resetErrorMessage(error: unknown): string {
  if (error instanceof NexaApiError) {
    if (error.problem?.code === "PASSWORD_POLICY_INVALID") {
      return "Elige una contraseña más difícil de adivinar.";
    }
    if (error.kind === "rate-limited")
      return "Espera unos minutos antes de volver a intentarlo.";
  }
  return "No pudimos actualizar la contraseña. Inténtalo de nuevo.";
}
