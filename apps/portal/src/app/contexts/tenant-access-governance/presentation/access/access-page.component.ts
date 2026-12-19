import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  signal,
  viewChild,
} from "@angular/core";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { NexaApiError, type AccessContextResponse } from "@nexa/api";
import { NexaButton, NexaLogo, NexaTextField } from "nexa-ui";
import { firstValueFrom } from "rxjs";
import { PortalBuyerEligibilityService } from "../../../customer-buyer-relationships/application/public-api";
import { PortalSessionStore } from "../../application/public-api";

type AccessStep = "credentials" | "contexts";

@Component({
  selector: "portal-access-page",
  imports: [NexaButton, NexaLogo, NexaTextField, RouterLink],
  templateUrl: "./access-page.component.html",
  styleUrl: "./access-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AccessPageComponent {
  protected readonly session = inject(PortalSessionStore);
  private readonly buyerEligibility = inject(PortalBuyerEligibilityService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly injector = inject(Injector);
  private readonly lifecycle = inject(DestroyRef);
  private readonly heading =
    viewChild.required<ElementRef<HTMLHeadingElement>>("stepHeading");
  private startingMembershipId: string | undefined;

  protected readonly step = signal<AccessStep>("credentials");
  protected readonly title = computed(
    () =>
      ({
        credentials: "Iniciar sesión",
        contexts: "Elige tu espacio",
      })[this.step()],
  );
  private readonly selectingInitialContext = signal(false);
  protected readonly identifier = signal("");
  protected readonly password = signal("");
  protected readonly message = signal("");
  protected readonly signInProgress = signal("");
  protected readonly contexts = signal<readonly AccessContextResponse[] | null>(
    null,
  );
  protected readonly currentMembershipId = computed(
    () => this.session.session()?.membership?.membershipId,
  );
  protected readonly busy = signal(false);

  async ngOnInit(): Promise<void> {
    if (!this.route.snapshot.data?.["chooseWorkspace"]) return;
    this.busy.set(true);
    try {
      const state = await firstValueFrom(this.session.restoreSession());
      if (this.lifecycle.destroyed) return;
      if (state.status === "authenticated") {
        this.startingMembershipId = this.currentMembershipId();
        this.show("contexts");
        await this.loadContexts();
      }
    } finally {
      if (!this.lifecycle.destroyed) this.busy.set(false);
    }
  }

  protected async authenticate(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    if (!this.identifier().trim() || !this.password()) {
      this.message.set("Introduce tu correo y contraseña.");
      return;
    }
    this.message.set("");
    this.busy.set(true);
    this.signInProgress.set("Iniciando sesión…");
    try {
      const result = await firstValueFrom(this.session.identitySignIn({
        identifier: this.identifier().trim(),
        password: this.password(),
      }));
      if (this.lifecycle.destroyed) return;
      if (result.outcome === "NO_WORK_CONTEXT") {
        this.message.set("Tu cuenta no tiene espacios de compra disponibles.");
        return;
      }
      this.show("contexts");
      if (result.outcome === "CONTEXT_SELECTION_REQUIRED") {
        this.selectingInitialContext.set(true);
        this.contexts.set(result.accessContexts);
      } else {
        this.selectingInitialContext.set(false);
        this.startingMembershipId = result.session.membership?.membershipId;
        this.contexts.set(null);
        await this.enterWorkspace();
      }
    } catch (error) {
      if (!this.lifecycle.destroyed) {
        this.show("credentials");
        this.message.set(signInErrorMessage(error));
      }
    } finally {
      this.password.set("");
      this.signInProgress.set("");
      this.busy.set(false);
    }
  }

  protected async refreshContexts(): Promise<void> {
    if (this.busy() || this.selectingInitialContext()) return;
    this.busy.set(true);
    this.message.set("");
    try {
      await this.loadContexts();
    } finally {
      this.busy.set(false);
    }
  }

  protected async enterContext(option: AccessContextResponse): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set("");
    try {
      if (this.selectingInitialContext()) {
        await firstValueFrom(this.session.selectInitialContext(option.membershipId));
        this.selectingInitialContext.set(false);
        this.startingMembershipId = option.membershipId;
      } else if (option.membershipId !== this.currentMembershipId()) {
        await firstValueFrom(this.session.selectAccessContext(option));
      }
      if (!this.lifecycle.destroyed) await this.enterWorkspace();
    } catch {
      if (this.lifecycle.destroyed) return;
      if (this.selectingInitialContext()) {
        this.selectingInitialContext.set(false);
        this.contexts.set(null);
        this.show("credentials");
        this.message.set("No se pudo confirmar el espacio. Inicia sesión de nuevo.");
      } else if (this.session.captureSessionLease()) {
        this.contexts.set(null);
        this.message.set(
          "El espacio ya no está disponible. Actualiza la lista para continuar.",
        );
      } else {
        this.show("credentials");
        this.message.set(
          "No se pudo confirmar el espacio. Inicia sesión de nuevo.",
        );
      }
    } finally {
      this.busy.set(false);
    }
  }

  protected async signOut(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set("");
    try {
      if (!this.selectingInitialContext()) await firstValueFrom(this.session.signOut());
      this.selectingInitialContext.set(false);
      if (this.lifecycle.destroyed) return;
      this.contexts.set(null);
      this.identifier.set("");
      this.show("credentials");
    } catch {
      if (this.lifecycle.destroyed) return;
      this.message.set(
        "No pudimos confirmar el cierre de sesión. Inténtalo de nuevo.",
      );
    } finally {
      this.busy.set(false);
    }
  }

  private show(step: AccessStep): void {
    this.message.set("");
    this.step.set(step);
    afterNextRender(() => this.heading().nativeElement.focus(), {
      injector: this.injector,
    });
  }

  private async loadContexts(): Promise<void> {
    this.contexts.set(null);
    let contexts: readonly AccessContextResponse[];
    try {
      contexts = await firstValueFrom(this.session.listAccessContexts());
    } catch {
      if (this.lifecycle.destroyed) return;
      if (this.session.captureSessionLease()) {
        this.message.set(
          "No se pudieron cargar tus espacios. Inténtalo de nuevo.",
        );
      } else {
        this.show("credentials");
        this.message.set(
          "Tu sesión dejó de estar disponible. Inicia sesión de nuevo.",
        );
      }
      return;
    }

    if (this.lifecycle.destroyed) return;
    this.contexts.set(contexts);

  }

  private async enterWorkspace(): Promise<void> {
    const eligibility = await firstValueFrom(
      this.buyerEligibility.checkCurrent(),
    );
    if (this.lifecycle.destroyed) return;
    if (eligibility === "authorized") {
      const sameMembership =
        this.currentMembershipId() === this.startingMembershipId;
      await this.router.navigateByUrl(
        sameMembership ? this.returnUrl() : "/home",
      );
    } else if (eligibility === "relationship-required") {
      if ((this.contexts()?.length ?? 0) > 1) {
        this.message.set(
          "Tu cuenta de comprador no está activa en este espacio. Puedes elegir otro.",
        );
      } else {
        await this.router.navigate(["/access/denied"]);
      }
    } else if (eligibility === "unavailable") {
      this.message.set(
        "Este espacio no está disponible ahora. Puedes volver a intentar o elegir otro.",
      );
    } else {
      this.show("credentials");
      this.message.set(
        "Tu sesión dejó de estar disponible. Inicia sesión de nuevo.",
      );
    }
  }

  private returnUrl(): string {
    const requested = this.route.snapshot.queryParamMap.get("returnUrl");
    return requested?.startsWith("/") && !requested.startsWith("//")
      ? requested
      : "/home";
  }
}

function signInErrorMessage(error: unknown): string {
  if (error instanceof NexaApiError && error.kind === "rate-limited") {
    return "Demasiados intentos de inicio de sesión. Espera unos minutos antes de volver a intentarlo.";
  }
  if (
    error instanceof NexaApiError &&
    ["network", "timeout", "server", "http"].includes(error.kind)
  ) {
    return "No se pudo completar el acceso. Inténtalo de nuevo.";
  }
  return "No se pudieron verificar tus credenciales. Revísalas e inténtalo de nuevo.";
}
