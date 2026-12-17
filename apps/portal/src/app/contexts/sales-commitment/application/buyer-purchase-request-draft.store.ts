import { computed, inject, Injectable, signal } from "@angular/core";
import { firstValueFrom } from "rxjs";
import {
  NexaApiError,
  NexaBuyerRelationshipsApi,
  NexaCommandRetryStore,
  NexaSalesCommitmentApi,
} from "@nexa/api";
import type {
  BuyerAddressResponse,
  BuyerDeliveryLeadPolicy,
  PurchaseRequestDraft,
  PurchaseRequestDraftLineInput,
  PurchaseRequestDraftReview,
  SetPurchaseRequestDraftPreferencesRequest,
} from "@nexa/api";
import {
  PortalSessionStore,
  type PortalSessionLease,
} from "../../tenant-access-governance/application/public-api";

export type BuyerDraftWorkflowStatus =
  | "idle"
  | "loading"
  | "ready"
  | "saving"
  | "submitting"
  | "unavailable"
  | "reload-required"
  | "submitted"
  | "error";

export interface BuyerDraftWorkflowState {
  readonly status: BuyerDraftWorkflowStatus;
  readonly draft: PurchaseRequestDraft | null;
  readonly review: PurchaseRequestDraftReview | null;
  readonly addresses: readonly BuyerAddressResponse[];
  readonly submissionKeyPending: boolean;
  readonly errorMessage: string | null;
}

export interface BuyerDeliveryLeadPolicyState {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly policy: BuyerDeliveryLeadPolicy | null;
  readonly errorMessage: string | null;
}

const EMPTY_STATE: BuyerDraftWorkflowState = {
  status: "idle",
  draft: null,
  review: null,
  addresses: [],
  submissionKeyPending: false,
  errorMessage: null,
};

const EMPTY_DELIVERY_LEAD_POLICY: BuyerDeliveryLeadPolicyState = {
  status: "idle",
  policy: null,
  errorMessage: null,
};

/** Buyer orchestration for the API-owned draft and submission lifecycle. */
@Injectable({ providedIn: "root" })
export class BuyerPurchaseRequestDraftStore {
  private readonly api = inject(NexaSalesCommitmentApi);
  private readonly relationships = inject(NexaBuyerRelationshipsApi);
  private readonly retryCommands = inject(NexaCommandRetryStore);
  private readonly sessions = inject(PortalSessionStore);
  private revision = 0;
  private readonly snapshot = signal<{
    readonly state: BuyerDraftWorkflowState;
    readonly lease: PortalSessionLease | null;
  }>({ state: EMPTY_STATE, lease: null });
  readonly busy = computed(() => ["loading", "saving", "submitting"].includes(this.state().status));
  private policyRevision = 0;
  private addressRevision = 0;
  private readonly policySnapshot = signal<{
    readonly state: BuyerDeliveryLeadPolicyState;
    readonly lease: PortalSessionLease | null;
  }>({ state: EMPTY_DELIVERY_LEAD_POLICY, lease: null });

  readonly state = computed(() => {
    const value = this.snapshot();
    return value.lease && this.sessions.isSessionLeaseCurrent(value.lease)
      ? value.state
      : EMPTY_STATE;
  });

  readonly deliveryLeadPolicy = computed(() => {
    const value = this.policySnapshot();
    return value.lease && this.sessions.isSessionLeaseCurrent(value.lease)
      ? value.state
      : EMPTY_DELIVERY_LEAD_POLICY;
  });

  async loadDeliveryLeadPolicy(): Promise<void> {
    const lease = this.sessions.captureSessionLease();
    if (!lease) return;
    const revision = ++this.policyRevision;
    this.writePolicy({ ...EMPTY_DELIVERY_LEAD_POLICY, status: "loading" }, lease);
    try {
      const response = await firstValueFrom(this.api.getBuyerDeliveryLeadPolicy());
      if (!this.isCurrentPolicy(revision, lease)) return;
      const policy = parseBuyerDeliveryLeadPolicy(response);
      if (!policy) throw new Error("Invalid Buyer delivery lead policy response.");
      this.writePolicy({ status: "ready", policy, errorMessage: null }, lease);
    } catch {
      if (!this.isCurrentPolicy(revision, lease)) return;
      this.writePolicy({
        status: "error",
        policy: null,
        errorMessage: "Delivery date rules could not be loaded. Retry before creating or submitting a request.",
      }, lease);
    }
  }

