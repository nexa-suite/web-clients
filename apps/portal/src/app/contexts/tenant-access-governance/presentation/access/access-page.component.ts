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

type AccessStep = "credentials" | "workspace" | "contexts";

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
        workspace: "Identifica tu espacio",
        contexts: "Elige tu espacio",
      })[this.step()],
  );
  protected readonly workspaceSlug = signal("");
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
        await this.loadContexts(false);
      }
    } finally {
      if (!this.lifecycle.destroyed) this.busy.set(false);
    }
  }

  protected continueToWorkspace(event: SubmitEvent): void {
    event.preventDefault();
    if (!this.identifier().trim() || !this.password()) {
      this.message.set("Introduce tu correo y contraseña.");
      return;
    }
    this.show("workspace");
  }

  protected goBack(): void {
    this.show("credentials");
    this.password.set("");
  }

  protected async authenticate(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    const workspaceSlug = this.workspaceSlug().trim();
    if (!workspaceSlug) {
      this.message.set("Introduce el identificador de tu espacio de trabajo.");
      return;
    }
    this.message.set("");
    this.busy.set(true);
    this.signInProgress.set("Comprobando tu espacio…");
    try {
      if (
        !(await this.verifyWorkspace(workspaceSlug)) ||
        this.lifecycle.destroyed
      )
        return;
      this.signInProgress.set("Iniciando sesión…");
      try {
        const session = await firstValueFrom(
          this.session.signIn({
            identifier: this.identifier().trim(),
            password: this.password(),
            workspaceSlug,
          }),
        );
        this.startingMembershipId = session.membership?.membershipId;
      } catch (error) {
        if (this.lifecycle.destroyed) return;
        this.show("credentials");
        this.message.set(signInErrorMessage(error));
        return;
      } finally {
        this.password.set("");
      }

      if (this.lifecycle.destroyed) return;
      this.show("contexts");
      await this.loadContexts(true);
    } finally {
      this.signInProgress.set("");
      this.busy.set(false);
    }
  }

  protected async refreshContexts(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set("");
    try {
      await this.loadContexts(false);
    } finally {
      this.busy.set(false);
    }
  }

  protected async enterContext(option: AccessContextResponse): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.message.set("");
    try {
      if (option.membershipId !== this.currentMembershipId())
        await firstValueFrom(this.session.selectAccessContext(option));
      if (!this.lifecycle.destroyed) await this.enterWorkspace();
    } catch {
      if (this.lifecycle.destroyed) return;
      if (this.session.captureSessionLease()) {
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
      await firstValueFrom(this.session.signOut());
      if (this.lifecycle.destroyed) return;
      this.contexts.set(null);
      this.workspaceSlug.set("");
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

  private async verifyWorkspace(workspaceSlug: string): Promise<boolean> {
    try {
      const preview = await firstValueFrom(
        this.session.previewWorkspace(workspaceSlug),
      );
      if (preview.recognized === true && preview.loginAvailable !== false)
        return true;
      this.message.set(
        "El espacio no está disponible. Revisa el identificador e inténtalo de nuevo.",
      );
    } catch (error) {
      this.message.set(
        error instanceof NexaApiError && error.kind === "rate-limited"
          ? "Demasiadas consultas del espacio. Espera unos minutos antes de volver a intentarlo."
          : "No se pudo consultar el espacio. Inténtalo de nuevo.",
      );
    }
    return false;
  }

  private async loadContexts(enterIfOnlyCurrent: boolean): Promise<void> {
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
    if (
      enterIfOnlyCurrent &&
      contexts.length === 1 &&
      contexts[0].membershipId === this.currentMembershipId()
    ) {
      await this.enterWorkspace();
    }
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
  return "No se pudieron verificar tus datos y tu espacio. Revísalos e inténtalo de nuevo.";
}
