import type { Route } from "@angular/router";
import { requirePortalCapability } from "../../../core/portal-capability.guard";
import { PORTAL_ACCESS_RULES } from "../../../core/portal-access-policy";

export const PORTAL_CONVERSATION_ROUTE: Route = {
  path: "messages",
  title: "Messages with Sales | Nexa Buyer",
  canActivate: [requirePortalCapability],
  data: { portalAccessRule: PORTAL_ACCESS_RULES.messagesRead },
  loadComponent: () =>
    import("./buyer-conversation-page.component").then((module) => module.BuyerConversationPageComponent),
};
