import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import {
  NexaApiError,
  NexaBuyerSalesMessagesApi,
  NexaCommandRetryStore,
  NexaPlatformClientAccountsApi,
  type BuyerSalesMessage,
  type BuyerSalesMessagePage,
} from "@nexa/api";
import { type Observable, of, Subject, throwError } from "rxjs";
import { PlatformSessionStore, type PlatformSessionLease } from "../../tenant-access-governance/application/public-api";
import { PlatformClientMessagesComponent } from "./platform-client-messages.component";

type ClientAccountBuyerLinks =
  ReturnType<NexaPlatformClientAccountsApi["buyerLinks"]> extends Observable<
    infer T
  >
    ? T
    : never;

const response: BuyerSalesMessage = {
  id: "message-id",
  clientAccountId: "account-id",
  buyerMembershipId: "buyer-member",
  senderMembershipId: "sales-member",
  senderKind: "SALES",
  body: "Gracias por el aviso.",
  createdAt: "2026-11-29T15:00:00Z",
};

const defaultLease: PlatformSessionLease = {
  epoch: 1,
  scope: {
    userId: "user",
    tenantId: "tenant",
    workspaceId: "workspace",
    membershipId: "sales-member",
    surface: "PLATFORM",
  },
};

function createRetryStoreStub() {
  const entries = new Map<string, string>();
  return {
    entries,
    read: vi.fn((key: string) => entries.get(key) ?? null),
    write: vi.fn((key: string, value: string) => {
      entries.set(key, value);
    }),
    remove: vi.fn((key: string) => {
      entries.delete(key);
    }),
  };
}

interface SetupOptions {
  readonly canSend?: boolean;
  readonly accountId?: string;
  readonly lease?: PlatformSessionLease;
  readonly useRealRetryStore?: boolean;
}

function setup(canSendOrOptions: boolean | SetupOptions = true) {
  const options: SetupOptions =
    typeof canSendOrOptions === "boolean"
      ? { canSend: canSendOrOptions }
      : canSendOrOptions;
  const canSend = options.canSend ?? true;
  const accountId = options.accountId ?? "account-id";
  const lease = signal<PlatformSessionLease | null>(options.lease ?? defaultLease);

  const api = {
    listForAccount: vi.fn(
      (
        _accountId: string,
        _afterMessageId?: string,
      ): Observable<BuyerSalesMessagePage> =>
        of({ items: [], nextAfterMessageId: null, hasMore: false }),
    ),
    sendForAccount: vi.fn(),
  };
  const accounts = {
    buyerLinks: vi.fn(
      (_accountId: string, _page: number): Observable<ClientAccountBuyerLinks> =>
        of({
          items: [
            {
              membershipId: "buyer-member",
              status: "ACTIVE",
              email: null,
              displayName: "Comprador de prueba",
            },
          ],
          page: 0,
          size: 25,
          total: 1,
        }),
    ),
  };
  const current = vi.fn((candidate: PlatformSessionLease) => candidate === lease());
  const retryStore = createRetryStoreStub();

  const providers = [
    { provide: NexaBuyerSalesMessagesApi, useValue: api },
    { provide: NexaPlatformClientAccountsApi, useValue: accounts },
    {
      provide: PlatformSessionStore,
      useValue: {
        captureSessionLease: lease,
        isSessionLeaseCurrent: current,
      },
    },
    ...(options.useRealRetryStore
      ? []
      : [{ provide: NexaCommandRetryStore, useValue: retryStore }]),
  ];

  TestBed.configureTestingModule({
    imports: [PlatformClientMessagesComponent],
    providers,
  });
  const fixture = TestBed.createComponent(PlatformClientMessagesComponent);
  fixture.componentRef.setInput("accountId", accountId);
  fixture.componentRef.setInput("canSend", canSend);
  const element = fixture.nativeElement as HTMLElement;
  return { api, accounts, current, lease, retryStore, fixture, element };
}

