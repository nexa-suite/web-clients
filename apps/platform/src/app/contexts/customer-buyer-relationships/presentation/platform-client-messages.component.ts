import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { DatePipe, DOCUMENT } from "@angular/common";
import {
  NexaApiError,
  NexaBuyerSalesMessagesApi,
  NexaCommandRetryStore,
  NexaPlatformClientAccountsApi,
  type BuyerSalesMessage,
} from "@nexa/api";
import {
  NexaButton,
  NexaLoadingSkeleton,
  NexaStatusChip,
  NexaSurface,
} from "nexa-ui";
import { firstValueFrom } from "rxjs";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
} from "../../tenant-access-governance/application/public-api";

interface Destination {
  readonly membershipId: string;
  readonly displayName: string | null;
  readonly email: string | null;
  readonly label: string;
}

interface DraftMessage {
  readonly recipient: string;
  readonly body: string;
  readonly key: string;
}

interface PersistedChatDraft {
  readonly body: string;
  readonly pendingKey: string | null;
  readonly recipient: string;
}

export type PlatformChatSendState =
  | "idle"
  | "sending"
  | "sent"
  | "unconfirmed"
  | "rejected";

type LoadErrorKind = "none" | "connection" | "access" | "other";

const MAX_BODY_LENGTH = 4000;
const NEAR_BOTTOM_THRESHOLD_PX = 32;
const PLATFORM_QUICK_PROMPTS = [
  "Confirmar horario de entrega",
  "Actualizar estado de despacho",
  "Solicitar confirmación de recepción",
] as const;

function formatBuyerLabel(link: {
  readonly displayName?: string | null;
  readonly email?: string | null;
}): string {
  const displayName = link.displayName?.trim() || null;
  const email = link.email?.trim() || null;
  if (displayName && email) return `${displayName} (${email})`;
  return displayName || email || "Comprador vinculado";
}

