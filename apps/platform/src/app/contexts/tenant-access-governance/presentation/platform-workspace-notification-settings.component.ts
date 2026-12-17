import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NexaNotificationsApi } from "@nexa/api";
import type { NotificationPreferenceResponse, WorkspaceNotificationSettingsResponse } from "@nexa/api";
import { NexaButton, NexaSurface } from "nexa-ui";
import { PlatformSessionStore, type PlatformSessionLease } from "../application/platform-session.store";

const CATEGORY = "BUYER_SALES_MESSAGE";

@Component({
  selector: "platform-workspace-notification-settings",
  imports: [NexaButton, NexaSurface],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (epoch() !== null) {
      <nexa-surface>
        <section aria-labelledby="workspace-notification-heading">
          <h2 id="workspace-notification-heading">Workspace notifications</h2>
          <p>In-app alerts for Buyer and Sales messages in the active workspace.</p>
          @if (error(); as message) {
            <p role="alert">{{ message }}</p>
            <nexa-button variant="secondary" (click)="reload()">Reload settings</nexa-button>
          } @else if (preference(); as current) {
            <p role="status">{{ current.enabled ? "Alerts are on." : "Alerts are off." }}</p>
            <nexa-button variant="secondary" [loading]="saving()" (click)="toggle()">
              {{ current.enabled ? "Turn off alerts" : "Turn on alerts" }}
            </nexa-button>
          } @else {
            <p role="status">Loading settings…</p>
          }
        </section>
      </nexa-surface>
    }
  `,
  styles: `
    :host {
      display: block;
      max-width: var(--nexa-layout-content-max);
      margin-inline: auto;
    }
    :host:has(section) { margin-block-start: var(--nexa-space-4); }
    section {
      display: grid;
      justify-items: start;
      gap: var(--nexa-space-3);
      padding: clamp(var(--nexa-space-4), 4vw, var(--nexa-space-6));
    }
    h2, p { margin: 0; }
    h2 {
      color: var(--nexa-color-text-primary);
      font-family: var(--nexa-font-family-display);
      font-size: var(--nexa-font-size-lg);
    }
    p { color: var(--nexa-color-text-secondary); }
  `,
})
export class PlatformWorkspaceNotificationSettings {
  private readonly sessions = inject(PlatformSessionStore);
  private readonly api = inject(NexaNotificationsApi);
  private readonly untilDestroyed = takeUntilDestroyed<WorkspaceNotificationSettingsResponse>();
  private readonly reloadCount = signal(0);
  private readonly loadState = signal<{
    lease: PlatformSessionLease;
    preference: NotificationPreferenceResponse;
    settingsVersion: number;
  } | {
    lease: PlatformSessionLease;
    error: string;
  } | null>(null);

  protected readonly epoch = computed(() => {
    const state = this.sessions.state();
    if (state.status !== "authenticated") return null;
    if (!state.session.membership?.permissions?.includes("notification.manage_preferences")) {
      return null;
    }
    return this.sessions.captureSessionLease()?.epoch ?? null;
  });
  private readonly currentState = computed(() => {
    const current = this.loadState();
    return current && this.isCurrent(current.lease) ? current : null;
  });
  protected readonly saving = signal(false);
  protected readonly error = computed(() => {
    const current = this.currentState();
    return current && "error" in current ? current.error : "";
  });
  protected readonly preference = computed(() => {
    const current = this.currentState();
    return current && "preference" in current ? current.preference : null;
  });

  constructor() {
    effect(onCleanup => {
      const epoch = this.epoch();
      this.reloadCount();
      this.loadState.set(null);
      this.saving.set(false);
      if (epoch === null) return;
      const lease = untracked(() => this.sessions.captureSessionLease());
      if (!lease) return;
      const request = this.api.workspaceSettings(lease.scope.workspaceId).subscribe({
        next: settings => this.receive(lease, settings),
        error: () => this.fail(lease, "Could not load workspace notifications."),
      });
      onCleanup(() => request.unsubscribe());
    });
  }

  protected reload(): void {
    this.reloadCount.update(count => count + 1);
  }

  protected toggle(): void {
    const current = this.currentState();
    if (!current || "error" in current || this.saving()) return;
    const { lease, preference, settingsVersion } = current;
    this.saving.set(true);
    this.api.updateWorkspacePreference(
      lease.scope.workspaceId,
      { ...preference, enabled: !preference.enabled },
      settingsVersion,
    ).pipe(this.untilDestroyed).subscribe({
      next: result => this.receive(lease, result),
      error: () => this.fail(lease, "Could not save the change. Reload to check the current setting."),
    });
  }

  private isCurrent(lease: PlatformSessionLease): boolean {
    return this.epoch() === lease.epoch && this.sessions.isSessionLeaseCurrent(lease);
  }

  private receive(lease: PlatformSessionLease, settings: WorkspaceNotificationSettingsResponse): void {
    if (!this.isCurrent(lease)) return;
    const matches = settings.preferences.filter(value => value.eventCategory === CATEGORY && value.channel === "IN_APP");
    if (matches.length !== 1) {
      this.fail(lease, "Buyer and Sales message alerts are unavailable for this workspace.");
      return;
    }
    this.saving.set(false);
    this.loadState.set({ lease, preference: matches[0], settingsVersion: settings.version });
  }

  private fail(lease: PlatformSessionLease, error: string): void {
    if (!this.isCurrent(lease)) return;
    this.saving.set(false);
    this.loadState.set({ lease, error });
  }
}
