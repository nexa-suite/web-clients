import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NexaButton, NexaLogo, NexaTextField } from 'nexa-ui';
import type { AccessContextResponse } from '@nexa/api';
import { platformApiErrorMessage } from '../../../../core/platform-api-error-message';
import { PlatformSessionStore } from '../../application/platform-session.store';

@Component({
  selector: 'platform-sign-in-page',
  imports: [NexaButton, NexaLogo, NexaTextField, RouterLink],
  templateUrl: './sign-in-page.component.html',
  styleUrl: './sign-in-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SignInPageComponent {
  private readonly sessionStore = inject(PlatformSessionStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  readonly identifier = signal('');
  readonly password = signal('');
  readonly signingIn = signal(false);
  readonly requestError = signal('');
  readonly statusMessage = signal('');
  readonly contexts = signal<readonly AccessContextResponse[] | null>(null);

  private readonly redirectForAuthenticatedSession = effect(() => {
    if (this.sessionStore.state().status === 'authenticated') {
      void this.router.navigateByUrl(this.returnUrl());
    }
  });

  signIn(event: SubmitEvent): void {
    event.preventDefault();
    if (this.signingIn() || this.contexts() || this.sessionStore.state().status === 'authenticated') return;
    const identifier = this.identifier().trim();
    const password = this.password();
    if (!identifier || !password) {
      this.requestError.set('Enter your work identity and password.');
      return;
    }

    this.requestError.set('');
    this.signingIn.set(true);
    this.statusMessage.set('Signing in…');
    this.sessionStore.identitySignIn({ identifier, password })
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: (result) => {
          this.password.set('');
          this.signingIn.set(false);
          this.statusMessage.set('');
          if (result.outcome === 'CONTEXT_SELECTION_REQUIRED') {
            this.contexts.set(result.accessContexts);
          } else if (result.outcome === 'NO_WORK_CONTEXT') {
            this.requestError.set('Your account has no active Operations workspace.');
          }
        },
        error: (error: unknown) => this.signInFailed(error),
      });
  }

  selectContext(option: AccessContextResponse): void {
    if (this.signingIn() || !this.contexts()?.some(context => context.membershipId === option.membershipId)) return;
    this.signingIn.set(true);
    this.requestError.set('');
    this.statusMessage.set('Opening your workspace…');
    this.sessionStore.selectInitialContext(option.membershipId)
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: () => {
          this.signingIn.set(false);
          this.statusMessage.set('');
        },
        error: (error: unknown) => {
          this.contexts.set(null);
          this.signInFailed(error);
        },
      });
  }

  cancelContextSelection(): void {
    if (this.signingIn()) return;
    this.contexts.set(null);
    this.requestError.set('');
    this.statusMessage.set('');
  }

  private signInFailed(error: unknown): void {
    this.password.set('');
    this.signingIn.set(false);
    this.requestError.set(platformApiErrorMessage(error, 'sign-in'));
    this.statusMessage.set('');
  }

  private returnUrl(): string {
    const returnUrl = this.route.snapshot.queryParamMap.get('returnUrl');
    return returnUrl?.startsWith('/')
      && !/^\/[\\/]/.test(returnUrl)
      && !returnUrl.startsWith('/sign-in')
      ? returnUrl
      : '/';
  }
}
