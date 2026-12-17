import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NexaApiError, NexaAuthenticationApi } from '@nexa/api';
import { NexaButton, NexaLogo, NexaSurface, NexaTextField } from 'nexa-ui';
import {
  INVALID_RESET_LINK_MESSAGE,
  passwordResetApiErrorMessage,
} from './password-reset-api-error-message';

type RecoveryMode = 'request' | 'requested' | 'reset' | 'invalid' | 'complete';

const RECOVERY_SURFACE = 'PLATFORM' as const;
const GENERIC_REQUEST_MESSAGE = 'If the account can receive a reset, instructions will be delivered.';
const REQUEST_STATUS_MESSAGE = 'Enter your email to request a recovery link.';

@Component({
  selector: 'web-recovery-page',
  standalone: true,
  imports: [NexaButton, NexaLogo, NexaSurface, NexaTextField],
  templateUrl: './recovery-page.component.html',
  styleUrl: './recovery-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class RecoveryPageComponent {
  private readonly document = inject(DOCUMENT);
  private readonly api = inject(NexaAuthenticationApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly mode = signal<RecoveryMode>('request');
  readonly email = signal('');
  readonly newPassword = signal('');
  readonly confirmation = signal('');
  readonly busy = signal(false);
  readonly statusMessage = signal(REQUEST_STATUS_MESSAGE);
  readonly errorMessage = signal('');
  private readonly token = signal<string | null>(null);

  readonly passwordHint = computed(() => {
    const value = this.newPassword();
    if (!value) return '';
    if (value.length < 12) return 'Use at least 12 characters.';
    if (new TextEncoder().encode(value).length > 72) return 'Use no more than 72 bytes. Accented characters and symbols may take more than one byte.';
    if ([...value].some((character) => /\p{Cc}/u.test(character))) return 'Control characters are not allowed.';
    return '';
  });

  constructor() {
    this.initializeFromUrl();
  }

  submitRequest(event: SubmitEvent): void {
    event.preventDefault();
    if (this.busy() || this.mode() !== 'request') return;
    const email = this.email().trim();
    if (!this.isEmail(email)) {
      this.errorMessage.set('Enter a valid email address.');
      return;
    }

    this.errorMessage.set('');
    this.busy.set(true);
    this.api.requestPasswordReset({ email, surface: RECOVERY_SURFACE })
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => this.finishRequest(),
      error: (error: unknown) => {
        if (error instanceof NexaApiError && error.kind === 'rate-limited') {
          this.busy.set(false);
          this.errorMessage.set('Wait a few minutes before requesting another link.');
        } else if (error instanceof NexaApiError && error.kind === 'network') {
          this.busy.set(false);
          this.errorMessage.set('Could not confirm the request. Check your connection and try again.');
        } else {
          this.finishRequest();
        }
      },
    });
  }

  submitReset(event: SubmitEvent): void {
    event.preventDefault();
    if (this.busy()) return;
    const token = this.token();
    const password = this.newPassword();
    if (!token) {
      this.mode.set('invalid');
      this.statusMessage.set(INVALID_RESET_LINK_MESSAGE);
      return;
    }
    if (!password) {
      this.errorMessage.set('Enter a new password.');
      return;
    }
    if (!this.confirmation()) {
      this.errorMessage.set('Confirm your new password.');
      return;
    }
    if (this.passwordHint()) {
      this.errorMessage.set(this.passwordHint());
      return;
    }
    if (password !== this.confirmation()) {
      this.errorMessage.set('Passwords must match.');
      return;
    }

    this.errorMessage.set('');
    this.busy.set(true);
    this.api.resetPassword({ token, newPassword: password })
      .pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => {
        this.busy.set(false);
        this.token.set(null);
        this.newPassword.set('');
        this.confirmation.set('');
        this.clearTokenFromUrl();
        this.mode.set('complete');
        this.statusMessage.set('Your password has been changed. You can sign in with the new password.');
      },
      error: (error: unknown) => {
        this.busy.set(false);
        if (error instanceof NexaApiError && error.problem?.code === 'RESET_INVALID') {
          this.token.set(null);
          this.newPassword.set('');
          this.confirmation.set('');
          this.mode.set('invalid');
          this.statusMessage.set(INVALID_RESET_LINK_MESSAGE);
          return;
        }
        this.errorMessage.set(passwordResetApiErrorMessage(error));
      },
    });
  }

  startAnotherRequest(): void {
    this.mode.set('request');
    this.statusMessage.set(REQUEST_STATUS_MESSAGE);
  }

  private finishRequest(): void {
    this.busy.set(false);
    this.email.set('');
    this.statusMessage.set(GENERIC_REQUEST_MESSAGE);
    this.mode.set('requested');
  }

  private initializeFromUrl(): void {
    const view = this.document.defaultView;
    if (!view) return;

    const fragmentToken = new URLSearchParams(view.location.hash.replace(/^#/, '')).get('token')?.trim();
    const query = new URLSearchParams(view.location.search);
    const queryToken = query.get('token')?.trim();
    const token = fragmentToken || queryToken;
    if (token) {
      this.token.set(token);
      this.mode.set('reset');
      this.statusMessage.set('Choose a new password for your account.');
      this.clearTokenFromUrl();
      return;
    }

    if (query.has('token')) {
      this.mode.set('invalid');
      this.statusMessage.set(INVALID_RESET_LINK_MESSAGE);
      this.clearTokenFromUrl();
      return;
    }

    if (!isForgotPasswordRoute(view.location.pathname)) {
      this.mode.set('invalid');
      this.statusMessage.set(INVALID_RESET_LINK_MESSAGE);
    }
  }

  private clearTokenFromUrl(): void {
    const view = this.document.defaultView;
    if (!view) return;
    const query = new URLSearchParams(view.location.search);
    query.delete('token');
    const search = query.toString();
    const cleanPath = `${view.location.pathname}${search ? `?${search}` : ''}`;
    view.history.replaceState(null, this.document.title, cleanPath);
  }

  private isEmail(value: string): boolean {
    return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  }
}

function isForgotPasswordRoute(pathname: string): boolean {
  const normalizedPath = pathname.replace(/\/+$/, '');
  return normalizedPath === '/forgot-password' || normalizedPath.endsWith('/forgot-password');
}
