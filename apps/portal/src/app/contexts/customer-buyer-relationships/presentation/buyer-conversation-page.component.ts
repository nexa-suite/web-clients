import { DatePipe } from "@angular/common";
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  type ElementRef,
  inject,
  Injector,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  NexaApiError,
  NexaBuyerSalesMessagesApi,
  NexaCommandRetryStore,
  type BuyerSalesMessage,
} from "@nexa/api";
import {
  NexaButton,
  NexaLoadingSkeleton,
  NexaStatusChip,
  NexaSurface,
  type NexaStatusTone,
} from "nexa-ui";
import { timer } from "rxjs";
import { canAccessPortalFeature, PORTAL_ACCESS_RULES } from "../../../core/portal-access-policy";
import { PortalSessionStore, type PortalSessionLease } from "../../tenant-access-governance/application/public-api";
import {
  BUYER_CHAT_MAX_BODY_LENGTH,
  mergeBuyerMessages,
  persistBuyerChatDraft,
  readBuyerChatDraft,
  type PendingBuyerChatMessage,
} from "./buyer-conversation-draft.storage";

const BOTTOM_STICK_THRESHOLD_PX = 48;

const BUYER_QUICK_PROMPTS = [
  "Request delivery ETA",
  "Confirm receiving dock window",
  "Ask for invoice or document",
] as const;

interface ComposerStatus {
  readonly label: string;
  readonly tone: NexaStatusTone;
}

