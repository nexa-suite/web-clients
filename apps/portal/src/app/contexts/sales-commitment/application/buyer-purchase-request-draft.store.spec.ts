import { TestBed } from "@angular/core/testing";
import { of, Subject, throwError } from "rxjs";
import { NexaApiError, NexaBuyerRelationshipsApi, NexaCommandRetryStore, NexaSalesCommitmentApi } from "@nexa/api";
import type { PurchaseRequestDraft, PurchaseRequestDraftReview } from "@nexa/api";
import type { PortalSessionLease } from "../../tenant-access-governance/application/public-api";
import { PortalSessionStore } from "../../tenant-access-governance/application/public-api";
import { BuyerPurchaseRequestDraftStore } from "./buyer-purchase-request-draft.store";

describe("BuyerPurchaseRequestDraftStore", () => {
  const lease: PortalSessionLease = {
    epoch: 1,
    scope: {
      userId: "user-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      membershipId: "buyer-membership-1",
      surface: "PORTAL",
    },
  };

  const draft: PurchaseRequestDraft = {
    id: "draft-1",
    clientAccountId: "buyer-account-1",
    buyerMembershipId: "buyer-membership-1",
    status: "READY_TO_SUBMIT",
    version: 4,
    requestedDeliveryDate: "2026-10-20",
    paymentPreference: "BANK_TRANSFER",
    creditResult: null,
    routeProvider: "NEXA",
    lines: [],
    destination: { addressId: "address-1", snapshot: "{}", schemaVersion: "1" },
    route: { provider: "NEXA", estimated: true, snapshot: "{}", schemaVersion: "1", calculatedAt: "2026-10-09T00:00:00Z" },
    warehouseSelection: null,
    createdAt: "2026-10-09T00:00:00Z",
    updatedAt: "2026-10-09T00:00:00Z",
    submittedAt: null,
  };

  const submittedDraft: PurchaseRequestDraft = {
    ...draft,
    status: "SUBMITTED",
    version: 5,
    submittedAt: "2026-10-09T00:01:00Z",
  };

  const review: PurchaseRequestDraftReview = {
    draft,
    productsComplete: true,
    destinationComplete: true,
    routeValidated: true,
    commercialReviewComplete: true,
    readyToSubmit: true,
    missing: [],
  };

  let api: {
    getBuyerDeliveryLeadPolicy: ReturnType<typeof vi.fn>;
    createDraft: ReturnType<typeof vi.fn>;
    getDraft: ReturnType<typeof vi.fn>;
    getDraftReview: ReturnType<typeof vi.fn>;
    replaceDraftLines: ReturnType<typeof vi.fn>;
    setDraftPreferences: ReturnType<typeof vi.fn>;
    submitDraft: ReturnType<typeof vi.fn>;
  };
  let sessions: {
    captureSessionLease: ReturnType<typeof vi.fn>;
    isSessionLeaseCurrent: ReturnType<typeof vi.fn>;
  };
  let retryValues: Map<string, string>;
  let retryCommands: { read: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };
  let store: BuyerPurchaseRequestDraftStore;

  beforeEach(() => {
    retryValues = new Map();
    retryCommands = {
      read: vi.fn((key: string) => retryValues.get(key) ?? null),
      write: vi.fn((key: string, value: string) => retryValues.set(key, value)),
      remove: vi.fn((key: string) => { retryValues.delete(key); }),
    };
    api = {
      getBuyerDeliveryLeadPolicy: vi.fn().mockReturnValue(of({
        minimumDeliveryLeadBusinessDays: 5,
        minimumAllowedDeliveryDate: "2026-10-20",
        timezone: "America/Lima",
      })),
      createDraft: vi.fn(),
      getDraft: vi.fn().mockReturnValue(of(apiResponse(draft, '"4"'))),
      getDraftReview: vi.fn().mockReturnValue(of(review)),
      replaceDraftLines: vi.fn(),
      setDraftPreferences: vi.fn(),
      submitDraft: vi.fn()
        .mockReturnValueOnce(throwError(() => new Error("response timed out")))
        .mockReturnValueOnce(of(apiResponse(submittedDraft, '"5"'))),
    };
    sessions = {
      captureSessionLease: vi.fn(() => lease),
      isSessionLeaseCurrent: vi.fn(() => true),
    };
    TestBed.configureTestingModule({
      providers: [
        BuyerPurchaseRequestDraftStore,
        { provide: NexaSalesCommitmentApi, useValue: api },
        { provide: NexaCommandRetryStore, useValue: retryCommands },
        { provide: NexaBuyerRelationshipsApi, useValue: { listAccountAddresses: vi.fn() } },
        { provide: PortalSessionStore, useValue: sessions },
      ],
    });
    store = TestBed.inject(BuyerPurchaseRequestDraftStore);
  });

  it("loads API-owned policy and allows only dates at or after its returned minimum", async () => {
    api.getBuyerDeliveryLeadPolicy.mockReturnValue(of({
      minimumDeliveryLeadBusinessDays: 4,
      minimumAllowedDeliveryDate: "2026-10-25",
      timezone: "America/Lima",
    }));

    await store.loadDeliveryLeadPolicy();

    expect(api.getBuyerDeliveryLeadPolicy).toHaveBeenCalledOnce();
    expect(store.deliveryLeadPolicy()).toEqual({
      status: "ready",
      policy: {
        minimumDeliveryLeadBusinessDays: 4,
        minimumAllowedDeliveryDate: "2026-10-25",
        timezone: "America/Lima",
      },
      errorMessage: null,
    });
    expect(store.allowsDeliveryDate("2026-10-25")).toBe(true);
    expect(store.allowsDeliveryDate("2026-10-24")).toBe(false);
    expect(store.allowsDeliveryDate("2026-02-30")).toBe(false);
  });

  it("fails closed on malformed policy and blocks draft creation, preference updates, and submission", async () => {
    api.getBuyerDeliveryLeadPolicy.mockReturnValue(of({
      minimumDeliveryLeadBusinessDays: 5,
      minimumAllowedDeliveryDate: "not-a-date",
      timezone: "America/Lima",
    }));

    await store.loadDeliveryLeadPolicy();
    expect(store.deliveryLeadPolicy().status).toBe("error");
    expect(store.allowsDeliveryDate("2026-10-20")).toBe(false);
    expect(await store.createDraft("buyer-account-1", "2026-10-20")).toBeNull();
    await store.loadDraft(draft.id);
    await store.setPreferences({
      paymentPreference: "BANK_TRANSFER",
      requestedDeliveryDate: "2026-10-20",
    });
    await store.submit();

    expect(api.createDraft).not.toHaveBeenCalled();
    expect(api.setDraftPreferences).not.toHaveBeenCalled();
    expect(api.submitDraft).not.toHaveBeenCalled();
  });

  it("preserves the draft and reuses the same idempotency key after an uncertain submit response", async () => {
    await store.loadDeliveryLeadPolicy();
    await store.loadDraft(draft.id);
    expect(store.state().draft).toEqual(draft);
    expect(store.state().review?.readyToSubmit).toBe(true);

    await store.submit();
    const firstKey = api.submitDraft.mock.calls[0]?.[2] as string;
    expect(firstKey).toBeTruthy();
    expect(store.state().status).toBe("error");
    expect(store.state().submissionKeyPending).toBe(true);
    expect(store.state().draft).toEqual(draft);
    expect(retryValues.size).toBe(1);

    await store.submit();
    expect(api.submitDraft).toHaveBeenNthCalledWith(1, draft.id, draft.version, firstKey);
    expect(api.submitDraft).toHaveBeenNthCalledWith(2, draft.id, draft.version, firstKey);
    expect(store.state().status).toBe("submitted");
    expect(store.state().draft).toEqual(submittedDraft);
    expect(store.state().submissionKeyPending).toBe(false);
    expect(retryValues.size).toBe(0);
  });

  it("does not allow review refresh or another submission to supersede an in-flight submit", async () => {
    const response = new Subject<ReturnType<typeof apiResponse<PurchaseRequestDraft>>>();
    api.submitDraft.mockReset().mockReturnValue(response);
    await store.loadDeliveryLeadPolicy();
    await store.loadDraft(draft.id);
    const sending = store.submit();
    await store.refreshReview();
    const duplicate = store.submit();
    response.next(apiResponse(submittedDraft, '"5"'));
    await Promise.all([sending, duplicate]);
    expect(api.getDraftReview).toHaveBeenCalledOnce();
    expect(api.submitDraft).toHaveBeenCalledOnce();
    expect(store.state().status).toBe("submitted");
  });

  it("requires new checks after a failed refresh, even if the previous review was ready", async () => {
    await store.loadDeliveryLeadPolicy();
    await store.loadDraft(draft.id);
    api.getDraftReview.mockReturnValueOnce(throwError(() => new Error("offline")));
    await store.refreshReview();
    expect(store.state().review).toBeNull();
    await store.submit();
    expect(api.submitDraft).not.toHaveBeenCalled();
  });

  it("rejects a ready review for a different draft revision", async () => {
    api.getDraftReview.mockReturnValue(of({ ...review, draft: { ...draft, version: 5 } }));
    await store.loadDeliveryLeadPolicy();
    await store.loadDraft(draft.id);
    await store.submit();
    expect(api.submitDraft).not.toHaveBeenCalled();
    expect(store.state().review).toBeNull();
  });

  it.each([draft, { ...submittedDraft, id: "other" }, { ...submittedDraft, version: 4 }])(
    "keeps the original intent when the response cannot confirm this submission %#", async (unexpected) => {
      api.submitDraft.mockReset().mockReturnValue(of(apiResponse(unexpected, '"5"')));
      await store.loadDeliveryLeadPolicy();
      await store.loadDraft(draft.id);
      await store.submit();
      expect(store.state().draft).toEqual(draft);
      expect(store.state().submissionKeyPending).toBe(true);
      expect(retryValues.size).toBe(1);
    });

  it("unlocks the newer saved draft after a stale version without an automatic resubmit", async () => {
    api.submitDraft.mockReset().mockReturnValueOnce(throwError(() => new NexaApiError("precondition", 412, null)));
    await store.loadDeliveryLeadPolicy();
    await store.loadDraft(draft.id);
    await store.submit();
    expect(store.state().review).toBeNull();
    await store.submit();
    expect(api.submitDraft).toHaveBeenCalledOnce();
    const newer = { ...draft, version: 5 };
    api.getDraft.mockReturnValue(of(apiResponse(newer, '"5"')));
    api.getDraftReview.mockReturnValue(of({ ...review, draft: newer }));
    await store.loadDraft(draft.id);
    expect(store.state().submissionKeyPending).toBe(false);
    expect(store.state().draft).toEqual(newer);
    expect(retryValues.size).toBe(0);
  });

  it("never reapplies a previous version's unknown submission to newer edits", async () => {
    await store.loadDeliveryLeadPolicy();
    await store.loadDraft(draft.id);
    await store.submit();
    const newer = { ...draft, version: 6 };
    api.getDraft.mockReturnValue(of(apiResponse(newer, '"6"')));
    api.getDraftReview.mockReturnValue(of({ ...review, draft: newer }));
    await store.loadDraft(draft.id);
    expect(store.state().submissionKeyPending).toBe(false);
    expect(retryValues.size).toBe(0);
    expect(api.submitDraft).toHaveBeenCalledOnce();
  });

  it("keeps correctable edits available but discards stale checks after validation fails", async () => {
    await store.loadDraft(draft.id);
    api.replaceDraftLines.mockReturnValueOnce(throwError(() => new NexaApiError("validation", 422, null)));
    expect(await store.replaceLines([])).toBe(false);
    expect(store.state()).toMatchObject({ status: "error", draft, review: null });
    await store.replaceLines([]);
    expect(api.replaceDraftLines).toHaveBeenCalledTimes(2);
  });

  it("clears a draft when access is withdrawn and ignores late addresses", async () => {
    const addresses = new Subject<unknown[]>();
    vi.mocked(TestBed.inject(NexaBuyerRelationshipsApi).listAccountAddresses)
      .mockReturnValueOnce(addresses.asObservable() as ReturnType<NexaBuyerRelationshipsApi["listAccountAddresses"]>);
    await store.loadDraft(draft.id);
    const loading = store.loadAddresses(draft.clientAccountId);
    api.getDraftReview.mockReturnValueOnce(throwError(() => new NexaApiError("forbidden", 403, null)));
    await store.refreshReview();
    addresses.next([{ id: "old", active: true }]);
    await loading;
    expect(store.state()).toMatchObject({ status: "unavailable", draft: null, review: null, addresses: [] });
    await store.replaceLines([]);
    expect(api.replaceDraftLines).not.toHaveBeenCalled();
  });

  it("does not retain a deleted draft on an unsuccessful submission", async () => {
    await store.loadDeliveryLeadPolicy();
    await store.loadDraft(draft.id);
    api.submitDraft.mockReset().mockReturnValue(throwError(() => new NexaApiError("not-found", 404, null)));
    await store.submit();
    expect(store.state()).toMatchObject({ status: "unavailable", draft: null, review: null });
  });

  it("lets a Buyer correct a date that expired while the submission was uncertain only after a server reload", async () => {
    await store.loadDeliveryLeadPolicy();
    await store.loadDraft(draft.id);
    await store.submit();
    const originalKey = api.submitDraft.mock.calls[0]?.[2];
    const preferences = { requestedDeliveryDate: "2026-10-21", paymentPreference: "BANK_TRANSFER" } as const;
    api.getBuyerDeliveryLeadPolicy.mockReturnValue(of({
      minimumDeliveryLeadBusinessDays: 1,
      minimumAllowedDeliveryDate: preferences.requestedDeliveryDate,
      timezone: "America/Lima",
    }));
    await store.loadDeliveryLeadPolicy();
    await store.setPreferences(preferences);
    expect(api.setDraftPreferences).not.toHaveBeenCalled();
    await store.loadDraft(draft.id);
    expect(store.state().submissionKeyPending).toBe(false);
    await store.submit();
    expect(api.submitDraft).toHaveBeenCalledOnce();
    const updated = { ...draft, ...preferences, version: draft.version + 1 };
    api.setDraftPreferences.mockReturnValue(of(apiResponse(updated, '"5"')));
    api.getDraftReview.mockReturnValue(of({ ...review, draft: updated }));
    await store.setPreferences(preferences);
    expect(store.state().draft).toEqual(updated);
    api.submitDraft.mockReset().mockReturnValue(of(apiResponse({ ...updated, status: "SUBMITTED", version: 6 }, '"6"')));
    await store.submit();
    expect(store.state().status).toBe("submitted");
    expect(api.submitDraft.mock.calls[0]?.[2]).not.toBe(originalKey);
  });

  it("recovers the submitted request on reload after losing its acknowledgement", async () => {
    await store.loadDeliveryLeadPolicy();
    await store.loadDraft(draft.id);
    await store.submit();
    api.getDraft.mockReturnValue(of(apiResponse(submittedDraft, '"5"')));
    await store.loadDraft(draft.id);
    expect(store.state()).toMatchObject({ status: "submitted", draft: submittedDraft, submissionKeyPending: false });
    expect(retryValues.size).toBe(0);
    await store.submit();
    expect(api.submitDraft).toHaveBeenCalledOnce();
  });

  it("blocks editing while the submission result is uncertain", async () => {
    await store.loadDeliveryLeadPolicy();
    await store.loadDraft(draft.id);
    await store.submit();
    await store.replaceLines([{ skuId: "sku-1", quantity: 2 }]);

    expect(api.submitDraft).toHaveBeenCalledTimes(1);
    expect(api.replaceDraftLines).not.toHaveBeenCalled();
    expect(store.state().draft).toEqual(draft);
    expect(store.state().submissionKeyPending).toBe(true);
  });
});

function apiResponse<T>(body: T, etag: string) {
  return { body, headers: { get: (name: string) => name.toLowerCase() === "etag" ? etag : null } };
}
