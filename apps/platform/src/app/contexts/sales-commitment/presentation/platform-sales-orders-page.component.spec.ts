import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import {
  ActivatedRoute,
  convertToParamMap,
  provideRouter,
} from "@angular/router";
import {
  NexaApiError,
  NexaSalesCommitmentApi,
  type SalesOrder,
  type SalesOrderEvent,
} from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
  type PlatformSessionState,
} from "../../tenant-access-governance/application/public-api";
import { PlatformSalesOrdersPageComponent } from "./platform-sales-orders-page.component";

import { PlatformFileDownloadService } from "../../../core/platform-file-download.service";

describe("Platform sales-order detail", () => {
  const order: SalesOrder = {
    id: "private-order-id",
    number: "SO-0004",
    tenantId: "tenant",
    workspaceId: "workspace",
    clientAccountId: "client",
    createdByMembershipId: "private-seller-id",
    buyerMembershipId: null,
    sourcePurchaseRequestId: null,
    priority: "NORMAL",
    requestedDeliveryDate: "2026-12-08",
    deliverySnapshot: null,
    paymentOption: "BANK_TRANSFER",
    notes: null,
    currency: "PEN",
    total: "60.00",
    status: "IN_FULFILLMENT",
    createdAt: "2026-12-02T09:00:00Z",
    updatedAt: "2026-12-02T09:00:00Z",
    confirmedAt: "2026-12-02T09:00:00Z",
    rejectedAt: null,
    cancelledAt: null,
    rejectionReason: null,
    version: 1,
    lines: [],
    originType: null,
    commercialCommitmentId: null,
  };
  const events: readonly SalesOrderEvent[] = [
    {
      eventId: "private-event-id",
      eventType: "ORDER_CREATED",
      fromStatus: null,
      toStatus: "CONFIRMED",
      reason: null,
      actorMembershipId: "private-seller-id",
      occurredAt: "2026-12-02T09:00:00Z",
    },
  ];

  function renderOrder(exportable = false) {
    const state = signal<PlatformSessionState>({
      status: "authenticated",
      session: {
        surface: "PLATFORM",
        user: { userId: "user" },
        tenant: { tenantId: order.tenantId },
        workspace: { workspaceId: order.workspaceId },
        membership: {
          membershipId: "bom",
          roles: exportable ? ["SALES"] : ["BUSINESS_OPERATIONS_MANAGER"],
          permissions: exportable ? ["sales.order.read", "order_export.read"] : ["sales.order.supervised.read"],
        },
      },
    });
    const lease: PlatformSessionLease = {
      epoch: 1,
      scope: {
        userId: "user",
        tenantId: order.tenantId,
        workspaceId: order.workspaceId,
        membershipId: "bom",
        surface: "PLATFORM",
      },
    };
    const file = new Subject<Blob>();
    const download = vi.fn();
    const api = {
      downloadSalesOrderSummary: vi.fn(() => file),
      cancelSalesOrder: vi.fn(),
      getSalesOrder: vi.fn(() => of({ body: order })),
      listSalesOrderEvents: vi.fn(() => of(events)),
    };
    const paramMap = convertToParamMap({ orderId: order.id });
    const queryParamMap = convertToParamMap({
      clientAccountId: order.clientAccountId,
    });
    TestBed.configureTestingModule({
      imports: [PlatformSalesOrdersPageComponent],
      providers: [
        provideRouter([
          { path: "sales/orders", component: PlatformSalesOrdersPageComponent },
        ]),
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: of(paramMap),
            queryParamMap: of(queryParamMap),
            snapshot: { paramMap, queryParamMap },
          },
        },
        { provide: NexaSalesCommitmentApi, useValue: api },
        { provide: PlatformFileDownloadService, useValue: { download } },
        {
          provide: PlatformSessionStore,
          useValue: {
            state,
            captureSessionLease: () => lease,
            isSessionLeaseCurrent: () => state().status === "authenticated",
          },
        },
      ],
    });
    return {
      fixture: TestBed.createComponent(PlatformSalesOrdersPageComponent),
      api, file, download, state,
    };
  }

  const confirmed = { ...order, status: "CONFIRMED" };
  const cancelled = { ...order, status: "CANCELLED", version: order.version + 1 };

  async function cancellationView(
    role = "COMPANY_OWNER",
    permissions = ["sales.order.read", "sales.order.cancel"],
    body: SalesOrder = confirmed,
  ) {
    const { fixture, state, api } = renderOrder();
    state.update(value => value.status === "authenticated"
      ? { ...value, session: { ...value.session, membership: {
        membershipId: "bom", roles: [role], permissions,
      } } } : value);
    api.getSalesOrder.mockReturnValue(of({ body }));
    const page: HTMLElement = fixture.nativeElement;
    const button = (label: string) => Array.from(page.querySelectorAll("button"))
      .find(element => element.textContent?.trim() === label);
    const click = (label: string) => {
      button(label)!.click();
      fixture.detectChanges();
    };
    const settle = async () => {
      await Promise.resolve(); // Let a failed POST start its reconciliation read.
      await fixture.whenStable();
      fixture.detectChanges();
    };
    fixture.detectChanges();
    await settle();
    return { api, page, click, button, state, settle };
  }

  it.each([
    ["COMPANY_OWNER", "sales.order.read"],
    ["BUSINESS_OPERATIONS_MANAGER", "sales.order.supervised.read"],
  ])("requires confirmation and submits once as %s", async (role, read) => {
    const { api, page, click, button, settle } = await cancellationView(role, [read, "sales.order.cancel"]);
    const response = new Subject<{ body: SalesOrder }>();
    api.cancelSalesOrder.mockReturnValue(response);
    click("Cancel order");
    click("Keep order");
    expect(api.cancelSalesOrder).not.toHaveBeenCalled();
    click("Cancel order");
    const submit = button("Confirm cancellation")!;
    submit.click();
    submit.click();
    expect(api.cancelSalesOrder).toHaveBeenCalledExactlyOnceWith(order.id, order.version);
    response.next({ body: cancelled });
    await settle();
    expect(page.textContent).toContain("Order cancelled.");
    expect(button("Cancel order")).toBeUndefined();
  });

  it.each([
    ["SALES", "sales.order.read", "sales.write"],
    ["SALES", "sales.order.read", "sales.order.cancel"],
    ["COMPANY_OWNER", "sales.order.read", "sales.write"],
    ["COMPANY_OWNER", "sales.order.supervised.read", "sales.order.cancel"],
    ["BUSINESS_OPERATIONS_MANAGER", "sales.order.read", "sales.order.cancel"],
  ])("does not grant cancellation to %s via %s and %s", async (role, read, write) => {
    const { button } = await cancellationView(role, [read, write]);
    expect(button("Cancel order")).toBeUndefined();
  });

  it.each([order, cancelled, { ...confirmed, version: -1 }, { ...confirmed, workspaceId: "other" }])(
    "never offers cancellation for an ineligible order", async body => {
      const { button } = await cancellationView(undefined, undefined, body);
      expect(button("Cancel order")).toBeUndefined();
    },
  );

  it("explains how to proceed when the payment is under review", async () => {
    const { api, click, page, settle } = await cancellationView();
    api.cancelSalesOrder.mockReturnValue(throwError(() => new NexaApiError("conflict", 409,
      { code: "SALES_ORDER_PAYMENT_PENDING" })));
    click("Cancel order");
    click("Confirm cancellation");
    await settle();
    expect(page.textContent).toContain("Resolve the payment before cancelling this order.");
    expect(page.textContent).not.toContain("Order cancelled.");
    expect(api.cancelSalesOrder).toHaveBeenCalledTimes(1);
  });

  it.each([409, 412])("reconciles a %s conflict without repeating a write", async status => {
    const { api, click, page, button, settle } = await cancellationView();
    api.cancelSalesOrder.mockReturnValue(throwError(() => new NexaApiError("conflict", status, null)));
    api.getSalesOrder.mockReturnValue(of({ body: { ...order, version: 2 } }));
    click("Cancel order");
    click("Confirm cancellation");
    await settle();
    expect(page.textContent).toContain("In fulfillment");
    expect(page.textContent).toContain("Review its latest status.");
    expect(api.cancelSalesOrder).toHaveBeenCalledTimes(1);
    expect(button("Cancel order")).toBeUndefined();
  });

  it("checks a lost response against the server and does not send a duplicate", async () => {
    const { api, click, page, settle, button } = await cancellationView();
    api.cancelSalesOrder.mockReturnValue(throwError(() => new NexaApiError("timeout", null, null)));
    api.getSalesOrder.mockReturnValue(of({ body: cancelled }));
    click("Cancel order");
    click("Confirm cancellation");
    await settle();
    expect(page.textContent).toContain("Order cancelled.");
    expect(api.cancelSalesOrder).toHaveBeenCalledTimes(1);
    expect(button("Cancel order")).toBeUndefined();
  });

  it("requires a fresh read and new confirmation after a prolonged disconnect", async () => {
    const { api, click, page, settle, button } = await cancellationView();
    const offline = throwError(() => new NexaApiError("network", 0, null));
    api.cancelSalesOrder.mockReturnValueOnce(offline).mockReturnValue(of({ body: cancelled }));
    api.getSalesOrder.mockReturnValueOnce(offline);
    click("Cancel order");
    click("Confirm cancellation");
    await settle();
    expect(page.textContent).toContain("Refresh when connected");
    expect(button("Cancel order")).toBeUndefined();
    click("Refresh");
    await settle();
    expect(api.cancelSalesOrder).toHaveBeenCalledTimes(1);
    click("Cancel order");
    click("Confirm cancellation");
    await settle();
    expect(api.cancelSalesOrder.mock.calls[1]).toEqual(api.cancelSalesOrder.mock.calls[0]);
    expect(page.textContent).toContain("Order cancelled.");
  });

  it("rejects a cancellation receipt from a different workspace", async () => {
    const { api, click, page, settle } = await cancellationView();
    api.cancelSalesOrder.mockReturnValue(of({ body: { ...cancelled, workspaceId: "other" } }));
    click("Cancel order");
    click("Confirm cancellation");
    await settle();
    expect(page.textContent).not.toContain("Order cancelled.");
    expect(page.textContent).toContain("Cancellation could not be verified.");
  });

  it("drops a cancellation response after sign-out", async () => {
    const { api, click, state, page, settle } = await cancellationView();
    const response = new Subject<{ body: SalesOrder }>();
    api.cancelSalesOrder.mockReturnValue(response);
    click("Cancel order");
    click("Confirm cancellation");
    state.set({ status: "unauthenticated" });
    response.next({ body: cancelled });
    await settle();
    expect(page.textContent).not.toContain("Order cancelled.");
    expect(page.textContent).not.toContain(order.number);
  });

  it.each(["pdf", "csv"] as const)("downloads an authorized %s summary and prevents duplicate submissions", async format => {
    const { fixture, api, file, download } = renderOrder(true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page: HTMLElement = fixture.nativeElement;
    const button = Array.from(page.querySelectorAll("button")).find(element =>
      element.textContent?.includes("Download " + format.toUpperCase()))!;
    button.click();
    button.click();
    expect(api.downloadSalesOrderSummary).toHaveBeenCalledExactlyOnceWith(order.id, format);
    const content = new Blob(["summary"], { type: format === "pdf" ? "application/pdf" : "text/csv;charset=UTF-8" });
    file.next(content);
    await fixture.whenStable();
    expect(download).toHaveBeenCalledWith(content, `nexa-order-summary-SO-0004.${format}`);
  });

  it("drops late downloads on sign out", async () => {
    const { fixture, file, download, state } = renderOrder(true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Order summary"] button').click();
    state.set({ status: "unauthenticated" });
    file.next(new Blob(["summary"], { type: "application/pdf" }));
    await fixture.whenStable();
    expect(download).not.toHaveBeenCalled();
  });

  it("reports a refused export without downloading or hiding the order", async () => {
    const { fixture, file, download } = renderOrder(true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Order summary"] button').click();
    file.error(new NexaApiError("forbidden", 403, null));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(download).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain("Order export is unavailable");
    expect(fixture.nativeElement.textContent).toContain(order.number);
  });

  it("shows scoped order activity as human-readable statuses without internal IDs", async () => {
    const { fixture, api } = renderOrder();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page: HTMLElement = fixture.nativeElement;
    expect(page.querySelector('[aria-label="Order summary"]')).toBeNull();
    const timeline = page.querySelector("ol");
    expect(api.listSalesOrderEvents).toHaveBeenCalledWith(order.id);
    expect(timeline?.textContent).toContain("Order created");
    expect(timeline?.textContent).toContain("Confirmed");
    expect(page.textContent).toContain("In fulfillment");
    expect(page.textContent).toContain("Bank transfer");
    expect(page.textContent).not.toMatch(
      /private-|ORDER_CREATED|IN_FULFILLMENT/,
    );
  });

  it.each(["getSalesOrder", "listSalesOrderEvents"] as const)(
    "clears the order and timeline when foreground %s returns 404",
    async (method) => {
      const visibility = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue("visible");
      const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const { fixture, api } = renderOrder();
      try {
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();
        const page: HTMLElement = fixture.nativeElement;
        expect(page.textContent).toContain(order.number);
        expect(page.textContent).toContain("Order created");

        api[method].mockReturnValueOnce(
          throwError(() => new NexaApiError("not-found", 404, null)),
        );
        window.dispatchEvent(new Event("focus"));
        fixture.detectChanges();

        expect(api[method]).toHaveBeenCalledTimes(2);
        expect(page.textContent).not.toContain(order.number);
        expect(page.querySelector("ol")).toBeNull();
        expect(page.querySelector("[role=alert]")?.textContent).toContain(
          "This order is unavailable",
        );
        expect(
          page.querySelector('a[href="/sales/orders?clientAccountId=client"]'),
        ).not.toBeNull();
      } finally {
        focus.mockRestore();
        visibility.mockRestore();
      }
    },
  );

  it("keeps an authorized detail available when history temporarily fails", async () => {
    const { fixture, api } = renderOrder();
    api.listSalesOrderEvents.mockReturnValueOnce(
      throwError(() => new NexaApiError("server", 503, null)),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const page: HTMLElement = fixture.nativeElement;
    expect(page.textContent).toContain(order.number);
    expect(page.textContent).toContain("Order history could not be loaded.");
    expect(page.querySelector("ol")).toBeNull();
  });
});
