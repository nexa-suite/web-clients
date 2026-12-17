import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { Router } from "@angular/router";
import { NexaButton, NexaStatusChip, NexaSurface } from "nexa-ui";
import { PlatformSessionStore } from "../contexts/tenant-access-governance/application/public-api";
import { platformApiErrorMessage } from "./platform-api-error-message";

@Component({
  selector: "platform-access-denied",
  standalone: true,
  imports: [NexaButton, NexaStatusChip, NexaSurface],
  templateUrl: "./platform-access-denied.component.html",
  styleUrl: "./platform-access-denied.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformAccessDeniedComponent {
  private readonly sessionStore = inject(PlatformSessionStore);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly signingOut = signal(false);
  protected readonly signOutError = signal("");

  protected readonly activeContextSummary = computed(() => {
    const state = this.sessionStore.state();
    if (state.status !== "authenticated") return null;
    const tenant =
      state.session.tenant?.tenantName?.trim() ||
      state.session.tenant?.tenantSlug?.trim();
    const workspace =
      state.session.workspace?.workspaceName?.trim() ||
      state.session.workspace?.workspaceSlug?.trim();
    const parts = [tenant, workspace].filter(Boolean);
    return parts.length > 0 ? parts.join(" · ") : null;
  });

  protected switchAccount(): void {
    if (this.signingOut()) return;
    this.signingOut.set(true);
    this.signOutError.set("");
    this.sessionStore
      .signOut()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.signingOut.set(false);
          void this.router.navigateByUrl("/sign-in");
        },
        error: (error: unknown) => {
          this.signingOut.set(false);
          this.signOutError.set(platformApiErrorMessage(error, "sign-out"));
        },
      });
  }
}
