import { ChangeDetectionStrategy, Component, computed, inject } from "@angular/core";
import { NexaOwnProfileApi, type OwnProfileDetails } from "@nexa/api";
import { NexaOwnProfile } from "nexa-ui";
import { EMPTY, tap } from "rxjs";
import { PlatformSessionStore } from "../application/public-api";
import { PlatformWorkspaceNotificationSettings } from "./platform-workspace-notification-settings.component";

@Component({
  selector: "platform-own-profile-page",
  imports: [NexaOwnProfile, PlatformWorkspaceNotificationSettings],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nexa-own-profile
      [sessionEpoch]="epoch()"
      [tenant]="session()?.tenant?.tenantName || session()?.tenant?.tenantSlug"
      [workspace]="session()?.workspace?.workspaceName || session()?.workspace?.workspaceSlug"
      [readProfile]="readProfile"
      [saveProfile]="saveProfile"
    />
    <platform-workspace-notification-settings />
  `,
})
export class PlatformOwnProfilePageComponent {
  private readonly sessions = inject(PlatformSessionStore);
  private readonly api = inject(NexaOwnProfileApi);
  protected readonly session = computed(() => {
    const state = this.sessions.state();
    return state.status === "authenticated" ? state.session : null;
  });
  protected readonly epoch = computed(() => this.sessions.captureSessionLease()?.epoch ?? null);
  protected readonly readProfile = () => this.api.read();
  protected readonly saveProfile = (details: OwnProfileDetails, version: number) => {
    const lease = this.sessions.captureSessionLease();
    return lease
      ? this.api.update(details, version).pipe(tap(profile => this.sessions.applyOwnProfile(lease, profile)))
      : EMPTY;
  };
}
