import { type BuyerSalesMessage, type NexaCommandRetryStore } from "@nexa/api";
import { type PortalSessionLease } from "../../tenant-access-governance/application/public-api";

export const BUYER_CHAT_DRAFT_KEY_PREFIX = "nexa:buyer:chat-draft:";
export const BUYER_CHAT_MAX_BODY_LENGTH = 4000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface StoredBuyerChatDraft {
  readonly body: string;
  readonly pendingKey: string | null;
}

export interface PendingBuyerChatMessage {
  readonly body: string;
  readonly key: string;
}

export function buyerChatDraftStorageKey(
  scope: PortalSessionLease["scope"],
): string | null {
  const segments = [
    scope.userId,
    scope.tenantId,
    scope.workspaceId,
    scope.membershipId,
  ];
  if (segments.some((segment) => typeof segment !== "string" || !segment.trim())) {
    return null;
  }
  return (
    BUYER_CHAT_DRAFT_KEY_PREFIX +
    segments.map((segment) => encodeURIComponent(segment)).join(":")
  );
}

export function readBuyerChatDraft(
  store: NexaCommandRetryStore,
  scope: PortalSessionLease["scope"],
): StoredBuyerChatDraft | null {
  const key = buyerChatDraftStorageKey(scope);
  if (!key) return null;

  let raw: string | null;
  try {
    raw = store.read(key);
  } catch {
    return null;
  }
  if (!raw) return null;

  const parsed = parseStoredBuyerChatDraft(raw);
  if (!parsed) {
    try {
      store.remove(key);
    } catch {
      // Ignore cleanup failures for malformed persisted drafts.
    }
    return null;
  }
  return parsed;
}

export function persistBuyerChatDraft(
  store: NexaCommandRetryStore,
  scope: PortalSessionLease["scope"],
  draft: string,
  pending: PendingBuyerChatMessage | null,
): void {
  const key = buyerChatDraftStorageKey(scope);
  if (!key) return;

  const rawBody = pending ? pending.body : draft;
  const body = rawBody.slice(0, BUYER_CHAT_MAX_BODY_LENGTH);
  const pendingKey =
    pending && UUID_PATTERN.test(pending.key) && body.trim().length > 0
      ? pending.key
      : null;

  if (body.length === 0 && pendingKey === null) {
    try {
      store.remove(key);
    } catch {
      // Ignore cleanup failures when storage refuses removal.
    }
    return;
  }

  try {
    store.write(key, JSON.stringify({ body, pendingKey }));
  } catch {
    // Keep the draft in component state if storage write fails.
  }
}

export function mergeBuyerMessages(
  existing: readonly BuyerSalesMessage[],
  incoming: readonly BuyerSalesMessage[],
): { readonly messages: readonly BuyerSalesMessage[]; readonly addedIncomingCount: number } {
  const byId = new Map<string, BuyerSalesMessage>();
  for (const message of existing) {
    byId.set(message.id, message);
  }

  let addedIncomingCount = 0;
  for (const message of incoming) {
    if (!byId.has(message.id) && message.senderKind === "SALES") {
      addedIncomingCount += 1;
    }
    byId.set(message.id, message);
  }

  const messages = [...byId.values()].sort((left, right) => {
    const leftTime = Date.parse(left.createdAt);
    const rightTime = Date.parse(right.createdAt);
    const timeDelta =
      Number.isFinite(leftTime) && Number.isFinite(rightTime)
        ? leftTime - rightTime
        : 0;
    return timeDelta || left.id.localeCompare(right.id);
  });

  return { messages, addedIncomingCount };
}

function parseStoredBuyerChatDraft(raw: string): StoredBuyerChatDraft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }

  const candidate = parsed as Partial<StoredBuyerChatDraft>;
  if (
    typeof candidate.body !== "string" ||
    candidate.body.length > BUYER_CHAT_MAX_BODY_LENGTH
  ) {
    return null;
  }

  const pendingKey = candidate.pendingKey ?? null;
  if (
    pendingKey !== null &&
    (typeof pendingKey !== "string" ||
      !UUID_PATTERN.test(pendingKey) ||
      candidate.body.trim().length === 0)
  ) {
    return null;
  }
  if (candidate.body.length === 0 && pendingKey === null) {
    return null;
  }

  return { body: candidate.body, pendingKey };
}