@Component({
  selector: "platform-client-messages",
  imports: [
    DatePipe,
    NexaButton,
    NexaLoadingSkeleton,
    NexaStatusChip,
    NexaSurface,
  ],
  templateUrl: "./platform-client-messages.component.html",
  styleUrl: "./platform-client-messages.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformClientMessagesComponent {
  readonly accountId = input.required<string>();
  readonly canSend = input.required<boolean>();

  private readonly api = inject(NexaBuyerSalesMessagesApi);
  private readonly accounts = inject(NexaPlatformClientAccountsApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly retryStore = inject(NexaCommandRetryStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private readonly viewport =
    viewChild<ElementRef<HTMLOListElement>>("messageViewport");

  private lease: PlatformSessionLease | null = null;
  private conversationGeneration = 0;
  private activeAccountId: string | null = null;
  private activeCanSend: boolean | null = null;
  private cursor: string | undefined;
  private recipientPage = 0;
  private isNearBottom = true;

  protected readonly loaded = signal(false);
  protected readonly recipients = signal<Destination[]>([]);
  protected readonly moreRecipients = signal(false);
  protected readonly recipientsLoading = signal(false);
  protected readonly recipientError = signal("");
  protected readonly recipient = signal("");
  protected readonly body = signal("");
  protected readonly messages = signal<BuyerSalesMessage[]>([]);
  protected readonly loading = signal(false);
  protected readonly loadError = signal("");
  protected readonly loadErrorKind = signal<LoadErrorKind>("none");
  protected readonly sendError = signal("");
  protected readonly sendState = signal<PlatformChatSendState>("idle");
  protected readonly sending = signal(false);
  protected readonly pending = signal<DraftMessage | null>(null);
  protected readonly hasMore = signal(false);
  protected readonly unreadIncomingCount = signal(0);
  protected readonly quickPrompts = PLATFORM_QUICK_PROMPTS;

  protected readonly buyerLookup = computed(
    () =>
      new Map(
        this.recipients().map((buyer) => [buyer.membershipId, buyer]),
      ),
  );
  protected readonly activeRecipient = computed(
    () => this.buyerLookup().get(this.recipient()) ?? null,
  );

  constructor() {
    effect(() => {
      const targetAccountId = this.accountId();
      const canSend = this.canSend();
      const lease = this.sessions.captureSessionLease();
      untracked(() => {
        if (
          targetAccountId !== this.activeAccountId ||
          lease?.epoch !== this.lease?.epoch
        ) {
          this.activeAccountId = targetAccountId;
          this.activeCanSend = canSend;
          const generation = ++this.conversationGeneration;
          this.lease = lease;
          this.resetConversationState();
          if (!lease) return;
          this.restoreDraftState(targetAccountId);
          void this.refresh(targetAccountId, generation);
          if (canSend) {
            void this.loadRecipients(targetAccountId, generation);
          }
          return;
        }

        if (canSend !== this.activeCanSend) {
          this.activeCanSend = canSend;
          if (
            canSend &&
            this.recipients().length === 0 &&
            !this.recipientsLoading()
          ) {
            void this.loadRecipients(
              targetAccountId,
              this.conversationGeneration,
            );
          }
        }
      });
    });

    const timer = this.document.defaultView?.setInterval(() => {
      if (
        this.document.visibilityState === "visible" &&
        this.loaded() &&
        !this.hasMore() &&
        !this.loadError()
      ) {
        void this.refresh();
      }
    }, 15_000);
    this.destroyRef.onDestroy(() =>
      this.document.defaultView?.clearInterval(timer),
    );
  }

  protected async refresh(
    targetAccountId = this.accountId(),
    generation = this.conversationGeneration,
  ): Promise<void> {
    if (!this.isCurrent(targetAccountId, generation) || this.loading()) return;
    this.loading.set(true);
    this.loadError.set("");
    this.loadErrorKind.set("none");
    try {
      const page = await firstValueFrom(
        this.api.listForAccount(targetAccountId, this.cursor),
      );
      if (!this.isCurrent(targetAccountId, generation)) return;
      if (
        !Array.isArray(page?.items) ||
        page.items.some((message) => message?.clientAccountId !== targetAccountId) ||
        (page.items.length > 0 && page.nextAfterMessageId !== page.items.at(-1)?.id) ||
        (page.items.length === 0 && page.hasMore)
      ) {
        throw new Error("Invalid account message page.");
      }
      const wasLoaded = this.loaded();
      const newBuyerMessages = this.merge(page.items);
      this.cursor = page.nextAfterMessageId ?? this.cursor;
      this.hasMore.set(page.hasMore);
      this.loaded.set(true);
      this.loadError.set("");
      this.loadErrorKind.set("none");

      if (wasLoaded && !this.isNearBottom && newBuyerMessages > 0) {
        this.unreadIncomingCount.update((count) => count + newBuyerMessages);
      } else if (this.isNearBottom) {
        this.unreadIncomingCount.set(0);
        this.scheduleScrollToBottom(targetAccountId, generation);
      }
    } catch (error) {
      if (this.isCurrent(targetAccountId, generation)) {
        if (
          error instanceof NexaApiError &&
          ["not-found", "forbidden", "unauthenticated"].includes(error.kind)
        ) {
          this.messages.set([]);
          this.cursor = undefined;
          this.hasMore.set(false);
          this.loaded.set(false);
          this.unreadIncomingCount.set(0);
          this.loadErrorKind.set("access");
          this.loadError.set(
            error.kind === "not-found"
              ? "No encontramos la conversación de este cliente."
              : "No tienes acceso a la conversación de este cliente.",
          );
        } else if (
          error instanceof NexaApiError &&
          (error.kind === "network" ||
            error.kind === "timeout" ||
            error.status === 0)
        ) {
          this.loadErrorKind.set("connection");
          this.loadError.set(
            "Sin conexión o tiempo de espera agotado al actualizar el chat.",
          );
        } else {
          this.loadErrorKind.set("other");
          this.loadError.set("No pudimos actualizar la conversación.");
        }
      }
    } finally {
      if (this.isCurrent(targetAccountId, generation)) {
        this.loading.set(false);
      }
    }
  }

  protected async loadRecipients(
    targetAccountId = this.accountId(),
    generation = this.conversationGeneration,
  ): Promise<void> {
    if (
      !this.canSend() ||
      !this.isCurrent(targetAccountId, generation) ||
      this.recipientsLoading()
    ) {
      return;
    }
    this.recipientsLoading.set(true);
    this.recipientError.set("");
    try {
      const response = await firstValueFrom(
        this.accounts.buyerLinks(targetAccountId, this.recipientPage),
      );
      if (!this.isCurrent(targetAccountId, generation)) return;
      const next: Destination[] = response.items
        .filter((link) => link.status === "ACTIVE")
        .map((link) => ({
          membershipId: link.membershipId,
          displayName: link.displayName?.trim() || null,
          email: link.email?.trim() || null,
          label: formatBuyerLabel(link),
        }));
      this.recipients.update((current) => {
        const merged = new Map(
          current.map((buyer) => [buyer.membershipId, buyer]),
        );
        for (const buyer of next) merged.set(buyer.membershipId, buyer);
        return [...merged.values()];
      });
      this.recipientPage = response.page + 1;
      this.moreRecipients.set(
        this.recipientPage * response.size < response.total,
      );
      const options = this.recipients();
      if (
        options.length === 1 &&
        !this.moreRecipients() &&
        !this.recipient()
      ) {
        this.recipient.set(options[0].membershipId);
      }
    } catch {
      if (this.isCurrent(targetAccountId, generation)) {
        this.recipientError.set(
          "No pudimos cargar los compradores asociados.",
        );
      }
    } finally {
      if (this.isCurrent(targetAccountId, generation)) {
        this.recipientsLoading.set(false);
      }
    }
  }

  protected async send(event?: SubmitEvent): Promise<void> {
    event?.preventDefault();
    const targetAccountId = this.accountId();
    const generation = this.conversationGeneration;
    if (
      !this.canSend() ||
      !this.isCurrent(targetAccountId, generation) ||
      this.sending()
    ) {
      return;
    }

    const body = this.body().trim();
    const recipient = this.recipient();
    let command = this.pending();
    if (!command) {
      if (
        !recipient ||
        !body ||
        body.length > MAX_BODY_LENGTH ||
        !this.recipients().some((option) => option.membershipId === recipient)
      ) {
        return;
      }
      command = { recipient, body, key: crypto.randomUUID() };
      this.pending.set(command);
      this.persistDraftState(targetAccountId);
    }

    this.sending.set(true);
    this.sendError.set("");
    this.sendState.set("sending");
    try {
      const message = await firstValueFrom(
        this.api.sendForAccount(
          targetAccountId,
          command.recipient,
          command.body,
          command.key,
        ),
      );
      if (!this.isCurrent(targetAccountId, generation)) return;
      if (
        message.clientAccountId !== targetAccountId ||
        message.buyerMembershipId !== command.recipient ||
        message.senderKind !== "SALES"
      ) {
        throw new Error("Invalid account message result.");
      }
      this.merge([message]);
      this.body.set("");
      this.pending.set(null);
      this.sendState.set("sent");
      this.sendError.set("");
      this.unreadIncomingCount.set(0);
      this.isNearBottom = true;
      this.persistDraftState(targetAccountId);
      this.scheduleScrollToBottom(targetAccountId, generation);
    } catch (error: unknown) {
      if (!this.isCurrent(targetAccountId, generation)) return;
      if (
        error instanceof NexaApiError &&
        ["validation", "forbidden", "not-found", "conflict"].includes(error.kind) &&
        error.problem?.retryable !== true
      ) {
        this.pending.set(null);
        this.sendState.set("rejected");
        this.sendError.set(
          "El servidor rechazó el mensaje. Revisa el destinatario y vuelve a intentarlo.",
        );
        this.persistDraftState(targetAccountId);
      } else {
        this.sendState.set("unconfirmed");
        this.sendError.set(
          "El envío quedó sin confirmar. Reintenta el mismo mensaje.",
        );
        this.persistDraftState(targetAccountId);
      }
    } finally {
      if (this.isCurrent(targetAccountId, generation)) {
        this.sending.set(false);
      }
    }
  }

  protected editAsNewDraft(): void {
    if (!this.isCurrent(this.accountId()) || this.sending()) return;
    this.pending.set(null);
    this.sendState.set("idle");
    this.sendError.set("");
    this.persistDraftState(this.accountId());
  }

  protected onBodyInput(value: string): void {
    if (!this.isCurrent(this.accountId()) || this.pending() !== null) return;
    this.body.set(value);
    if (this.sendState() === "sent" || this.sendState() === "rejected") {
      this.sendState.set("idle");
      this.sendError.set("");
    }
    this.persistDraftState(this.accountId());
  }

  protected applyQuickPrompt(prompt: string): void {
    if (this.pending() !== null || this.sending() || this.body().trim()) return;
    this.onBodyInput(prompt);
  }

  protected onRecipientChange(value: string): void {
    if (!this.isCurrent(this.accountId()) || this.pending() !== null) return;
    this.recipient.set(value);
    if (this.sendState() === "sent" || this.sendState() === "rejected") {
      this.sendState.set("idle");
      this.sendError.set("");
    }
    this.persistDraftState(this.accountId());
  }

  protected buyerIdentityLabel(membershipId: string): string {
    const match = this.buyerLookup().get(membershipId);
    if (!match) return "Comprador vinculado";
    const resolved = match.displayName || match.email || "Comprador vinculado";
    if (resolved === "Buyer" || resolved === "Ventas") {
      return match.label !== resolved ? match.label : `Comprador · ${resolved}`;
    }
    return resolved;
  }

  protected onViewportScroll(): void {
    const element = this.viewport()?.nativeElement;
    if (!element) return;
    const distanceFromBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight;
    const nearBottom = distanceFromBottom <= NEAR_BOTTOM_THRESHOLD_PX;
    this.isNearBottom = nearBottom;
    if (nearBottom && this.unreadIncomingCount() > 0) {
      this.unreadIncomingCount.set(0);
    }
  }

  protected jumpToLatest(): void {
    this.unreadIncomingCount.set(0);
    this.isNearBottom = true;
    this.scrollToBottomNow();
  }

  private isCurrent(
    expectedAccountId?: string,
    expectedGeneration?: number,
  ): boolean {
    return (
      !this.destroyRef.destroyed &&
      this.lease !== null &&
      this.sessions.isSessionLeaseCurrent(this.lease) &&
      (expectedAccountId === undefined ||
        (this.accountId() === expectedAccountId && this.activeAccountId === expectedAccountId)) &&
      (expectedGeneration === undefined ||
        this.conversationGeneration === expectedGeneration)
    );
  }

  private resetConversationState(): void {
    this.messages.set([]);
    this.cursor = undefined;
    this.loaded.set(false);
    this.loading.set(false);
    this.hasMore.set(false);
    this.loadError.set("");
    this.loadErrorKind.set("none");
    this.sendError.set("");
    this.sendState.set("idle");
    this.sending.set(false);
    this.pending.set(null);
    this.recipients.set([]);
    this.recipient.set("");
    this.recipientPage = 0;
    this.moreRecipients.set(false);
    this.recipientsLoading.set(false);
    this.recipientError.set("");
    this.body.set("");
    this.unreadIncomingCount.set(0);
    this.isNearBottom = true;
  }

  private draftStorageKey(accountId: string): string | null {
    const scope = this.lease?.scope;
    if (!scope) return null;
    const segments = [scope.userId, scope.tenantId, scope.workspaceId, scope.membershipId, accountId];
    if (segments.some((value) => !value?.trim())) return null;
    return `nexa:platform:chat-draft:${segments.map((value) => encodeURIComponent(value.trim())).join(":")}`;
  }

  private restoreDraftState(accountId: string): void {
    const storageKey = this.draftStorageKey(accountId);
    if (!storageKey) return;
    try {
      const raw = this.retryStore.read(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<PersistedChatDraft>;
      if (
        typeof parsed.body !== "string" ||
        typeof parsed.recipient !== "string" ||
        (parsed.pendingKey !== null && typeof parsed.pendingKey !== "string")
      ) {
        return;
      }
      this.body.set(parsed.body);
      this.recipient.set(parsed.recipient);
      if (
        parsed.pendingKey &&
        parsed.body.trim().length > 0 &&
        parsed.recipient.trim().length > 0
      ) {
        this.pending.set({
          recipient: parsed.recipient,
          body: parsed.body.trim(),
          key: parsed.pendingKey,
        });
        this.sendState.set("unconfirmed");
        this.sendError.set(
          "El envío quedó sin confirmar. Reintenta el mismo mensaje.",
        );
      }
    } catch {
      // Ignore malformed persisted draft state.
    }
  }

  private persistDraftState(accountId: string): void {
    const key = this.draftStorageKey(accountId);
    if (!key) return;
    const pending = this.pending();
    const body = (pending?.body ?? this.body()).slice(0, MAX_BODY_LENGTH);
    const recipient = (pending?.recipient ?? this.recipient()).slice(0, 128);
    const pendingKey = pending?.key ?? null;
    if (body.length === 0 && pendingKey === null) {
      try {
        this.retryStore.remove(key);
      } catch {
        // Ignore cleanup failures if storage is unavailable.
      }
      return;
    }
    if (
      pendingKey !== null &&
      (body.trim().length === 0 || recipient.trim().length === 0)
    ) {
      return;
    }
    try {
      this.retryStore.write(
        key,
        JSON.stringify({ body, pendingKey, recipient }),
      );
    } catch {
      // Ignore persistence failures so composing remains responsive.
    }
  }

  private merge(incoming: readonly BuyerSalesMessage[]): number {
    let newBuyerMessages = 0;
    this.messages.update((current) => {
      const merged = new Map(current.map((message) => [message.id, message]));
      for (const message of incoming) {
        if (!merged.has(message.id) && message.senderKind === "BUYER") {
          newBuyerMessages += 1;
        }
        merged.set(message.id, message);
      }
      return [...merged.values()].sort(
        (left, right) =>
          Date.parse(left.createdAt) - Date.parse(right.createdAt) ||
          left.id.localeCompare(right.id),
      );
    });
    return newBuyerMessages;
  }

  private scheduleScrollToBottom(
    expectedAccountId: string,
    expectedGeneration: number,
  ): void {
    const schedule =
      this.document.defaultView?.requestAnimationFrame?.bind(
        this.document.defaultView,
      ) ?? queueMicrotask;
    schedule(() => {
      if (!this.isCurrent(expectedAccountId, expectedGeneration)) return;
      if (!this.isNearBottom) return;
      this.scrollToBottomNow();
    });
  }

  private scrollToBottomNow(): void {
    const element = this.viewport()?.nativeElement;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }
}
