import { HttpClient } from "@angular/common/http";
import { inject, Injectable } from "@angular/core";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";
import type {
  NotificationPageResponse,
  NotificationPreferenceResponse,
  NotificationUnreadCountResponse,
  WorkspaceNotificationSettingsResponse,
} from "../contracts/notifications.contracts";

@Injectable({ providedIn: "root" })
export class NexaNotificationsApi {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = inject(NEXA_API_HTTP_CONFIGURATION).apiBaseUrl;
  private readonly url = this.baseUrl + "/notifications";

  list(unread = false) {
    return this.http.get<NotificationPageResponse>(this.url, {
      params: { unread },
    });
  }

  unreadCount() {
    return this.http.get<NotificationUnreadCountResponse>(
      `${this.url}/unread-count`,
    );
  }

  markRead(id: string) {
    return this.http.post<void>(
      `${this.url}/${encodeURIComponent(id)}/read`,
      null,
    );
  }

  workspaceSettings(workspaceId: string) {
    return this.http.get<WorkspaceNotificationSettingsResponse>(
      this.workspaceSettingsUrl(workspaceId),
    );
  }

  updateWorkspacePreference(
    workspaceId: string,
    preference: NotificationPreferenceResponse,
    settingsVersion: number,
  ) {
    return this.http.patch<WorkspaceNotificationSettingsResponse>(
      this.workspaceSettingsUrl(workspaceId),
      { preferences: [preference] },
      { headers: { "If-Match": `"${settingsVersion}"` } },
    );
  }

  private workspaceSettingsUrl(workspaceId: string): string {
    return `${this.baseUrl}/workspaces/${encodeURIComponent(workspaceId)}/notifications`;
  }
}
