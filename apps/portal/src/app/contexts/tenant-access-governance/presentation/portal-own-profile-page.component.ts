import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { Router, RouterLink } from "@angular/router";
import { NexaOwnProfileApi, type OwnProfileDetails } from "@nexa/api";
import { NexaButton, NexaOwnProfile, NexaSurface } from "nexa-ui";
import { EMPTY, firstValueFrom, tap } from "rxjs";
import { PortalSessionStore } from "../application/public-api";
import { canAccessPortalFeature, PORTAL_ACCESS_RULES } from "../../../core/portal-access-policy";

@Component({
  selector: "portal-own-profile-page",
  imports: [NexaButton, NexaOwnProfile, NexaSurface, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host { display: grid; gap: var(--nexa-space-5); }
    nexa-surface { --nexa-surface-padding: var(--nexa-space-4); }
    .profile-addresses { width: fit-content; color: var(--nexa-color-primary-700); }
    .profile-session { display: grid; justify-items: start; gap: var(--nexa-space-3); }
    .profile-session h2, .profile-session p { margin: 0; }
    .profile-session [role="alert"] { color: var(--nexa-color-danger-text); }
  `,
  template: `
    <nexa-own-profile
      [sessionEpoch]="epoch()"
      [tenant]="session()?.tenant?.tenantName || session()?.tenant?.tenantSlug"
      [workspace]="session()?.workspace?.workspaceName || session()?.workspace?.workspaceSlug"
      [readProfile]="readProfile"
      [saveProfile]="saveProfile"
    />
    @if (canViewAddresses()) {
      <a class="profile-addresses" routerLink="/addresses">Mis direcciones de entrega</a>
    }
    <nexa-surface>
      <section class="profile-session" aria-labelledby="profile-session-heading">
        <h2 id="profile-session-heading">Sesión</h2>
        <nexa-button variant="secondary" [loading]="signingOut()" [disabled]="signingOut()" (click)="signOut()">
          <i class="pi pi-sign-out" aria-hidden="true"></i> Cerrar sesión
        </nexa-button>
        @if (sessions.signOutError()) {
          <p role="alert">No se pudo cerrar la sesión. Vuelve a intentarlo.</p>
        }
      </section>
    </nexa-surface>
  `,
})
export class PortalOwnProfilePageComponent {
  protected readonly sessions = inject(PortalSessionStore);
  private readonly router = inject(Router);
  protected readonly signingOut = signal(false);
  private readonly api = inject(NexaOwnProfileApi);
  protected readonly session = computed(() => {
    const state = this.sessions.state();
    return state.status === "authenticated" ? state.session : null;
  });
  protected readonly epoch = computed(() => this.sessions.captureSessionLease()?.epoch ?? null);
  protected readonly canViewAddresses = computed(() =>
    canAccessPortalFeature(this.session(), PORTAL_ACCESS_RULES.personalAddresses));
  protected readonly readProfile = () => this.api.read();
  protected readonly saveProfile = (details: OwnProfileDetails, version: number) => {
    const lease = this.sessions.captureSessionLease();
    return lease
      ? this.api.update(details, version).pipe(tap(profile => this.sessions.applyOwnProfile(lease, profile)))
      : EMPTY;
  };

  protected async signOut(): Promise<void> {
    if (this.signingOut()) return;
    this.signingOut.set(true);
    try {
      await firstValueFrom(this.sessions.signOut());
      await this.router.navigateByUrl("/access", { replaceUrl: true });
    } catch {
      // The session store keeps the current session if the server cannot confirm revocation.
    } finally {
      this.signingOut.set(false);
    }
  }
}
