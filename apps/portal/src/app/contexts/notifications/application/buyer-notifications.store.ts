import { computed, inject, Injectable, signal } from "@angular/core";
import {
  NexaApiError,
  NexaNotificationsApi,
  type NotificationPageResponse,
} from "@nexa/api";
import { firstValueFrom } from "rxjs";
import {
  canAccessPortalFeature,
  PORTAL_ACCESS_RULES,
} from "../../../core/portal-access-policy";
import {
  PortalSessionStore,
  type PortalSessionLease,
} from "../../tenant-access-governance/application/public-api";

interface InboxState {
  readonly lease: PortalSessionLease;
  readonly unreadOnly: boolean;
  readonly loading: boolean;
  readonly page: NotificationPageResponse | null;
  readonly error: string | null;
}

@Injectable({ providedIn: "root" })
export class BuyerNotificationsStore {
  private readonly sessions = inject(PortalSessionStore);
  private readonly api = inject(NexaNotificationsApi);
  private readonly inbox = signal<InboxState | null>(null);
  private readonly count = signal<{
    lease: PortalSessionLease;
    value: number;
  } | null>(null);
  private countVersion = 0;

  readonly canRead = computed(() => {
    const state = this.sessions.state();
    return (
      state.status === "authenticated" &&
      canAccessPortalFeature(state.session, PORTAL_ACCESS_RULES.notifications)
    );
  });
  readonly unreadCount = computed(() => {
    const count = this.count();
    return count && this.isCurrent(count.lease) ? count.value : null;
  });
  readonly state = computed(() => {
    const inbox = this.inbox();
    return inbox && this.isCurrent(inbox.lease) ? inbox : null;
  });

  async refreshCount(): Promise<void> {
    const lease = this.getLease();
    if (!lease) return;
    const version = ++this.countVersion;
    try {
      const response = await firstValueFrom(this.api.unreadCount());
      if (this.isCurrent(lease) && version === this.countVersion) {
        this.setCount(lease, response.unreadCount);
      }
    } catch (error) {
      if (!this.isCurrent(lease) || version !== this.countVersion) return;
      this.count.set(null);
      this.handleAccessError(error, lease);
    }
  }

  async load(unreadOnly = this.state()?.unreadOnly ?? false): Promise<void> {
    await this.loadInbox(unreadOnly);
  }

  async markRead(id: string): Promise<void> {
    const current = this.state();
    if (
      !current ||
      current.loading ||
      !current.page?.items.some(
        (item) => item.id === id && item.readAt === null,
      )
    )
      return;
    await this.loadInbox(current.unreadOnly, id);
  }

  private async loadInbox(
    unreadOnly: boolean,
    markRead?: string,
  ): Promise<void> {
    const lease = this.getLease();
    const current = this.state();
    if (!lease || current?.loading) return;

    const page = current?.unreadOnly === unreadOnly ? current.page : null;
    this.inbox.set({ lease, unreadOnly, loading: true, page, error: null });
    let markConfirmed = false;
    try {
      if (markRead !== undefined) {
        await firstValueFrom(this.api.markRead(markRead));
        if (!this.isCurrent(lease)) return;
        markConfirmed = true;
        this.countVersion++;
        this.count.set(null);
      }
      const result = await firstValueFrom(this.api.list(unreadOnly));
      if (!this.isCurrent(lease)) return;
      this.countVersion++;
      this.setCount(lease, result.unreadCount);
      this.inbox.set({
        lease,
        unreadOnly,
        loading: false,
        page: result,
        error: null,
      });
    } catch (error) {
      if (!this.isCurrent(lease)) return;
      this.handleAccessError(error, lease);
      this.inbox.set({
        lease,
        unreadOnly,
        loading: false,
        page: markRead === undefined ? page : null,
        error:
          markRead === undefined
            ? "Notifications could not be loaded."
            : markConfirmed
              ? "The notification was marked as read. Refresh to update the inbox."
              : "We could not confirm the notification was marked as read. Refresh to check its status.",
      });
    }
  }

  private getLease(): PortalSessionLease | null {
    return this.canRead() ? this.sessions.captureSessionLease() : null;
  }

  private isCurrent(lease: PortalSessionLease): boolean {
    return this.canRead() && this.sessions.isSessionLeaseCurrent(lease);
  }

  private setCount(lease: PortalSessionLease, value: number): void {
    this.count.set(
      Number.isSafeInteger(value) && value >= 0 ? { lease, value } : null,
    );
  }

  private handleAccessError(error: unknown, lease: PortalSessionLease): void {
    if (!(error instanceof NexaApiError)) return;
    if (error.kind === "unauthenticated")
      this.sessions.expireSessionIfCurrent(lease);
    if (
      error.kind === "forbidden" &&
      error.problem?.code === "ACCESS_CONTEXT_INVALID"
    ) {
      this.sessions.invalidateContextIfCurrent(lease);
    }
  }
}