  async loadAddresses(accountId: string): Promise<void> {
    const lease = this.sessions.captureSessionLease();
    if (!lease || this.state().status === "unavailable") return;
    const revision = ++this.addressRevision;
    try {
      const addresses = await firstValueFrom(
        this.relationships.listAccountAddresses(accountId),
      );
      if (revision !== this.addressRevision || !this.sessions.isSessionLeaseCurrent(lease)) return;
      const state = this.state();
      this.write({ ...state, addresses: addresses.filter((item) => item.active) }, lease);
    } catch {
      if (revision !== this.addressRevision || !this.sessions.isSessionLeaseCurrent(lease)) return;
      const state = this.state();
      this.write({
        ...state,
        errorMessage: "Saved delivery addresses could not be loaded. Retry before selecting a destination.",
      }, lease);
    }
  }

  async createDraft(accountId: string, requestedDeliveryDate: string): Promise<PurchaseRequestDraft | null> {
    if (this.busy() || this.state().draft || this.state().status === "reload-required" || this.state().status === "unavailable") return null;
    const lease = this.sessions.captureSessionLease();
    if (!lease || !accountId.trim() || !this.allowsDeliveryDate(requestedDeliveryDate)) return null;
    const revision = ++this.revision;
    this.write({ ...EMPTY_STATE, status: "loading", addresses: this.state().addresses }, lease);
    try {
      const response = await firstValueFrom(
        this.api.createDraft({ clientAccountId: accountId, requestedDeliveryDate }),
      );
      if (!this.isCurrent(revision, lease)) return null;
      if (!response.body || response.body.clientAccountId !== accountId ||
          response.body.buyerMembershipId !== lease.scope.membershipId) throw new Error("Unexpected draft account.");
      this.write({
        status: "ready",
        draft: response.body,
        review: null,
        addresses: this.state().addresses,
        submissionKeyPending: this.pendingSubmission(response.body, lease),
        errorMessage: null,
      }, lease);
      return response.body;
    } catch (error: unknown) {
      if (!this.isCurrent(revision, lease) || this.hideUnavailableDraft(error, lease)) return null;
      this.write({
        ...this.state(),
        status: "error",
        errorMessage: "The draft could not be confirmed. Open My requests to check whether it was created before starting another draft.",
      }, lease);
      return null;
    }
  }

  async loadDraft(draftId: string): Promise<void> {
    const lease = this.sessions.captureSessionLease();
    if (!lease || !draftId.trim() || this.busy()) return;
    const revision = ++this.revision;
    const previous = this.state();
    this.write({
      ...EMPTY_STATE,
      status: "loading",
      addresses: previous.addresses,
    }, lease);
    try {
      const response = await firstValueFrom(this.api.getDraft(draftId));
      if (!this.isCurrent(revision, lease)) return;
      if (!response.body || response.body.id !== draftId ||
          response.body.buyerMembershipId !== lease.scope.membershipId) throw new Error("Unexpected draft identity.");
      const pending = this.pendingSubmission(response.body, lease);
      this.write({
        status: response.body.status === "SUBMITTED" ? "submitted" : "ready",
        draft: response.body,
        review: null,
        addresses: this.state().addresses,
        submissionKeyPending: pending,
        errorMessage: null,
      }, lease);
      if (response.body.status !== "SUBMITTED") {
        await this.checkReview(response.body, lease, revision);
      }
    } catch (error: unknown) {
      if (!this.isCurrent(revision, lease) || this.hideUnavailableDraft(error, lease)) return;
      this.write({
        ...this.state(),
        status: "reload-required",
        errorMessage: "This draft could not be loaded. Check your connection and try again.",
      }, lease);
    }
  }