@Component({
  selector: "portal-buyer-conversation-page",
  imports: [DatePipe, NexaButton, NexaLoadingSkeleton, NexaStatusChip, NexaSurface],
  templateUrl: "./buyer-conversation-page.component.html",
  styleUrl: "./buyer-conversation-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BuyerConversationPageComponent {
  private readonly api = inject(NexaBuyerSalesMessagesApi);
  private readonly sessions = inject(PortalSessionStore);
  private readonly retryStore = inject(NexaCommandRetryStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly messageViewport = viewChild<ElementRef<HTMLElement>>("messageViewport");
  private readonly activeLease = signal<PortalSessionLease | null>(null);
  private readonly items = signal<readonly BuyerSalesMessage[]>([]);
  private readonly pending = signal<PendingBuyerChatMessage | null>(null);
  private readonly sendStatus = signal("");
  private readonly rejectedByServer = signal(false);
  private readonly isNearBottom = signal(true);
  private cursor: string | null = null;
  private scrollPendingFor: PortalSessionLease | null = null;

  protected readonly maxBodyLength = BUYER_CHAT_MAX_BODY_LENGTH;
  protected readonly quickPrompts = BUYER_QUICK_PROMPTS;
  protected readonly loading = signal(false);
  protected readonly loaded = signal(false);
  protected readonly hasMore = signal(false);
  protected readonly readError = signal("");
  protected readonly sending = signal(false);
  protected readonly sendError = signal("");
  protected readonly draft = signal("");
  protected readonly unreadIncomingCount = signal(0);
  protected readonly canRead = computed(() => this.canAccess(PORTAL_ACCESS_RULES.messagesRead));
  protected readonly canWrite = computed(() => this.canAccess(PORTAL_ACCESS_RULES.messagesWrite));
  protected readonly messages = computed(() => {
    const lease = this.activeLease();
    return lease && this.sessions.isSessionLeaseCurrent(lease) ? this.items() : [];
  });
  protected readonly retryPending = computed(() => this.pending() !== null);
  protected readonly threadStatusTone = computed<NexaStatusTone>(() => {
    if (this.readError()) return "danger";
    if (this.loading() && !this.loaded()) return "info";
    if (this.hasMore()) return "info";
    return "success";
  });
  protected readonly threadStatusLabel = computed(() => {
    if (this.readError()) return "Sync issue";
    if (this.loading() && !this.loaded()) return "Loading";
    if (this.hasMore()) return "More history";
    return "Up to date";
  });
  protected readonly composerStatus = computed<ComposerStatus | null>(() => {
    if (this.sending()) return { label: "Sending…", tone: "info" };
    if (this.retryPending()) return { label: "Send not confirmed — retry available", tone: "warning" };
    if (this.rejectedByServer()) return { label: "Rejected by server", tone: "danger" };
    const status = this.sendStatus();
    if (status) return { label: status, tone: "success" };
    if (this.draft().length > 0) return { label: "Draft saved on this device", tone: "info" };
    return null;
  });

  constructor() {
    effect(() => {
      const current = this.canRead() ? this.sessions.captureSessionLease() : null;
      untracked(() => {
        const previous = this.activeLease();
        if (previous?.epoch === current?.epoch) return;
        this.activeLease.set(current);
        this.items.set([]);
        this.pending.set(null);
        this.draft.set("");
        this.cursor = null;
        this.loaded.set(false);
        this.loading.set(false);
        this.hasMore.set(false);
        this.sending.set(false);
        this.readError.set("");
        this.sendError.set("");
        this.sendStatus.set("");
        this.rejectedByServer.set(false);
        this.unreadIncomingCount.set(0);
        this.isNearBottom.set(true);
        if (!current) return;

        const restored = readBuyerChatDraft(this.retryStore, current.scope);
        if (restored) {
          if (restored.pendingKey !== null) {
            this.pending.set({ body: restored.body, key: restored.pendingKey });
            this.draft.set(restored.body);
            this.sendError.set(
              "Previous send was interrupted. Retry with the same confirmation key or edit as a new draft.",
            );
          } else {
            this.draft.set(restored.body);
          }
        }
        this.load();
      });
    });

    timer(15_000, 15_000).pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (this.loaded() && !this.hasMore() && !this.readError()) this.load();
    });
  }

  protected load(): void {
    const lease = this.activeLease();
    if (!lease || !this.sessions.isSessionLeaseCurrent(lease) || this.loading()) return;
    const wasLoaded = this.loaded();
    this.loading.set(true);
    this.readError.set("");
    this.api.listBuyer(this.cursor ?? undefined).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (page) => {
        if (!this.sessions.isSessionLeaseCurrent(lease)) return;
        const lastItem = page?.items?.at(-1);
        if (!Array.isArray(page?.items) ||
            page.items.some((message) => message?.buyerMembershipId !== lease.scope.membershipId) ||
            (lastItem && page.nextAfterMessageId !== lastItem.id) ||
            (page.hasMore && !lastItem)) {
          this.failRead();
          return;
        }
        const { messages, addedIncomingCount } = mergeBuyerMessages(this.items(), page.items);
        this.items.set(messages);
        this.cursor = page.nextAfterMessageId ?? this.cursor;
        this.hasMore.set(page.hasMore);
        this.loaded.set(true);
        this.loading.set(false);

        if (!wasLoaded || this.isNearBottom()) {
          this.unreadIncomingCount.set(0);
          this.isNearBottom.set(true);
          if (!wasLoaded || page.items.length > 0) this.scheduleScrollToBottom(lease);
        } else if (addedIncomingCount > 0) {
          this.unreadIncomingCount.update((count) => count + addedIncomingCount);
        }
      },
      error: (error: unknown) => {
        if (!this.sessions.isSessionLeaseCurrent(lease)) return;
        if (this.endSessionIfRequired(lease, error)) return;
        this.failRead(error);
      },
    });
  }

  protected onDraftInput(value: string): void {
    if (this.retryPending()) return;
    this.draft.set(value);
    this.sendStatus.set("");
    if (this.rejectedByServer()) {
      this.rejectedByServer.set(false);
      this.sendError.set("");
    }
    const lease = this.activeLease();
    if (lease && this.sessions.isSessionLeaseCurrent(lease)) {
      persistBuyerChatDraft(this.retryStore, lease.scope, value, null);
    }
  }

  protected applyQuickPrompt(prompt: string): void {
    if (this.retryPending() || this.sending() || this.draft().trim()) return;
    this.onDraftInput(prompt);
  }

  protected editPendingDraft(): void {
    const lease = this.activeLease();
    const currentPending = this.pending();
    if (!lease || !this.sessions.isSessionLeaseCurrent(lease) || this.sending() || !currentPending) return;
    this.pending.set(null);
    this.draft.set(currentPending.body);
    this.sendError.set("");
    this.rejectedByServer.set(false);
    persistBuyerChatDraft(this.retryStore, lease.scope, currentPending.body, null);
  }

  protected onViewportScroll(): void {
    const viewport = this.messageViewport()?.nativeElement;
    if (!viewport) return;
    const distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
    const nearBottom = distanceFromBottom <= BOTTOM_STICK_THRESHOLD_PX;
    this.isNearBottom.set(nearBottom);
    if (nearBottom && this.unreadIncomingCount() > 0) {
      this.unreadIncomingCount.set(0);
    }
  }

  protected jumpToLatest(): void {
    this.unreadIncomingCount.set(0);
    this.isNearBottom.set(true);
    this.applyScrollToBottom();
  }

  protected send(event: SubmitEvent): void {
    event.preventDefault();
    const lease = this.activeLease();
    if (!lease || !this.sessions.isSessionLeaseCurrent(lease) || !this.canWrite() || this.sending()) return;
    const body = this.draft().trim();
    const previous = this.pending();
    if (!previous && (!body || body.length > BUYER_CHAT_MAX_BODY_LENGTH)) return;
    const command = previous ?? { body, key: crypto.randomUUID() };
    this.pending.set(command);
    this.sending.set(true);
    this.sendError.set("");
    this.sendStatus.set("");
    this.rejectedByServer.set(false);
    persistBuyerChatDraft(this.retryStore, lease.scope, this.draft(), command);

    this.api.sendBuyer(command.body, command.key).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (message) => {
        if (!this.sessions.isSessionLeaseCurrent(lease)) return;
        if (message?.buyerMembershipId !== lease.scope.membershipId || message.senderKind !== "BUYER") {
          this.failSend();
          return;
        }
        this.pending.set(null);
        this.draft.set("");
        persistBuyerChatDraft(this.retryStore, lease.scope, "", null);
        this.sending.set(false);
        this.rejectedByServer.set(false);
        this.sendStatus.set("Message sent");
        const { messages } = mergeBuyerMessages(this.items(), [message]);
        this.items.set(messages);
        this.unreadIncomingCount.set(0);
        this.isNearBottom.set(true);
        this.scheduleScrollToBottom(lease);
        this.load();
      },
      error: (error: unknown) => {
        if (!this.sessions.isSessionLeaseCurrent(lease)) return;
        if (this.endSessionIfRequired(lease, error)) return;
        this.failSend(error, lease);
      },
    });
  }

  private scheduleScrollToBottom(lease: PortalSessionLease): void {
    if (this.scrollPendingFor === lease) return;
    this.scrollPendingFor = lease;
    afterNextRender(
      () => {
        if (this.scrollPendingFor !== lease) return;
        this.scrollPendingFor = null;
        if (this.sessions.isSessionLeaseCurrent(lease) && this.isNearBottom()) {
          this.applyScrollToBottom();
        }
      },
      { injector: this.injector },
    );
  }

  private applyScrollToBottom(): void {
    const viewport = this.messageViewport()?.nativeElement;
    if (!viewport) return;
    viewport.scrollTop = viewport.scrollHeight;
  }

  private canAccess(rule: (typeof PORTAL_ACCESS_RULES)[keyof typeof PORTAL_ACCESS_RULES]): boolean {
    const current = this.sessions.state();
    return current.status === "authenticated" && canAccessPortalFeature(current.session, rule);
  }

  private failRead(error?: unknown): void {
    this.loading.set(false);
    if (error instanceof NexaApiError && error.kind === "forbidden") {
      this.items.set([]);
      this.cursor = null;
      this.loaded.set(false);
      this.hasMore.set(false);
      this.unreadIncomingCount.set(0);
      this.readError.set("Your current Buyer account does not have access to messages.");
      return;
    }
    this.readError.set("Messages could not be loaded. Try again.");
  }

  private failSend(error?: unknown, lease?: PortalSessionLease): void {
    this.sending.set(false);
    if (error instanceof NexaApiError && ["validation", "forbidden", "not-found", "conflict"].includes(error.kind) && error.problem?.retryable !== true) {
      this.pending.set(null);
      this.rejectedByServer.set(true);
      if (lease && this.sessions.isSessionLeaseCurrent(lease)) {
        persistBuyerChatDraft(this.retryStore, lease.scope, this.draft(), null);
      }
      this.sendError.set("The message was rejected. Check your access and message before trying again.");
      return;
    }
    this.rejectedByServer.set(false);
    this.sendError.set("The send could not be confirmed. Retry to check or complete the same send.");
  }

  private endSessionIfRequired(lease: PortalSessionLease, error: unknown): boolean {
    if (!(error instanceof NexaApiError)) return false;
    if (error.kind === "unauthenticated") return this.sessions.expireSessionIfCurrent(lease);
    return error.kind === "forbidden" && error.problem?.code === "ACCESS_CONTEXT_INVALID" &&
      this.sessions.invalidateContextIfCurrent(lease);
  }
}
