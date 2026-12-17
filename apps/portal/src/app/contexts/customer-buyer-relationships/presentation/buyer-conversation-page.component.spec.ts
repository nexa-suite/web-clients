import { DOCUMENT } from "@angular/common";
import { Injector, runInInjectionContext, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import {
  NexaApiError,
  NexaBuyerSalesMessagesApi,
  NexaCommandRetryStore,
  type BuyerSalesMessage,
  type BuyerSalesMessagePage,
} from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import { PortalSessionStore, type PortalSessionLease, type PortalSessionState } from "../../tenant-access-governance/application/public-api";
import { BuyerConversationPageComponent } from "./buyer-conversation-page.component";

function lease(epoch: number, overrides?: Partial<PortalSessionLease["scope"]>): PortalSessionLease {
  return {
    epoch,
    scope: {
      userId: "user",
      tenantId: "tenant",
      workspaceId: `space-${epoch}`,
      membershipId: `member-${epoch}`,
      surface: "PORTAL",
      ...overrides,
    },
  };
}

function session(access: PortalSessionLease, write: boolean): PortalSessionState {
  return {
    status: "authenticated",
    session: {
      surface: "PORTAL",
      user: { userId: access.scope.userId },
      tenant: { tenantId: access.scope.tenantId },
      workspace: { workspaceId: access.scope.workspaceId },
      membership: {
        membershipId: access.scope.membershipId,
        roles: ["BUYER"],
        permissions: write ? ["buyer.sales.read", "buyer.sales.write"] : ["buyer.sales.read"],
      },
    },
  };
}

const reply: BuyerSalesMessage = {
  id: "reply-1",
  clientAccountId: "account",
  buyerMembershipId: "member-1",
  senderMembershipId: "sales-1",
  senderKind: "SALES",
  body: "Reply from Sales",
  createdAt: "2026-11-28T10:00:00Z",
};

interface SetupOptions {
  write?: boolean;
  retryValues?: Map<string, string>;
  initialLease?: PortalSessionLease;
}

function setup(options: SetupOptions | boolean = true) {
  const normalized: SetupOptions = typeof options === "boolean" ? { write: options } : options;
  const write = normalized.write ?? true;
  const retryValues = normalized.retryValues ?? new Map<string, string>();
  const retryStore = {
    read: vi.fn((key: string) => retryValues.get(key) ?? null),
    write: vi.fn((key: string, value: string) => {
      retryValues.set(key, value);
    }),
    remove: vi.fn((key: string) => {
      retryValues.delete(key);
    }),
  };

  const current = signal(normalized.initialLease ?? lease(1));
  const state = signal(session(current(), write));
  const api = { listBuyer: vi.fn(), sendBuyer: vi.fn() };
  api.listBuyer.mockReturnValue(of({ items: [], nextAfterMessageId: null, hasMore: false }));

  TestBed.configureTestingModule({
    imports: [BuyerConversationPageComponent],
    providers: [
      { provide: NexaBuyerSalesMessagesApi, useValue: api },
      { provide: NexaCommandRetryStore, useValue: retryStore },
      { provide: PortalSessionStore, useValue: {
        state,
        captureSessionLease: current,
        isSessionLeaseCurrent: (candidate: PortalSessionLease) => candidate === current(),
      } },
    ],
  });
  const fixture = TestBed.createComponent(BuyerConversationPageComponent);
  const element = fixture.nativeElement as HTMLElement;
  function enterMessage(body: string) {
    const textarea = element.querySelector("textarea")!;
    textarea.value = body;
    textarea.dispatchEvent(new Event("input"));
  }
  function send() {
    element.querySelector("form")!.dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
    fixture.detectChanges();
  }
  return { api, current, element, fixture, retryStore, retryValues, state, enterMessage, send };
}

describe("BuyerConversationPageComponent", () => {
  it("renders Sales replies as plain text and uses the server cursor", () => {
    const { api, fixture, element } = setup(false);
    const body = "<button>Sale reply</button>";
    api.listBuyer.mockReturnValueOnce(of({
      items: [{ ...reply, body }],
      nextAfterMessageId: reply.id,
      hasMore: true,
    }));
    fixture.detectChanges();
    expect(element.querySelector("ol")?.textContent).toContain(body);
    expect(element.querySelector("ol button")).toBeNull();
    expect(element.querySelector("form")).toBeNull();

    element.querySelector("header button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(api.listBuyer).toHaveBeenLastCalledWith(reply.id);
  });

  it("keeps the original text and key after an unconfirmed send", () => {
    const { api, fixture, element, enterMessage, send } = setup();
    const pending = new Subject<BuyerSalesMessage>();
    api.sendBuyer.mockReturnValueOnce(pending).mockReturnValueOnce(of({
      ...reply,
      senderKind: "BUYER",
      senderMembershipId: reply.buyerMembershipId,
    }));
    fixture.detectChanges();
    enterMessage(" Delivery details ");
    send();
    send();
    expect(api.sendBuyer).toHaveBeenCalledOnce();
    pending.error(new NexaApiError("timeout", null, null));
    fixture.detectChanges();
    expect(element.querySelector("textarea")?.readOnly).toBe(true);
    expect(element.textContent).toContain("Retry send");

    send();
    expect(api.sendBuyer.mock.calls[1]).toEqual(api.sendBuyer.mock.calls[0]);
    expect(api.sendBuyer.mock.calls[0][0]).toBe("Delivery details");
    expect(element.querySelector("textarea")?.value).toBe("");
  });

  it("discards responses from an old workspace", () => {
    const { api, fixture, element, current, state, enterMessage, send } = setup();
    const oldRead = new Subject<BuyerSalesMessagePage>();
    const oldSend = new Subject<BuyerSalesMessage>();
    api.listBuyer.mockReturnValueOnce(oldRead);
    api.sendBuyer.mockReturnValueOnce(oldSend);
    fixture.detectChanges();
    enterMessage("First workspace");
    send();

    current.set(lease(2));
    state.set(session(current(), true));
    fixture.detectChanges();
    enterMessage("Second workspace");
    oldRead.next({ items: [reply], nextAfterMessageId: reply.id, hasMore: false });
    oldSend.next({ ...reply, senderKind: "BUYER" });
    fixture.detectChanges();

    expect(element.textContent).not.toContain(reply.body);
    expect(element.querySelector("textarea")?.value).toBe("Second workspace");
    expect(api.listBuyer).toHaveBeenCalledTimes(2);
  });

  it("allows editing after the API definitively rejects a send", () => {
    const { api, fixture, element, enterMessage, send } = setup();
    api.sendBuyer.mockReturnValue(throwError(() => new NexaApiError("validation", 400, null)));
    fixture.detectChanges();

    enterMessage("First command");
    send();
    expect(element.querySelector("textarea")?.readOnly).toBe(false);
    expect(element.textContent).toContain("Rejected by server");
    enterMessage("Replacement command");
    send();
    expect(api.sendBuyer.mock.calls[1][0]).toBe("Replacement command");
    expect(api.sendBuyer.mock.calls[1][1]).not.toBe(api.sendBuyer.mock.calls[0][1]);
  });

  it("persists and restores a scoped draft across component reload", () => {
    const sharedValues = new Map<string, string>();
    const first = setup({ retryValues: sharedValues });
    first.fixture.detectChanges();
    first.enterMessage("Need pallet pricing for Tuesday");
    first.fixture.detectChanges();

    expect(sharedValues.get("nexa:buyer:chat-draft:user:tenant:space-1:member-1")).toBe(
      JSON.stringify({ body: "Need pallet pricing for Tuesday", pendingKey: null }),
    );
    expect(first.element.textContent).toContain("Draft saved on this device");

    first.fixture.destroy();
    TestBed.resetTestingModule();

    const reloaded = setup({ retryValues: sharedValues });
    reloaded.fixture.detectChanges();
    expect(reloaded.element.querySelector("textarea")?.value).toBe("Need pallet pricing for Tuesday");
    expect(reloaded.element.querySelector("textarea")?.readOnly).toBe(false);

    reloaded.enterMessage("");
    reloaded.fixture.detectChanges();
    expect(sharedValues.has("nexa:buyer:chat-draft:user:tenant:space-1:member-1")).toBe(false);
  });

  it("isolates drafts when switching workspaces and memberships", () => {
    const { fixture, element, current, state, retryValues, enterMessage } = setup();
    fixture.detectChanges();
    enterMessage("Workspace one draft");
    fixture.detectChanges();

    const leaseTwo = lease(2);
    current.set(leaseTwo);
    state.set(session(leaseTwo, true));
    fixture.detectChanges();

    expect(element.querySelector("textarea")?.value).toBe("");
    expect(retryValues.has("nexa:buyer:chat-draft:user:tenant:space-2:member-2")).toBe(false);
    expect(retryValues.get("nexa:buyer:chat-draft:user:tenant:space-1:member-1")).toBe(
      JSON.stringify({ body: "Workspace one draft", pendingKey: null }),
    );

    enterMessage("Workspace two draft");
    fixture.detectChanges();

    const leaseOneAgain = lease(3, { workspaceId: "space-1", membershipId: "member-1" });
    current.set(leaseOneAgain);
    state.set(session(leaseOneAgain, true));
    fixture.detectChanges();
    expect(element.querySelector("textarea")?.value).toBe("Workspace one draft");

    const leaseTwoAgain = lease(4, { workspaceId: "space-2", membershipId: "member-2" });
    current.set(leaseTwoAgain);
    state.set(session(leaseTwoAgain, true));
    fixture.detectChanges();
    expect(element.querySelector("textarea")?.value).toBe("Workspace two draft");
  });

  it("restores interrupted pending retry with the same Idempotency-Key and supports Edit draft", () => {
    const sharedValues = new Map<string, string>();
    const first = setup({ retryValues: sharedValues });
    first.api.sendBuyer.mockReturnValueOnce(throwError(() => new NexaApiError("timeout", null, null)));
    first.fixture.detectChanges();

    first.enterMessage("Confirm cold-chain delivery");
    first.send();

    const firstKey = first.api.sendBuyer.mock.calls[0][1] as string;
    expect(sharedValues.get("nexa:buyer:chat-draft:user:tenant:space-1:member-1")).toBe(
      JSON.stringify({ body: "Confirm cold-chain delivery", pendingKey: firstKey }),
    );

    first.fixture.destroy();
    TestBed.resetTestingModule();

    const reloaded = setup({ retryValues: sharedValues });
    const confirmed: BuyerSalesMessage = {
      id: "buyer-msg-1",
      clientAccountId: "account",
      buyerMembershipId: "member-1",
      senderMembershipId: "member-1",
      senderKind: "BUYER",
      body: "Confirm cold-chain delivery",
      createdAt: "2026-11-28T10:05:00Z",
    };
    reloaded.api.sendBuyer.mockReturnValueOnce(of(confirmed));
    reloaded.fixture.detectChanges();

    expect(reloaded.element.querySelector("textarea")?.value).toBe("Confirm cold-chain delivery");
    expect(reloaded.element.querySelector("textarea")?.readOnly).toBe(true);
    expect(reloaded.element.textContent).toContain("Retry send");
    expect(reloaded.element.textContent).toContain("Send not confirmed — retry available");

    reloaded.send();
    expect(reloaded.api.sendBuyer).toHaveBeenCalledWith("Confirm cold-chain delivery", firstKey);
    expect(reloaded.element.querySelector("textarea")?.value).toBe("");
    expect(reloaded.element.textContent).toContain("Message sent");
    expect(reloaded.element.querySelector("ol")?.textContent).toContain("Confirm cold-chain delivery");
    expect(sharedValues.has("nexa:buyer:chat-draft:user:tenant:space-1:member-1")).toBe(false);

    reloaded.fixture.destroy();
    TestBed.resetTestingModule();

    const secondValues = new Map<string, string>([
      [
        "nexa:buyer:chat-draft:user:tenant:space-1:member-1",
        JSON.stringify({ body: "Editable interrupted draft", pendingKey: firstKey }),
      ],
    ]);
    const editFlow = setup({ retryValues: secondValues });
    editFlow.api.sendBuyer.mockReturnValueOnce(of(confirmed));
    editFlow.fixture.detectChanges();

    expect(editFlow.element.querySelector("textarea")?.readOnly).toBe(true);
    const editButton = Array.from(editFlow.element.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === "Edit draft")!;
    editButton.click();
    editFlow.fixture.detectChanges();

    expect(editFlow.element.querySelector("textarea")?.readOnly).toBe(false);
    expect(editFlow.element.querySelector("textarea")?.value).toBe("Editable interrupted draft");
    expect(secondValues.get("nexa:buyer:chat-draft:user:tenant:space-1:member-1")).toBe(
      JSON.stringify({ body: "Editable interrupted draft", pendingKey: null }),
    );

    editFlow.enterMessage("Edited message body");
    editFlow.send();
    expect(editFlow.api.sendBuyer.mock.calls[0][0]).toBe("Edited message body");
    expect(editFlow.api.sendBuyer.mock.calls[0][1]).not.toBe(firstKey);
  });

  it("does not hijack scrollTop on incoming messages when user scrolled up and jumps on click", () => {
    const initialMessages: readonly BuyerSalesMessage[] = [
      { ...reply, id: "m-1", body: "First message", createdAt: "2026-11-28T10:00:00Z" },
      { ...reply, id: "m-2", body: "Second message", createdAt: "2026-11-28T10:01:00Z" },
    ];
    const incomingMessage: BuyerSalesMessage = {
      ...reply,
      id: "m-3",
      body: "New incoming reply",
      createdAt: "2026-11-28T10:02:00Z",
    };
    const sentFromAnotherClient: BuyerSalesMessage = {
      ...reply,
      id: "m-4",
      body: "Sent by the buyer on another device",
      senderKind: "BUYER",
      senderMembershipId: reply.buyerMembershipId,
      createdAt: "2026-11-28T10:03:00Z",
    };

    const { api, fixture, element } = setup();
    api.listBuyer
      .mockReturnValueOnce(of({ items: initialMessages, nextAfterMessageId: "m-2", hasMore: false }))
      .mockReturnValueOnce(of({ items: [incomingMessage, sentFromAnotherClient], nextAfterMessageId: "m-4", hasMore: false }));
    fixture.detectChanges();

    const viewport = element.querySelector<HTMLElement>(".message-viewport")!;
    Object.defineProperty(viewport, "scrollHeight", { value: 800, configurable: true });
    Object.defineProperty(viewport, "clientHeight", { value: 200, configurable: true });
    viewport.scrollTop = 100;
    viewport.dispatchEvent(new Event("scroll"));
    fixture.detectChanges();

    element.querySelector("header button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    fixture.detectChanges();

    expect(viewport.scrollTop).toBe(100);
    expect(element.textContent).toContain("Jump to latest message (1 new)");
    expect(element.querySelector("ol")?.textContent).toContain(sentFromAnotherClient.body);

    const jumpButton = Array.from(element.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("Jump to latest message"))!;
    jumpButton.click();
    fixture.detectChanges();

    expect(viewport.scrollTop).toBe(800);
    expect(element.textContent).not.toContain("Jump to latest message");
  });

  it("deduplicates overlapping messages and keeps chronological order", () => {
    const m1: BuyerSalesMessage = {
      ...reply,
      id: "m-1",
      body: "Earliest message",
      createdAt: "2026-11-28T10:00:00Z",
    };
    const m2: BuyerSalesMessage = {
      ...reply,
      id: "m-2",
      body: "Second message",
      createdAt: "2026-11-28T10:05:00Z",
    };
    const m3: BuyerSalesMessage = {
      ...reply,
      id: "m-3",
      body: "Latest message",
      createdAt: "2026-11-28T10:10:00Z",
    };

    const { api, fixture, element } = setup();
    api.listBuyer
      .mockReturnValueOnce(of({ items: [m2, m1], nextAfterMessageId: "m-1", hasMore: false }))
      .mockReturnValueOnce(of({ items: [m1, m2, m3], nextAfterMessageId: "m-3", hasMore: false }));
    fixture.detectChanges();

    element.querySelector("header button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    fixture.detectChanges();

    const rows = Array.from(element.querySelectorAll("ol.messages li"));
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.querySelector("p")?.textContent)).toEqual([
      "Earliest message",
      "Second message",
      "Latest message",
    ]);
  });

  it("clears unread indicator when scrolling back near the bottom", () => {
    const initial: BuyerSalesMessage = {
      ...reply,
      id: "m-1",
      body: "Initial message",
      createdAt: "2026-11-28T10:00:00Z",
    };
    const incoming: BuyerSalesMessage = {
      ...reply,
      id: "m-2",
      body: "Follow-up from Sales",
      createdAt: "2026-11-28T10:02:00Z",
    };

    const { api, fixture, element } = setup();
    api.listBuyer
      .mockReturnValueOnce(of({ items: [initial], nextAfterMessageId: "m-1", hasMore: false }))
      .mockReturnValueOnce(of({ items: [incoming], nextAfterMessageId: "m-2", hasMore: false }));
    fixture.detectChanges();

    const viewport = element.querySelector<HTMLElement>(".message-viewport")!;
    Object.defineProperty(viewport, "scrollHeight", { value: 800, configurable: true });
    Object.defineProperty(viewport, "clientHeight", { value: 200, configurable: true });
    viewport.scrollTop = 100;
    viewport.dispatchEvent(new Event("scroll"));
    fixture.detectChanges();

    element.querySelector("header button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    fixture.detectChanges();
    expect(element.textContent).toContain("Jump to latest message (1 new)");

    viewport.scrollTop = 560;
    viewport.dispatchEvent(new Event("scroll"));
    fixture.detectChanges();
    expect(element.textContent).not.toContain("Jump to latest message");
  });

  it("keeps loaded messages visible when a subsequent refresh fails and retries cleanly", () => {
    const { api, fixture, element } = setup();
    api.listBuyer
      .mockReturnValueOnce(of({ items: [reply], nextAfterMessageId: reply.id, hasMore: false }))
      .mockReturnValueOnce(throwError(() => new NexaApiError("network", null, null)))
      .mockReturnValueOnce(of({ items: [], nextAfterMessageId: reply.id, hasMore: false }));
    fixture.detectChanges();

    element.querySelector("header button")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    fixture.detectChanges();

    expect(element.querySelector("ol")?.textContent).toContain(reply.body);
    expect(element.querySelector("[role='alert']")?.textContent).toContain("Messages could not be loaded. Try again.");

    const retryLoadButton = Array.from(element.querySelectorAll("button"))
      .find((button) => button.textContent?.trim() === "Try again")!;
    retryLoadButton.click();
    fixture.detectChanges();

    expect(element.querySelector(".thread-alert")).toBeNull();
    expect(element.querySelector("ol")?.textContent).toContain(reply.body);
  });

  it("writes payloads accepted by the real NexaCommandRetryStore validator", () => {
    const current = signal(lease(1));
    const state = signal(session(current(), true));
    const api = {
      listBuyer: vi.fn().mockReturnValue(of({ items: [], nextAfterMessageId: null, hasMore: false })),
      sendBuyer: vi.fn().mockReturnValue(throwError(() => new NexaApiError("timeout", null, null))),
    };

    TestBed.configureTestingModule({
      imports: [BuyerConversationPageComponent],
      providers: [
        {
          provide: NexaCommandRetryStore,
          useFactory: () =>
            runInInjectionContext(
              Injector.create({ providers: [{ provide: DOCUMENT, useValue: { defaultView: null } }] }),
              () => new NexaCommandRetryStore(),
            ),
        },
        { provide: NexaBuyerSalesMessagesApi, useValue: api },
        { provide: PortalSessionStore, useValue: {
          state,
          captureSessionLease: current,
          isSessionLeaseCurrent: (candidate: PortalSessionLease) => candidate === current(),
        } },
      ],
    });
    const retryStore = TestBed.inject(NexaCommandRetryStore);
    const fixture = TestBed.createComponent(BuyerConversationPageComponent);
    const element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();

    const textarea = element.querySelector("textarea")!;
    textarea.value = "Draft validated by real store";
    textarea.dispatchEvent(new Event("input"));
    fixture.detectChanges();

    const key = "nexa:buyer:chat-draft:user:tenant:space-1:member-1";
    expect(retryStore.read(key)).toBe(JSON.stringify({ body: "Draft validated by real store", pendingKey: null }));

    element.querySelector("form")!.dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
    fixture.detectChanges();

    const stored = JSON.parse(retryStore.read(key)!) as { body: string; pendingKey: string };
    expect(stored.body).toBe("Draft validated by real store");
    expect(stored.pendingKey).toBe(api.sendBuyer.mock.calls[0][1]);
  });

  it("fills and persists draft from quick starter buttons and hides them during pending retry", () => {
    const { api, fixture, element, retryValues, send } = setup();
    api.sendBuyer.mockReturnValueOnce(throwError(() => new NexaApiError("timeout", null, null)));
    fixture.detectChanges();

    const starters = Array.from(element.querySelectorAll<HTMLButtonElement>(".quick-prompts button"));
    expect(starters.map((button) => button.textContent?.trim())).toEqual([
      "Request delivery ETA",
      "Confirm receiving dock window",
      "Ask for invoice or document",
    ]);

    starters[0].click();
    fixture.detectChanges();

    expect(element.querySelector("textarea")?.value).toBe("Request delivery ETA");
    expect(starters[1].disabled).toBe(true);
    starters[1].click();
    expect(element.querySelector("textarea")?.value).toBe("Request delivery ETA");
    expect(retryValues.get("nexa:buyer:chat-draft:user:tenant:space-1:member-1")).toBe(
      JSON.stringify({ body: "Request delivery ETA", pendingKey: null }),
    );

    send();
    expect(element.querySelector(".quick-prompts")).toBeNull();
    expect(element.querySelector("textarea")?.readOnly).toBe(true);
  });
});