function findButton(element: HTMLElement, text: string): HTMLButtonElement | undefined {
  return Array.from(element.querySelectorAll("button")).find(
    (button) => button.textContent?.trim() === text,
  );
}

describe("PlatformClientMessagesComponent", () => {
  it.each([
    new NexaApiError("timeout", null, null),
    new NexaApiError("http", 408, null),
    new NexaApiError("rate-limited", 429, null),
  ])("retries an uncertain send with the same buyer, body and key after %s", async (error) => {
    const { api, fixture, element } = setup();
    api.sendForAccount
      .mockReturnValueOnce(
        throwError(() => error),
      )
      .mockReturnValueOnce(of(response));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const textarea = element.querySelector("textarea")!;
    textarea.value = response.body;
    textarea.dispatchEvent(new Event("input"));
    element
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(textarea.readOnly).toBe(true);
    expect(element.textContent).toContain("sin confirmar");
    const retry = findButton(element, "Reintentar mismo mensaje");
    retry!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.sendForAccount.mock.calls[0].slice(0, 3)).toEqual([
      "account-id",
      "buyer-member",
      response.body,
    ]);
    expect(api.sendForAccount.mock.calls[1]).toEqual(
      api.sendForAccount.mock.calls[0],
    );
    expect(element.querySelector("ol")?.textContent).toContain(response.body);
  });

  it("does not load recipients or show the composer for read-only roles", async () => {
    const { accounts, fixture, element } = setup(false);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(accounts.buyerLinks).not.toHaveBeenCalled();
    expect(element.querySelector("form")).toBeNull();
    expect(element.textContent).toContain("Vista de solo lectura");
  });

  it("ignores a page that arrives after the scope changes", async () => {
    const { api, current, fixture, element } = setup(false);
    const page = new Subject<BuyerSalesMessagePage>();
    api.listForAccount.mockImplementationOnce(() => page);
    fixture.detectChanges();

    current.mockReturnValue(false);
    page.next({
      items: [response],
      nextAfterMessageId: response.id,
      hasMore: false,
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).not.toContain(response.body);
  });

  it("clears transcript and draft when the workspace changes with the same account input", async () => {
    const { api, lease, retryStore, fixture, element } = setup();
    api.listForAccount.mockReturnValueOnce(of({
      items: [response], nextAfterMessageId: response.id, hasMore: false,
    }));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const textarea = element.querySelector("textarea")!;
    textarea.value = "Draft from first workspace";
    textarea.dispatchEvent(new Event("input"));
    expect(element.querySelector("ol")?.textContent).toContain(response.body);

    lease.set(null);
    fixture.detectChanges();
    expect(element.querySelector("ol")).toBeNull();
    expect(element.querySelector("textarea")).toBeNull();
    expect(api.listForAccount).toHaveBeenCalledTimes(1);

    lease.set({ epoch: 2, scope: { ...defaultLease.scope, workspaceId: "workspace-2" } });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.querySelector("textarea")?.value).toBe("");
    expect(api.listForAccount.mock.calls).toEqual([
      ["account-id", undefined],
      ["account-id", undefined],
    ]);
    expect(retryStore.read.mock.calls).toEqual([
      ["nexa:platform:chat-draft:user:tenant:workspace:sales-member:account-id"],
      ["nexa:platform:chat-draft:user:tenant:workspace-2:sales-member:account-id"],
    ]);
  });

  it("discards late in-flight messages, recipients, sends, and errors after switching accountId", async () => {
    const account1Page = new Subject<BuyerSalesMessagePage>();
    const account2Page = new Subject<BuyerSalesMessagePage>();
    const account1Links = new Subject<ClientAccountBuyerLinks>();
    const account2Links = new Subject<ClientAccountBuyerLinks>();
    const account1Send = new Subject<BuyerSalesMessage>();

    const { api, accounts, fixture, element } = setup({
      accountId: "account-1",
      canSend: true,
    });

    api.listForAccount.mockImplementation((accountId: string) =>
      accountId === "account-1" ? account1Page : account2Page,
    );
    accounts.buyerLinks.mockImplementation((accountId: string) =>
      accountId === "account-1" ? account1Links : account2Links,
    );
    api.sendForAccount.mockImplementation(() => account1Send);

    fixture.detectChanges();

    // Resolve recipients for account-1 so Sales can start an in-flight send.
    account1Links.next({
      items: [
        {
          membershipId: "buyer-1",
          status: "ACTIVE",
          displayName: "Ana Uno",
          email: "ana@uno.test",
        },
      ],
      page: 0,
      size: 25,
      total: 1,
    });
    account1Links.complete();
    await fixture.whenStable();
    fixture.detectChanges();

    const textarea = element.querySelector("textarea")!;
    textarea.value = "Mensaje en vuelo para cliente 1";
    textarea.dispatchEvent(new Event("input"));
    element
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
    fixture.detectChanges();

    // Switch to account-2 while account-1 listForAccount & sendForAccount are still pending,
    // and trigger a second pending buyerLinks request for account-1 scenario via re-switch test below.
    fixture.componentRef.setInput("accountId", "account-2");
    fixture.detectChanges();

    // Deliver late responses/errors for account-1 AFTER switching to account-2.
    account1Page.next({
      items: [
        {
          id: "m-1",
          clientAccountId: "account-1",
          buyerMembershipId: "buyer-1",
          senderMembershipId: "buyer-1",
          senderKind: "BUYER",
          body: "Mensaje obsoleto de cliente 1",
          createdAt: "2026-11-29T14:00:00Z",
        },
      ],
      nextAfterMessageId: "m-1",
      hasMore: false,
    });
    account1Send.error(new NexaApiError("network", 0, null));

    await fixture.whenStable();
    fixture.detectChanges();

    // Account-2 should still be loading cleanly with zero pollution from account-1.
    expect(element.textContent).not.toContain("Mensaje obsoleto de cliente 1");
    expect(element.textContent).not.toContain("sin confirmar");
    expect(element.querySelector("nexa-loading-skeleton")).not.toBeNull();

    // Now resolve account-2 list + buyerLinks.
    account2Page.next({
      items: [
        {
          id: "m-2",
          clientAccountId: "account-2",
          buyerMembershipId: "buyer-2",
          senderMembershipId: "buyer-2",
          senderKind: "BUYER",
          body: "Hola desde cliente 2",
          createdAt: "2026-11-29T16:00:00Z",
        },
      ],
      nextAfterMessageId: "m-2",
      hasMore: false,
    });
    account2Page.complete();
    account2Links.next({
      items: [
        {
          membershipId: "buyer-2",
          status: "ACTIVE",
          displayName: "Bruno Dos",
          email: "bruno@dos.test",
        },
      ],
      page: 0,
      size: 25,
      total: 1,
    });
    account2Links.complete();

    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).toContain("Hola desde cliente 2");
    expect(element.textContent).toContain("Bruno Dos");
    expect(element.textContent).not.toContain("Ana Uno");
    expect(element.textContent).not.toContain("Mensaje obsoleto de cliente 1");
  });

  it("discards late buyerLinks error/response from previous account on rapid switch", async () => {
    const account1Page = new Subject<BuyerSalesMessagePage>();
    const account1Links = new Subject<ClientAccountBuyerLinks>();
    const account2Page = new Subject<BuyerSalesMessagePage>();
    const account2Links = new Subject<ClientAccountBuyerLinks>();

    const { api, accounts, fixture, element } = setup({
      accountId: "account-1",
      canSend: true,
    });
    api.listForAccount.mockImplementation((id: string) =>
      id === "account-1" ? account1Page : account2Page,
    );
    accounts.buyerLinks.mockImplementation((id: string) =>
      id === "account-1" ? account1Links : account2Links,
    );

    fixture.detectChanges();
    fixture.componentRef.setInput("accountId", "account-2");
    fixture.detectChanges();

    account1Links.error(new NexaApiError("server", 500, null));
    account1Page.error(new NexaApiError("server", 500, null));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).not.toContain("No pudimos cargar los compradores");
    expect(element.textContent).not.toContain("No pudimos actualizar");

    account2Page.next({ items: [], nextAfterMessageId: null, hasMore: false });
    account2Links.next({
      items: [
        {
          membershipId: "buyer-2",
          status: "ACTIVE",
          displayName: "Carla Dos",
          email: "carla@dos.test",
        },
      ],
      page: 0,
      size: 25,
      total: 1,
    });
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).toContain("Para: Carla Dos (carla@dos.test)");
    expect(element.textContent).toContain("No hay mensajes para este cliente.");
  });

  it("shows buyer identity badge alongside exact Buyer/Ventas labels and active recipient summary", async () => {
    const { api, accounts, fixture, element } = setup({
      accountId: "account-1",
      canSend: true,
    });
    api.listForAccount.mockReturnValue(
      of({
        items: [
          {
            id: "msg-buyer",
            clientAccountId: "account-1",
            buyerMembershipId: "buyer-a",
            senderMembershipId: "buyer-a",
            senderKind: "BUYER",
            body: "¿Tienen stock para entrega mañana?",
            createdAt: "2026-11-29T15:00:00Z",
          },
          {
            id: "msg-sales",
            clientAccountId: "account-1",
            buyerMembershipId: "buyer-b",
            senderMembershipId: "sales-1",
            senderKind: "SALES",
            body: "Sí, confirmamos despacho a las 9:00.",
            createdAt: "2026-11-29T15:05:00Z",
          },
        ],
        nextAfterMessageId: "msg-sales",
        hasMore: false,
      }),
    );
    accounts.buyerLinks.mockReturnValue(
      of({
        items: [
          {
            membershipId: "buyer-a",
            status: "ACTIVE",
            displayName: "Lucía Compras",
            email: "lucia@acme.test",
          },
          {
            membershipId: "buyer-b",
            status: "ACTIVE",
            displayName: "Marco Logística",
            email: null,
          },
        ],
        page: 0,
        size: 25,
        total: 2,
      }),
    );

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).toContain("2 compradores activos");
    const rows = Array.from(element.querySelectorAll("ol.message-list > li"));
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector("strong")?.textContent?.trim()).toBe("Buyer");
    expect(rows[0].querySelector(".message-buyer-tag")?.textContent?.trim()).toBe(
      "Lucía Compras",
    );
    expect(rows[1].querySelector("strong")?.textContent?.trim()).toBe("Ventas");
    expect(rows[1].querySelector(".message-buyer-tag")?.textContent?.trim()).toBe(
      "Marco Logística",
    );

    const select = element.querySelector<HTMLSelectElement>("#message-recipient")!;
    select.value = "buyer-a";
    select.dispatchEvent(new Event("change"));
    fixture.detectChanges();

    expect(element.textContent).toContain("Para: Lucía Compras (lucia@acme.test)");
  });

  it("renders loading skeletons, empty state, and connection-loss alert with retry preserving loaded history", async () => {
    const initialPage = new Subject<BuyerSalesMessagePage>();
    const { api, fixture, element } = setup({
      accountId: "account-1",
      canSend: false,
    });
    api.listForAccount.mockReturnValueOnce(initialPage);

    fixture.detectChanges();
    expect(element.querySelectorAll("nexa-loading-skeleton").length).toBeGreaterThan(0);

    // Resolve with empty page first
    initialPage.next({ items: [], nextAfterMessageId: null, hasMore: false });
    initialPage.complete();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).toContain("No hay mensajes para este cliente.");

    // Load a message on retry, then simulate network drop on next refresh
    api.listForAccount.mockReturnValueOnce(
      of({
        items: [
          {
            id: "msg-1",
            clientAccountId: "account-1",
            buyerMembershipId: "buyer-member",
            senderMembershipId: "buyer-member",
            senderKind: "BUYER",
            body: "Pedido confirmado",
            createdAt: "2026-11-29T15:00:00Z",
          },
        ],
        nextAfterMessageId: "msg-1",
        hasMore: false,
      }),
    );
    findButton(element, "Actualizar")!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).toContain("Pedido confirmado");

    api.listForAccount.mockReturnValueOnce(
      throwError(() => new NexaApiError("network", 0, null)),
    );
    findButton(element, "Actualizar")!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).toContain(
      "Sin conexión o tiempo de espera agotado al actualizar el chat.",
    );
    expect(findButton(element, "Reintentar")).toBeDefined();
    // Existing history stays visible below warning banner on transient connection drop
    expect(element.textContent).toContain("Pedido confirmado");
  });

  it("supports Editar como borrador nuevo and sent/rejected status indicators", async () => {
    const { api, fixture, element } = setup();
    api.sendForAccount
      .mockReturnValueOnce(
        throwError(() => new NexaApiError("timeout", null, null)),
      )
      .mockReturnValueOnce(
        throwError(() => new NexaApiError("validation", 422, null)),
      )
      .mockReturnValueOnce(of(response));

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const textarea = element.querySelector("textarea")!;
    textarea.value = response.body;
    textarea.dispatchEvent(new Event("input"));
    element
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).toContain("Envío pendiente de confirmación");
    expect(textarea.readOnly).toBe(true);

    // Click "Editar como borrador nuevo" -> clears pending, keeps draft editable
    const editDraftBtn = findButton(element, "Editar como borrador nuevo");
    expect(editDraftBtn).toBeDefined();
    editDraftBtn!.click();
    fixture.detectChanges();

    expect(textarea.readOnly).toBe(false);
    expect(textarea.value).toBe(response.body);
    expect(findButton(element, "Enviar mensaje")).toBeDefined();

    // Next attempt returns 422 -> rejected indicator
    element
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).toContain("Mensaje rechazado");
    expect(element.textContent).toContain("El servidor rechazó el mensaje");

    // Editing resets rejected back to idle, then successful send shows confirmed
    textarea.value = response.body;
    textarea.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    expect(element.textContent).not.toContain("Mensaje rechazado");

    element
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.textContent).toContain("Último mensaje confirmado");
  });

  it("does not hijack scroll when scrolled up and surfaces Ir al último mensaje for new buyer messages", async () => {
    const { api, fixture, element } = setup({
      accountId: "account-1",
      canSend: false,
    });
    api.listForAccount
      .mockReturnValueOnce(
        of({
          items: [
            {
              id: "m-1",
              clientAccountId: "account-1",
              buyerMembershipId: "buyer-member",
              senderMembershipId: "buyer-member",
              senderKind: "BUYER",
              body: "Primer mensaje",
              createdAt: "2026-11-29T15:00:00Z",
            },
          ],
          nextAfterMessageId: "m-1",
          hasMore: false,
        }),
      )
      .mockReturnValueOnce(
        of({
          items: [
            {
              id: "m-2",
              clientAccountId: "account-1",
              buyerMembershipId: "buyer-member",
              senderMembershipId: "buyer-member",
              senderKind: "BUYER",
              body: "Mensaje entrante mientras leo arriba",
              createdAt: "2026-11-29T15:02:00Z",
            },
          ],
          nextAfterMessageId: "m-2",
          hasMore: false,
        }),
      );

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const viewport = element.querySelector<HTMLOListElement>("ol.message-list")!;
    Object.defineProperty(viewport, "scrollHeight", {
      value: 1000,
      configurable: true,
    });
    Object.defineProperty(viewport, "clientHeight", {
      value: 300,
      configurable: true,
    });
    viewport.scrollTop = 100;
    viewport.dispatchEvent(new Event("scroll"));
    fixture.detectChanges();

    findButton(element, "Actualizar")!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(viewport.scrollTop).toBe(100);
    const jumpBtn = findButton(element, "Ir al último mensaje");
    expect(jumpBtn).toBeDefined();

    jumpBtn!.click();
    fixture.detectChanges();

    expect(findButton(element, "Ir al último mensaje")).toBeUndefined();
    expect(viewport.scrollTop).toBe(1000);
  });

  it("persists and restores draft/pending state through real NexaCommandRetryStore across account switches", async () => {
    const accountA = `account-a-${crypto.randomUUID()}`;
    const accountB = `account-b-${crypto.randomUUID()}`;

    const { api, accounts, fixture, element } = setup({
      accountId: accountA,
      canSend: true,
      useRealRetryStore: true,
      lease: {
        epoch: 1,
        scope: {
          userId: "u-1",
          tenantId: "t-1",
          workspaceId: "w-1",
          membershipId: "m-1",
          surface: "PLATFORM",
        },
      },
    });
    accounts.buyerLinks.mockImplementation((id: string) =>
      of({
        items: [
          {
            membershipId: id === accountA ? "buyer-a" : "buyer-b",
            status: "ACTIVE",
            displayName: id === accountA ? "Buyer A" : "Buyer B",
            email: null,
          },
        ],
        page: 0,
        size: 25,
        total: 1,
      }),
    );
    api.sendForAccount.mockReturnValueOnce(
      throwError(() => new NexaApiError("timeout", null, null)),
    );

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const textarea = element.querySelector("textarea")!;
    textarea.value = "Borrador pendiente A";
    textarea.dispatchEvent(new Event("input"));
    element
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.textContent).toContain("sin confirmar");

    // Switch to account B -> clean empty draft
    fixture.componentRef.setInput("accountId", accountB);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.querySelector("textarea")!.value).toBe("");
    expect(element.textContent).not.toContain("sin confirmar");

    // Switch back to account A -> pending state & draft restored with same key
    fixture.componentRef.setInput("accountId", accountA);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.querySelector("textarea")!.value).toBe("Borrador pendiente A");
    expect(element.querySelector("textarea")!.readOnly).toBe(true);
    expect(element.querySelector("select")!.value).toBe("buyer-a");
    expect(element.textContent).toContain("sin confirmar");

    api.sendForAccount.mockReturnValueOnce(
      of({
        id: "msg-restored",
        clientAccountId: accountA,
        buyerMembershipId: "buyer-a",
        senderMembershipId: "m-1",
        senderKind: "SALES",
        body: "Borrador pendiente A",
        createdAt: "2026-11-29T15:10:00Z",
      }),
    );
    findButton(element, "Reintentar mismo mensaje")!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(api.sendForAccount.mock.calls[1]).toEqual(
      api.sendForAccount.mock.calls[0],
    );
    expect(element.textContent).toContain("Último mensaje confirmado");
  });

  it("fills and persists draft from quick starter buttons and hides them during pending retry", async () => {
    const { api, fixture, element, retryStore } = setup();
    api.sendForAccount.mockReturnValueOnce(
      throwError(() => new NexaApiError("timeout", null, null)),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const starters = Array.from(
      element.querySelectorAll<HTMLButtonElement>(".quick-prompts button"),
    );
    expect(starters.map((button) => button.textContent?.trim())).toEqual([
      "Confirmar horario de entrega",
      "Actualizar estado de despacho",
      "Solicitar confirmación de recepción",
    ]);

    starters[0].click();
    fixture.detectChanges();

    expect(element.querySelector("textarea")?.value).toBe(
      "Confirmar horario de entrega",
    );
    expect(retryStore.write).toHaveBeenCalled();
    expect(starters[1].disabled).toBe(true);
    starters[1].click();
    expect(element.querySelector("textarea")?.value).toBe("Confirmar horario de entrega");

    element
      .querySelector("form")!
      .dispatchEvent(new SubmitEvent("submit", { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.querySelector(".quick-prompts")).toBeNull();
    expect(element.querySelector("textarea")?.readOnly).toBe(true);
  });
});
