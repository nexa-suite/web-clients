import { DatePipe, DOCUMENT } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  untracked,
} from "@angular/core";
import { NexaButton, startForegroundRefresh } from "nexa-ui";
import { RouterLink } from "@angular/router";
import { NEVER, from, map, of } from "rxjs";
import { canAccessPortalFeature, PORTAL_ACCESS_RULES } from "../../../core/portal-access-policy";
import { PortalSessionStore } from "../../tenant-access-governance/application/public-api";
import { BuyerNotificationsStore } from "../application/buyer-notifications.store";

@Component({
  selector: "portal-buyer-notifications-page",
  imports: [DatePipe, NexaButton, RouterLink],
  templateUrl: "./buyer-notifications-page.component.html",
  styleUrl: "./buyer-notifications-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BuyerNotificationsPageComponent {
  protected readonly store = inject(BuyerNotificationsStore);
  private readonly sessions = inject(PortalSessionStore);

  protected readonly canOpenMessages = computed(() => {
    const state = this.sessions.state();
    return state.status === "authenticated" && canAccessPortalFeature(state.session, PORTAL_ACCESS_RULES.messagesRead);
  });

  constructor() {
    startForegroundRefresh({
      document: inject(DOCUMENT), destroyRef: inject(DestroyRef), stopWhen: NEVER,
      refresh: () => this.store.canRead()
        ? from(this.store.load(this.store.state()?.unreadOnly ?? false)).pipe(map(() => true))
        : of(true),
    });
    effect(() => {
      if (this.store.canRead() && this.sessions.captureSessionLease()) {
        untracked(() => void this.store.load());
      }
    });
  }
}