  async replaceLines(lines: readonly PurchaseRequestDraftLineInput[]): Promise<boolean> {
    const draft = this.requireMutableDraft();
    if (!draft) return false;
    return this.mutate((lease) =>
      firstValueFrom(this.api.replaceDraftLines(draft.id, draft.version, lines)),
      leaseFor(this.sessions, this.snapshot().lease),
    );
  }

  async setDestination(addressId: string): Promise<void> {
    const draft = this.requireMutableDraft();
    if (!draft || !addressId.trim()) return;
    const lease = this.snapshot().lease;
    if (!lease) return;
    await this.mutate(
      () => firstValueFrom(this.api.setDraftDestination(draft.id, draft.version, addressId)),
      lease,
    );
  }

  async setPreferences(request: SetPurchaseRequestDraftPreferencesRequest): Promise<void> {
    if (!this.allowsDeliveryDate(request.requestedDeliveryDate)) return;
    const draft = this.requireMutableDraft();
    if (!draft) return;
    const lease = this.snapshot().lease;
    if (!lease) return;
    await this.mutate(
      () => firstValueFrom(this.api.setDraftPreferences(draft.id, draft.version, request)),
      lease,
    );
  }

  async previewRoute(): Promise<void> {
    const draft = this.requireMutableDraft();
    if (!draft) return;
    const lease = this.snapshot().lease;
    if (!lease) return;
    await this.mutate(
      () => firstValueFrom(this.api.previewDraftRoute(draft.id, draft.version)),
      lease,
    );
  }

  async refreshReview(): Promise<void> {
    const { draft, status } = this.state();
    const lease = this.snapshot().lease;
    if (!draft || !lease || this.busy() || status === "reload-required" || draft.status === "SUBMITTED") return;
    await this.checkReview(draft, lease, ++this.revision);
  }

  private async checkReview(draft: PurchaseRequestDraft, lease: PortalSessionLease, revision: number): Promise<void> {
    this.write({ ...this.state(), status: "loading", review: null, errorMessage: null }, lease);
    try {
      const review = await firstValueFrom(this.api.getDraftReview(draft.id));
      if (!this.isCurrent(revision, lease)) return;
      if (!sameDraft(draft, review.draft) || review.draft.version !== draft.version) {
        this.requireReload(lease);
        return;
      }
      this.write({ ...this.state(), status: "ready", review }, lease);
    } catch (error: unknown) {
      if (!this.isCurrent(revision, lease) || this.hideUnavailableDraft(error, lease)) return;
      this.write({
        ...this.state(), status: "error", review: null,
        errorMessage: "The latest submission checks could not be loaded. Refresh checks to continue.",
      }, lease);
    }
  }

  private hideUnavailableDraft(error: unknown, lease: PortalSessionLease): boolean {
    if (!(error instanceof NexaApiError)) return false;
    const invalidContext = error.problem?.code === "ACCESS_CONTEXT_INVALID";
    if (!invalidContext && !["unauthenticated", "forbidden", "not-found"].includes(error.kind)) return false;
    this.addressRevision++;
    this.write({
      ...EMPTY_STATE, status: "unavailable",
      errorMessage: "This request is no longer available in your current workspace.",
    }, lease);
    if (error.kind === "unauthenticated") this.sessions.expireSessionIfCurrent(lease);
    else if (invalidContext) this.sessions.invalidateContextIfCurrent(lease);
    return true;
  }

  private requireReload(lease: PortalSessionLease): void {
    this.write({
      ...this.state(), status: "reload-required", review: null,
      errorMessage: "Check the saved draft before continuing. Reloading replaces unsaved edits.",
    }, lease);
  }

