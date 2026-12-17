export interface NotificationResponse {
  readonly id: string;
  readonly category: string;
  readonly title: string;
  readonly message: string;
  readonly deepLink: string | null;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly createdAt: string;
  readonly readAt: string | null;
}

export interface NotificationUnreadCountResponse {
  readonly unreadCount: number;
}

export interface NotificationPageResponse extends NotificationUnreadCountResponse {
  readonly items: readonly NotificationResponse[];
  readonly limit: number;
}

export interface NotificationPreferenceResponse {
  readonly eventCategory: string;
  readonly channel: string;
  readonly enabled: boolean;
  readonly version: number;
}

export interface WorkspaceNotificationSettingsResponse {
  readonly preferences: readonly NotificationPreferenceResponse[];
  readonly version: number;
}
