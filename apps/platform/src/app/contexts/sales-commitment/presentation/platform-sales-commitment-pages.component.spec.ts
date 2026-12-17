import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { signal } from "@angular/core";
import { NexaSalesCommitmentApi } from "@nexa/api";
import type { PurchaseRequestDetail, PurchaseRequestPage, SessionResponse } from "@nexa/api";
import { of, Subject } from "rxjs";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
  type PlatformSessionState,
} from "../../tenant-access-governance/application/public-api";
import { PlatformPurchaseRequestReviewStore, type PlatformPurchaseRequestReviewState } from "../application/platform-purchase-request-review.store";
import { PlatformPurchaseRequestInboxPageComponent } from "./platform-purchase-request-inbox-page.component";
import { PlatformPurchaseRequestReviewPageComponent } from "./platform-purchase-request-review-page.component";

describe("Platform Sales commitment pages", () => {
  const request: PurchaseRequestDetail = {
    id: "pr-1",
    code: "PR-0001",
    clientAccountId: "buyer-account-1",
    buyerMembershipId: "buyer-membership-1",
    status: "SUBMITTED",
    priority: "NORMAL",
    requestedDeliveryDate: "2026-10-20",
    deliveryProfileSnapshot: null,
    paymentOption: "BANK_TRANSFER",
    comment: null,
    reviewNote: null,
    lines: [],
    version: 9,
    expiresAt: null,
  };
  const requestPage: PurchaseRequestPage = {
    items: [{
      id: "pr-private-id",
      code: "PR-PRIVATE",
      clientAccountId: "buyer-account-private",
      status: "SUBMITTED",
      priority: "NORMAL",
      requestedDeliveryDate: "2026-10-20",
      lineCount: 1,
      version: 9,
    }],
    page: 0,
    size: 1,
    total: 2,
  };

  const lease: PlatformSessionLease = {
    epoch: 1,
    scope: { userId: "user-1", tenantId: "tenant-1", workspaceId: "workspace-1", membershipId: "membership-1", surface: "PLATFORM" },
  };
  const supervisedMembership: SessionResponse["membership"] = {
    membershipId: "membership-1",
    roles: ["BUSINESS_OPERATIONS_MANAGER"],
    permissions: ["sales.purchase_request.supervised.read"],
  };

  function sessionStore(
    lease: PlatformSessionLease | null,
    isSessionLeaseCurrent: () => boolean,
    membership: SessionResponse["membership"] = {
      membershipId: "membership-1",
      roles: ["SALES"],
      permissions: ["sales.purchase_request.read", "sales.order.read", "client.read"],
    },
  ) {
    const session: SessionResponse = {
      surface: "PLATFORM",
      user: { userId: "user-1" },
      tenant: { tenantId: "tenant-1" },
      workspace: { workspaceId: "workspace-1" },
      membership,
    };
    const state = signal<PlatformSessionState>({
      status: "authenticated",
      session,
    });
    return {
      state,
      captureSessionLease: vi.fn(() => lease),
      isSessionLeaseCurrent: vi.fn(isSessionLeaseCurrent),
    };
  }

  function inboxSetup(
    responses: readonly (PurchaseRequestPage | Subject<PurchaseRequestPage>)[],
    membership?: SessionResponse["membership"],
  ) {
    const leaseCurrent = signal(true);
    let call = 0;
    const api = {
      listPurchaseRequests: vi.fn(() => {
        const response = responses[call++] ?? responses.at(-1)!;
        return response instanceof Subject ? response.asObservable() : of(response);
      }),
    };
    const sessions = sessionStore(lease, leaseCurrent, membership);
    TestBed.configureTestingModule({
      imports: [PlatformPurchaseRequestInboxPageComponent],
      providers: [
        provideRouter([]),
        { provide: NexaSalesCommitmentApi, useValue: api },
        { provide: PlatformSessionStore, useValue: sessions },
      ],
    });
    const fixture = TestBed.createComponent(PlatformPurchaseRequestInboxPageComponent);
    fixture.detectChanges();
    return { fixture, api, leaseCurrent };
  }

  it("loads an inbox from canonical submitted and changed request lists", async () => {
    const emptyPage: PurchaseRequestPage = { items: [], page: 0, size: 50, total: 0 };
    const { fixture, api } = inboxSetup([emptyPage, emptyPage]);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("No requests awaiting review");
    });

    expect(api.listPurchaseRequests).toHaveBeenCalledTimes(2);
    expect(api.listPurchaseRequests).toHaveBeenCalledWith(expect.objectContaining({ status: "SUBMITTED" }));
    expect(api.listPurchaseRequests).toHaveBeenCalledWith(expect.objectContaining({ status: "CHANGES_PROPOSED" }));
  });

  it("shows the assigned request inbox to a Business Operations Manager", async () => {
    const { fixture, api } = inboxSetup([requestPage], supervisedMembership);
    await fixture.whenStable();

    const page: HTMLElement = fixture.nativeElement;
    expect(api.listPurchaseRequests).toHaveBeenCalledExactlyOnceWith({ page: 0, size: 50, sort: "createdAt,desc" });
    expect(page.textContent).toContain("Requests from clients assigned to your Sales team.");
    await vi.waitFor(async () => {
      await fixture.whenStable();
      expect(page.querySelector('a[href="/sales/purchase-requests/pr-private-id"]')?.textContent?.trim()).toBe("View request");
    });
  });

  it("keeps technical account IDs out of the inbox and clears requests when the lease expires", async () => {
    const { fixture, leaseCurrent } = inboxSetup([requestPage]);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("PR-PRIVATE");
      expect(fixture.nativeElement.textContent).not.toContain("buyer-account-private");
    });

    leaseCurrent.set(false);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain("PR-PRIVATE");
    expect(fixture.nativeElement.textContent).not.toContain("buyer-account-private");
    expect(fixture.nativeElement.textContent).toContain("Your Platform context changed");
  });

  it("ignores inbox responses that arrive after the Platform lease expires", async () => {
    const pending = new Subject<PurchaseRequestPage>();
    const { fixture, leaseCurrent } = inboxSetup([pending, pending]);
    await Promise.resolve();
    leaseCurrent.set(false);
    pending.next(requestPage);
    pending.complete();
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain("PR-PRIVATE");
    expect(fixture.nativeElement.textContent).not.toContain("buyer-account-private");
    expect(fixture.nativeElement.textContent).toContain("Your Platform context changed");
  });

  it("refreshes the newest requests from a later inbox page and retries a failed refresh", async () => {
    const secondPage: PurchaseRequestPage = {
      ...requestPage,
      items: [{ ...requestPage.items[0], id: "pr-page-two", code: "PR-PAGE-TWO" }],
      page: 1,
    };
    const emptyPage = { ...requestPage, items: [], total: 0 };
    const failedRefresh = new Subject<PurchaseRequestPage>();
    const refreshedPage: PurchaseRequestPage = {
      ...requestPage,
      items: [{ ...requestPage.items[0], id: "pr-latest", code: "PR-LATEST" }],
    };
    const { fixture, api } = inboxSetup([
      requestPage,
      emptyPage,
      secondPage,
      emptyPage,
      failedRefresh,
      emptyPage,
      refreshedPage,
      emptyPage,
    ]);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("PR-PRIVATE");
    });

    const page: HTMLElement = fixture.nativeElement;
    const buttonNamed = (name: string) => Array.from(page.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === name);
    buttonNamed("Next requests")!.click();
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("PR-PAGE-TWO");
    });

    expect(api.listPurchaseRequests).toHaveBeenNthCalledWith(3, expect.objectContaining({ status: "SUBMITTED", page: 1, size: 50 }));
    expect(api.listPurchaseRequests).toHaveBeenNthCalledWith(4, expect.objectContaining({ status: "CHANGES_PROPOSED", page: 1, size: 50 }));

    buttonNamed("Refresh")!.click();
    fixture.detectChanges();
    expect(buttonNamed("Refresh")?.disabled).toBe(true);
    expect(page.querySelector('[role="status"]')?.textContent).toContain("Loading purchase requests");
    expect(page.textContent).not.toContain("PR-PAGE-TWO");
    expect(api.listPurchaseRequests).toHaveBeenNthCalledWith(5, { status: "SUBMITTED", page: 0, size: 50, sort: "createdAt,desc" });
    expect(api.listPurchaseRequests).toHaveBeenNthCalledWith(6, { status: "CHANGES_PROPOSED", page: 0, size: 50, sort: "createdAt,desc" });

    failedRefresh.error(new Error("Temporary inbox failure"));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page.querySelector('[role="alert"]')?.textContent).toContain("Purchase requests could not be loaded");
    });
    buttonNamed("Try again")!.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(page.textContent).toContain("PR-LATEST");
      expect(page.querySelector('a[href="/sales/purchase-requests/pr-latest"]')?.textContent).toBe("Review request");
    });
    expect(api.listPurchaseRequests).toHaveBeenNthCalledWith(7, expect.objectContaining({ status: "SUBMITTED", page: 0 }));
  });

  it.each(["convert", "reject"] as const)("keeps the saved %s decision reachable after an uncertain response", async (action) => {
    const state = signal<PlatformPurchaseRequestReviewState>({
      status: "saving",
      request,
      order: null,
      pendingAction: action,
      pendingNote: action === "reject" ? "Delivery unavailable" : "",
      message: null,
    });
    const store = {
      state,
      canDecidePurchaseRequest: () => true,
      load: vi.fn().mockResolvedValue(undefined),
      convert: vi.fn().mockResolvedValue(undefined),
      reject: vi.fn().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      imports: [PlatformPurchaseRequestReviewPageComponent],
      providers: [
        provideRouter([]),
        { provide: PlatformPurchaseRequestReviewStore, useValue: store },
        { provide: PlatformSessionStore, useValue: sessionStore(lease, () => true) },
      ],
    });
    const fixture = TestBed.createComponent(PlatformPurchaseRequestReviewPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    const page: HTMLElement = fixture.nativeElement;
    expect(page.textContent).not.toContain("Retry");
    expect(page.textContent).not.toContain("Propose material changes");
    expect(page.querySelector("button[disabled]")).not.toBeNull();

    state.update((current) => ({ ...current, status: "error", message: "Unable to confirm." }));
    fixture.detectChanges();
    expect(page.textContent).toContain("PR-0001");
    expect(page.textContent).not.toContain("Propose material changes");
    expect(page.querySelectorAll('[role="alert"]')).toHaveLength(1);
    const retry = Array.from(page.querySelectorAll("button")).find((button) =>
      button.textContent?.includes(action === "convert" ? "Retry conversion" : "Retry rejection"),
    );
    expect(retry).toBeDefined();
    if (action === "reject") {
      expect(page.querySelector("textarea")?.value).toBe("Delivery unavailable");
      expect(page.querySelector("textarea")?.disabled).toBe(true);
    }
    retry!.click();
    expect(store[action]).toHaveBeenCalledOnce();
    expect(store[action === "convert" ? "reject" : "convert"]).not.toHaveBeenCalled();
  });

  it("renders the API-owned request state and review decision actions", async () => {
    const leaseCurrent = signal(true);
    const state = signal({
      status: "ready" as const,
      request,
      order: null,
      pendingAction: null,
      pendingNote: "",
      message: null,
    });
    const store = {
      state,
      canDecidePurchaseRequest: vi.fn(() => true),
      load: vi.fn().mockResolvedValue(undefined),
      convert: vi.fn().mockResolvedValue(undefined),
      reject: vi.fn().mockResolvedValue(undefined),
    };
    const sessions = sessionStore(lease, () => leaseCurrent());
    TestBed.configureTestingModule({
      imports: [PlatformPurchaseRequestReviewPageComponent],
      providers: [
        provideRouter([]),
        { provide: PlatformPurchaseRequestReviewStore, useValue: store },
        { provide: PlatformSessionStore, useValue: sessions },
      ],
    });
    const fixture = TestBed.createComponent(PlatformPurchaseRequestReviewPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.load).toHaveBeenCalledWith("");
    expect(fixture.nativeElement.textContent).toContain("PR-0001");
    expect(fixture.nativeElement.textContent).toContain("Convert to order");
    expect(fixture.nativeElement.textContent).toContain("Reject request");
    expect(fixture.nativeElement.textContent).not.toContain("Approve request");

    const noteInput = fixture.nativeElement.querySelector("textarea") as HTMLTextAreaElement;
    noteInput.value = "private Sales review note";
    noteInput.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    expect(noteInput.value).toBe("private Sales review note");

    leaseCurrent.set(false);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(noteInput.value).toBe("");
    expect((fixture.componentInstance as unknown as { reviewNote: () => string }).reviewNote()).toBe("");
  });

  it("waits for Buyer acceptance before showing Sales conversion for proposed changes", async () => {
    const proposedRequest = { ...request, status: "CHANGES_PROPOSED" };
    const store = {
      state: signal({
        status: "ready" as const,
        request: proposedRequest,
        order: null,
        pendingAction: null,
        pendingNote: "",
        message: null,
      }),
      canDecidePurchaseRequest: vi.fn(() => true),
      load: vi.fn().mockResolvedValue(undefined),
      convert: vi.fn().mockResolvedValue(undefined),
      reject: vi.fn().mockResolvedValue(undefined),
    };
    const sessions = sessionStore(null, () => false);
    TestBed.configureTestingModule({
      imports: [PlatformPurchaseRequestReviewPageComponent],
      providers: [
        provideRouter([]),
        { provide: PlatformPurchaseRequestReviewStore, useValue: store },
        { provide: PlatformSessionStore, useValue: sessions },
      ],
    });
    const fixture = TestBed.createComponent(PlatformPurchaseRequestReviewPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("A Buyer must accept proposed changes before Sales can convert this request.");
    expect(fixture.nativeElement.textContent).not.toContain("Convert to order");
    expect(fixture.nativeElement.textContent).toContain("Reject request");
  });

  it("gives a Business Operations Manager history access without Sales decision actions", async () => {
    const store = {
      state: signal({
        status: "ready" as const,
        request,
        order: null,
        pendingAction: null,
        pendingNote: "",
        message: null,
      }),
      canDecidePurchaseRequest: vi.fn(() => false),
      load: vi.fn().mockResolvedValue(undefined),
      convert: vi.fn().mockResolvedValue(undefined),
      reject: vi.fn().mockResolvedValue(undefined),
    };
    const sessions = sessionStore(lease, () => true, supervisedMembership);
    TestBed.configureTestingModule({
      imports: [PlatformPurchaseRequestReviewPageComponent],
      providers: [
        provideRouter([]),
        { provide: PlatformPurchaseRequestReviewStore, useValue: store },
        { provide: PlatformSessionStore, useValue: sessions },
      ],
    });
    const fixture = TestBed.createComponent(PlatformPurchaseRequestReviewPageComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page: HTMLElement = fixture.nativeElement;
    expect(page.textContent).toContain("available for reading");
    expect(page.querySelector('a[href="/sales/purchase-requests/pr-1/changes"]')?.textContent?.trim()).toBe("View proposal history");
    expect(page.textContent).not.toContain("Propose material changes");
    expect(fixture.nativeElement.textContent).not.toContain("Convert to order");
    expect(fixture.nativeElement.textContent).not.toContain("Reject request");
    expect(store.convert).not.toHaveBeenCalled();
    expect(store.reject).not.toHaveBeenCalled();
  });
});