  async submit(): Promise<void> {
    const current = this.state();
    if (this.busy() || current.status === "reload-required" || !current.review?.readyToSubmit) return;
    const draft = current.draft;
    const lease = this.snapshot().lease;
    if (
      !draft ||
      !lease ||
      !this.sessions.isSessionLeaseCurrent(lease) ||
      !this.allowsDeliveryDate(draft.requestedDeliveryDate)
    ) return;
    if (draft.status === "SUBMITTED") return;
    const revision = ++this.revision;
    let idempotencyKey: string;
    try {
      idempotencyKey = this.readOrCreateSubmitKey(draft, lease);
    } catch {
      this.write({ ...current, status: "error", errorMessage: "Could not prepare a safe request. Nothing was sent." }, lease);
      return;
    }
    this.write({ ...this.state(), status: "submitting", errorMessage: null }, lease);
    try {
      const response = await firstValueFrom(
        this.api.submitDraft(draft.id, draft.version, idempotencyKey),
      );
      if (!this.isCurrent(revision, lease)) return;
      if (!response.body) throw new Error("The API returned an empty submission response.");
      const submitted = response.body;
      if (!sameDraft(draft, submitted) || submitted.status !== "SUBMITTED" ||
          !Number.isSafeInteger(submitted.version) || submitted.version <= draft.version) {
        throw new Error("Unconfirmed draft submission.");
      }
      this.removeStoredSubmitKey(draft.id, lease);
      this.write({
        ...this.state(),
        status: "submitted",
        draft: submitted,
        review: null,
        submissionKeyPending: false,
        errorMessage: null,
      }, lease);
    } catch (error: unknown) {
      if (!this.isCurrent(revision, lease) || this.hideUnavailableDraft(error, lease)) return;
      if (error instanceof NexaApiError && ["precondition", "conflict", "validation"].includes(error.kind)) {
        if (!current.submissionKeyPending) this.removeStoredSubmitKey(draft.id, lease);
        this.requireReload(lease);
        return;
      }
      this.write({
        ...this.state(),
        status: "error",
        submissionKeyPending: true,
        errorMessage: "We couldn’t confirm the result. Retry without changing this request.",
      }, lease);
    }
  }

  clear(): void {
    this.revision++;
    this.policyRevision++;
    this.addressRevision++;
    this.snapshot.set({ state: EMPTY_STATE, lease: null });
    this.policySnapshot.set({ state: EMPTY_DELIVERY_LEAD_POLICY, lease: null });
  }

  allowsDeliveryDate(value: string): boolean {
    const state = this.deliveryLeadPolicy();
    const minimum = state.status === "ready" ? state.policy?.minimumAllowedDeliveryDate : null;
    return Boolean(minimum && isIsoCalendarDate(value) && value >= minimum);
  }

  private async mutate(
    action: (lease: PortalSessionLease) => Promise<{ readonly body: PurchaseRequestDraft | null }>,
    lease: PortalSessionLease,
  ): Promise<boolean> {
    const current = this.state();
    const draft = current.draft;
    if (!draft || !this.sessions.isSessionLeaseCurrent(lease)) return false;
    const revision = ++this.revision;
    this.write({ ...current, status: "saving", errorMessage: null }, lease);
    try {
      const response = await action(lease);
      if (!this.isCurrent(revision, lease)) return false;
      if (!response.body || !sameDraft(draft, response.body) ||
          !Number.isSafeInteger(response.body.version) || response.body.version <= draft.version) {
        throw new Error("Unconfirmed change.");
      }
      this.write({
        ...this.state(),
        status: "ready",
        draft: response.body,
        review: null,
        submissionKeyPending: this.pendingSubmission(response.body, lease),
        errorMessage: null,
      }, lease);
      await this.checkReview(response.body, lease, revision);
      return this.isCurrent(revision, lease);
    } catch (error: unknown) {
      if (!this.isCurrent(revision, lease) || this.hideUnavailableDraft(error, lease)) return false;
      if (error instanceof NexaApiError && error.kind === "validation") {
        this.write({
          ...this.state(), status: "error", review: null,
          errorMessage: "Your changes were not saved. Check the edited details and try again.",
        }, lease);
        return false;
      }
      this.requireReload(lease);
      return false;
    }
  }

  private requireMutableDraft(): PurchaseRequestDraft | null {
    const state = this.state();
    if (!state.draft || this.busy() || state.status === "reload-required") return null;
    if (state.draft.status === "SUBMITTED") return null;
    if (state.submissionKeyPending) {
      this.write({
        ...state,
        status: "error",
        errorMessage: "We couldn’t confirm the result. Retry submission without changing this request.",
      }, this.snapshot().lease);
      return null;
    }
    return state.draft;
  }

  private readOrCreateSubmitKey(draft: PurchaseRequestDraft, lease: PortalSessionLease): string {
    const storageKey = submitStorageKey(draft.id, lease);
    const existing = this.retryCommands.read(storageKey);
    if (existing) return existing;
    const key = createIdempotencyKey(draft.version);
    this.retryCommands.write(storageKey, key);
    return key;
  }

  private pendingSubmission(draft: PurchaseRequestDraft, lease: PortalSessionLease): boolean {
    const key = this.retryCommands.read(submitStorageKey(draft.id, lease));
    if (!key) return false;
    // A retry belongs to one draft version. Preserve older unversioned keys for replay.
    const version = /^buyer-pr-submit-v([0-9]+)-/.exec(key)?.[1];
    if (draft.status !== "SUBMITTED" && (!version || Number(version) === draft.version)) {
      // Only a fresh server read can reopen an expired, still-unsubmitted draft.
      // Keep its key until the server confirms a new version.
      return this.deliveryLeadPolicy().status !== "ready" || this.allowsDeliveryDate(draft.requestedDeliveryDate);
    }
    this.removeStoredSubmitKey(draft.id, lease);
    return false;
  }

  private removeStoredSubmitKey(draftId: string, lease: PortalSessionLease): void {
    const storageKey = submitStorageKey(draftId, lease);
    this.retryCommands.remove(storageKey);
  }

  private isCurrent(revision: number, lease: PortalSessionLease): boolean {
    return revision === this.revision && this.sessions.isSessionLeaseCurrent(lease);
  }

  private isCurrentPolicy(revision: number, lease: PortalSessionLease): boolean {
    return revision === this.policyRevision && this.sessions.isSessionLeaseCurrent(lease);
  }

  private write(state: BuyerDraftWorkflowState, lease: PortalSessionLease | null): void {
    this.snapshot.set({ state, lease });
  }

  private writePolicy(state: BuyerDeliveryLeadPolicyState, lease: PortalSessionLease | null): void {
    this.policySnapshot.set({ state, lease });
  }
}

function leaseFor(
  sessions: PortalSessionStore,
  lease: PortalSessionLease | null,
): PortalSessionLease {
  if (!lease || !sessions.isSessionLeaseCurrent(lease)) {
    throw new Error("A current Buyer session is required to edit this draft.");
  }
  return lease;
}

function submitStorageKey(draftId: string, lease: PortalSessionLease): string {
  const { tenantId, workspaceId, membershipId } = lease.scope;
  return [
    "nexa",
    "buyer",
    "purchase-request-submit",
    tenantId,
    workspaceId,
    membershipId,
    draftId,
  ].map((part) => encodeURIComponent(part)).join(":");
}

function sameDraft(previous: PurchaseRequestDraft, next: PurchaseRequestDraft): boolean {
  return previous.id === next.id && previous.clientAccountId === next.clientAccountId &&
    previous.buyerMembershipId === next.buyerMembershipId;
}

function createIdempotencyKey(version: number): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `buyer-pr-submit-v${version}-${uuid}`;
  return `buyer-pr-submit-v${version}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function parseBuyerDeliveryLeadPolicy(value: unknown): BuyerDeliveryLeadPolicy | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const policy = value as Partial<BuyerDeliveryLeadPolicy>;
  if (
    !Number.isSafeInteger(policy.minimumDeliveryLeadBusinessDays) ||
    (policy.minimumDeliveryLeadBusinessDays ?? 0) < 1 ||
    typeof policy.minimumAllowedDeliveryDate !== "string" ||
    !isIsoCalendarDate(policy.minimumAllowedDeliveryDate) ||
    typeof policy.timezone !== "string" ||
    !policy.timezone.trim()
  ) return null;
  return {
    minimumDeliveryLeadBusinessDays: policy.minimumDeliveryLeadBusinessDays as number,
    minimumAllowedDeliveryDate: policy.minimumAllowedDeliveryDate,
    timezone: policy.timezone,
  };
}

function isIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
