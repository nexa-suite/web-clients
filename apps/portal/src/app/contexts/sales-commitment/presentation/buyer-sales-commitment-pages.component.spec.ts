import { signal, type WritableSignal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, convertToParamMap, provideRouter } from "@angular/router";
import { NexaBusinessDocumentsApi, NexaBuyerDeliveriesApi, NexaSalesCommitmentApi } from "@nexa/api";
import type { PurchaseRequestDetail, SalesOrder, SalesOrderPage } from "@nexa/api";
import { of, throwError } from "rxjs";
import { PortalSessionStore } from "../../tenant-access-governance/application/public-api";
import { BuyerPurchaseRequestDetailPageComponent } from "./buyer-purchase-request-detail-page.component";
import { BuyerSalesOrderDetailPageComponent } from "./buyer-sales-order-detail-page.component";
import { BuyerSalesOrdersPageComponent } from "./buyer-sales-orders-page.component";

describe("Buyer Sales Commitment pages", () => {
  const request: PurchaseRequestDetail = {
    id: "pr-private-id",
    code: "PR-PRIVATE",
    clientAccountId: "buyer-account-private",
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
  const order: SalesOrder = {
    id: "order-private-id",
    number: "SO-PRIVATE",
    tenantId: "tenant-1",
    workspaceId: "workspace-1",
    clientAccountId: "buyer-account-private",
    createdByMembershipId: "sales-membership-1",
    buyerMembershipId: "buyer-membership-1",
    sourcePurchaseRequestId: "pr-private-id",
    priority: "NORMAL",
    requestedDeliveryDate: "2026-10-20",
    deliverySnapshot: null,
    paymentOption: "BANK_TRANSFER",
    notes: null,
    currency: "USD",
    total: "125.00",
    status: "CONFIRMED",
    createdAt: "2026-10-09T00:00:00Z",
    updatedAt: "2026-10-09T00:00:00Z",
    confirmedAt: null,
    rejectedAt: null,
    cancelledAt: null,
    rejectionReason: null,
    version: 1,
    lines: [],
    originType: null,
    commercialCommitmentId: null,
  };
  const orderPage: SalesOrderPage = { items: [order], page: 0, size: 50, total: 1 };

  function sessionProvider(leaseCurrent: WritableSignal<boolean>) {
    const lease = {
      epoch: 1,
      scope: {
        userId: "buyer-user",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        membershipId: "buyer-membership-1",
        surface: "PORTAL" as const,
      },
    };
    return {
      provide: PortalSessionStore,
      useValue: {
        state: signal({
          status: "authenticated",
          session: {
            surface: "PORTAL",
            user: { userId: "buyer-user" },
            tenant: { tenantId: "tenant-1" },
            workspace: { workspaceId: "workspace-1" },
            membership: {
              membershipId: "buyer-membership-1",
              roles: ["BUYER"],
              permissions: ["buyer.sales.read", "buyer.order.read"],
            },
          },
        }),
        captureSessionLease: vi.fn(() => lease),
        isSessionLeaseCurrent: vi.fn(() => leaseCurrent()),
      },
    };
  }

  it("masks an already loaded purchase request when the Buyer session lease expires", async () => {
    const leaseCurrent = signal(true);
    const api = {
      getPurchaseRequest: vi.fn().mockReturnValue(of({
        body: request,
        headers: { get: () => null },
      })),
      listPurchaseRequestEvents: vi.fn().mockReturnValue(of([])),
    };
    TestBed.configureTestingModule({
      imports: [BuyerPurchaseRequestDetailPageComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { paramMap: { get: () => request.id } },
            paramMap: of(convertToParamMap({ requestId: request.id })),
          },
        },
        { provide: NexaSalesCommitmentApi, useValue: api },
        sessionProvider(leaseCurrent),
      ],
    });
    const fixture = TestBed.createComponent(BuyerPurchaseRequestDetailPageComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("PR-PRIVATE");
    });
    const loadedState = (fixture.componentInstance as unknown as { state: () => { readonly request: PurchaseRequestDetail | null } }).state();
    expect(loadedState.request?.clientAccountId).toBe("buyer-account-private");

    leaseCurrent.set(false);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain("PR-PRIVATE");
    expect(fixture.nativeElement.textContent).toContain("Your Buyer context changed");
    const maskedState = (fixture.componentInstance as unknown as { state: () => { readonly request: PurchaseRequestDetail | null } }).state();
    expect(maskedState.request).toBeNull();
  });

  it("masks loaded order list data when the Buyer session lease expires", async () => {
    const leaseCurrent = signal(true);
    const api = { listSalesOrders: vi.fn().mockReturnValue(of(orderPage)) };
    TestBed.configureTestingModule({
      imports: [BuyerSalesOrdersPageComponent],
      providers: [provideRouter([]), { provide: NexaSalesCommitmentApi, useValue: api }, sessionProvider(leaseCurrent)],
    });
    const fixture = TestBed.createComponent(BuyerSalesOrdersPageComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("SO-PRIVATE");
    });
    const loadedState = (fixture.componentInstance as unknown as { state: () => { readonly page: SalesOrderPage | null } }).state();
    expect(loadedState.page?.items[0]?.clientAccountId).toBe("buyer-account-private");

    leaseCurrent.set(false);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain("SO-PRIVATE");
    expect(fixture.nativeElement.textContent).toContain("Your Buyer context changed");
    const maskedState = (fixture.componentInstance as unknown as { state: () => { readonly page: SalesOrderPage | null } }).state();
    expect(maskedState.page).toBeNull();
  });

  it("masks an already loaded sales order when the Buyer session lease expires", async () => {
    const leaseCurrent = signal(true);
    const api = { getSalesOrder: vi.fn().mockReturnValue(of({ body: order })) };
    TestBed.configureTestingModule({
      imports: [BuyerSalesOrderDetailPageComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => order.id } } } },
        { provide: NexaSalesCommitmentApi, useValue: api },
        sessionProvider(leaseCurrent),
      ],
    });
    const fixture = TestBed.createComponent(BuyerSalesOrderDetailPageComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("SO-PRIVATE");
    });
    const loadedState = (fixture.componentInstance as unknown as { state: () => { readonly order: SalesOrder | null } }).state();
    expect(loadedState.order?.clientAccountId).toBe("buyer-account-private");

    leaseCurrent.set(false);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain("SO-PRIVATE");
    expect(fixture.nativeElement.textContent).toContain("Your Buyer context changed");
    const maskedState = (fixture.componentInstance as unknown as { state: () => { readonly order: SalesOrder | null } }).state();
    expect(maskedState.order).toBeNull();
  });

  it("links matching deliveries and order documents from an authorized Sales Order detail", async () => {
    const leaseCurrent = signal(true);
    const lease = {
      epoch: 1,
      scope: {
        userId: "buyer-user",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        membershipId: "buyer-membership-1",
        surface: "PORTAL" as const,
      },
    };
    const salesApi = { getSalesOrder: vi.fn().mockReturnValue(of({ body: { ...order, status: "PARTIALLY_FULFILLED" } })) };
    const deliveriesApi = {
      list: vi.fn().mockReturnValue(
        of({
          items: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              salesOrderNumber: "SO-PRIVATE",
              status: "PARTIALLY_DELIVERED",
              destination: "Lima warehouse",
              scheduledAt: "2026-10-20T14:00:00Z",
              dispatchedAt: "2026-10-20T13:00:00Z",
              deliveredAt: null,
              proofOfDeliveryStatus: "CAPTURED",
              updatedAt: "2026-10-20T14:30:00Z",
            },
          ],
          page: 0,
          size: 25,
          total: 1,
        }),
      ),
    };
    const documentsApi = {
      list: vi.fn().mockReturnValue(
        of({
          items: [
            {
              id: "doc-order-1",
              subjectType: "SALES_ORDER",
              subjectId: "order-private-id",
              documentType: "ORDER_SUMMARY",
              format: "PDF",
              status: "GENERATED",
              createdAt: "2026-10-20T10:00:00Z",
            },
            {
              id: "doc-other",
              subjectType: "SALES_ORDER",
              subjectId: "other-order-id",
              documentType: "ORDER_SUMMARY",
              format: "PDF",
              status: "GENERATED",
              createdAt: "2026-10-20T10:00:00Z",
            },
          ],
          page: 0,
          size: 100,
          total: 2,
        }),
      ),
    };
    TestBed.configureTestingModule({
      imports: [BuyerSalesOrderDetailPageComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => order.id } } } },
        { provide: NexaSalesCommitmentApi, useValue: salesApi },
        { provide: NexaBuyerDeliveriesApi, useValue: deliveriesApi },
        { provide: NexaBusinessDocumentsApi, useValue: documentsApi },
        {
          provide: PortalSessionStore,
          useValue: {
            state: signal({
              status: "authenticated",
              session: {
                surface: "PORTAL",
                user: { userId: "buyer-user" },
                tenant: { tenantId: "tenant-1" },
                workspace: { workspaceId: "workspace-1" },
                membership: {
                  membershipId: "buyer-membership-1",
                  roles: ["BUYER"],
                  permissions: ["buyer.order.read", "buyer.tracking.read", "document.read"],
                },
              },
            }),
            captureSessionLease: vi.fn(() => lease),
            isSessionLeaseCurrent: vi.fn(() => leaseCurrent()),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(BuyerSalesOrderDetailPageComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("Track delivery");
      expect(fixture.nativeElement.textContent).toContain("Open document");
    });

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("Partial delivery state");
    expect(text).toContain("ORDER SUMMARY");
    expect(text).toContain("POD: CAPTURED");
    expect(fixture.nativeElement.querySelectorAll('[data-testid="buyer-order-documents-list"] li').length).toBe(1);
  });

  it("shows explicit not-yet-visible and unconfirmed states for order deliveries", async () => {
    const lease = {
      epoch: 1,
      scope: {
        userId: "buyer-user",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        membershipId: "buyer-membership-1",
        surface: "PORTAL" as const,
      },
    };
    const salesApi = { getSalesOrder: vi.fn().mockReturnValue(of({ body: order })) };
    const deliveriesApi = { list: vi.fn().mockReturnValue(throwError(() => new Error("network"))) };
    TestBed.configureTestingModule({
      imports: [BuyerSalesOrderDetailPageComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => order.id } } } },
        { provide: NexaSalesCommitmentApi, useValue: salesApi },
        { provide: NexaBuyerDeliveriesApi, useValue: deliveriesApi },
        {
          provide: PortalSessionStore,
          useValue: {
            state: signal({
              status: "authenticated",
              session: {
                surface: "PORTAL",
                user: { userId: "buyer-user" },
                tenant: { tenantId: "tenant-1" },
                workspace: { workspaceId: "workspace-1" },
                membership: {
                  membershipId: "buyer-membership-1",
                  roles: ["BUYER"],
                  permissions: ["buyer.order.read", "buyer.tracking.read"],
                },
              },
            }),
            captureSessionLease: vi.fn(() => lease),
            isSessionLeaseCurrent: vi.fn(() => true),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(BuyerSalesOrderDetailPageComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("Delivery status for this order could not be confirmed");
    });

    deliveriesApi.list.mockReturnValue(of({ items: [], page: 0, size: 25, total: 0 }));
    const retryBtn = Array.from(
      fixture.nativeElement.querySelectorAll("nexa-button") as NodeListOf<HTMLElement>,
    ).find((button) => button.textContent?.includes("Retry deliveries")) as HTMLElement;
    retryBtn.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("No delivery is visible for this order yet");
    });
  });

  it("handles PARTIAL delivery honesty and merges authorized SALES_ORDER and sealed POD_REPORT documents without duplicates", async () => {
    const lease = {
      epoch: 1,
      scope: {
        userId: "buyer-user",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        membershipId: "buyer-membership-1",
        surface: "PORTAL" as const,
      },
    };
    const salesApi = { getSalesOrder: vi.fn().mockReturnValue(of({ body: { ...order, status: "CONFIRMED" } })) };
    const deliveriesApi = {
      list: vi.fn().mockReturnValue(
        of({
          items: [
            {
              id: "11111111-1111-4111-8111-111111111111",
              salesOrderNumber: "SO-PRIVATE",
              status: "PARTIAL",
              destination: "Lima warehouse",
              scheduledAt: "2026-10-20T14:00:00Z",
              dispatchedAt: "2026-10-20T13:00:00Z",
              deliveredAt: "2026-10-20T15:00:00Z",
              proofOfDeliveryId: "pod-sealed-1",
              proofOfDeliveryStatus: "SEALED",
              updatedAt: "2026-10-20T15:05:00Z",
            },
          ],
          page: 0,
          size: 25,
          total: 1,
        }),
      ),
    };
    const documentsApi = {
      list: vi.fn().mockImplementation((query: { subjectType?: string; subjectId?: string }) => {
        if (query.subjectType === "PROOF_OF_DELIVERY") {
          return of({
            items: [
              {
                id: "doc-pod-1",
                subjectType: "PROOF_OF_DELIVERY",
                subjectId: "pod-sealed-1",
                documentType: "POD_REPORT",
                format: "PDF",
                status: "GENERATED",
                createdAt: "2026-10-20T15:10:00Z",
              },
            ],
            page: 0,
            size: 25,
            total: 1,
          });
        }
        return of({
          items: [
            {
              id: "doc-order-1",
              subjectType: "SALES_ORDER",
              subjectId: "order-private-id",
              documentType: "ORDER_SUMMARY",
              format: "PDF",
              status: "GENERATED",
              createdAt: "2026-10-20T10:00:00Z",
            },
          ],
          page: 0,
          size: 100,
          total: 1,
        });
      }),
    };

    TestBed.configureTestingModule({
      imports: [BuyerSalesOrderDetailPageComponent],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { paramMap: { get: () => order.id } } } },
        { provide: NexaSalesCommitmentApi, useValue: salesApi },
        { provide: NexaBuyerDeliveriesApi, useValue: deliveriesApi },
        { provide: NexaBusinessDocumentsApi, useValue: documentsApi },
        {
          provide: PortalSessionStore,
          useValue: {
            state: signal({
              status: "authenticated",
              session: {
                surface: "PORTAL",
                user: { userId: "buyer-user" },
                tenant: { tenantId: "tenant-1" },
                workspace: { workspaceId: "workspace-1" },
                membership: {
                  membershipId: "buyer-membership-1",
                  roles: ["BUYER"],
                  permissions: ["buyer.order.read", "buyer.tracking.read", "document.read"],
                },
              },
            }),
            captureSessionLease: vi.fn(() => lease),
            isSessionLeaseCurrent: vi.fn(() => true),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(BuyerSalesOrderDetailPageComponent);
    fixture.detectChanges();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelectorAll('[data-testid="buyer-order-documents-list"] li').length,
      ).toBe(2);
    });

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("Partial delivery state: this order is not completed yet");
    expect(text).toContain("ORDER SUMMARY");
    expect(text).toContain("POD REPORT");
    expect(fixture.nativeElement.querySelector('a[href="/documents/doc-pod-1"]')).toBeTruthy();

    const component = fixture.componentInstance as unknown as {
      statusTone: (status: string) => string;
    };
    expect(component.statusTone("COMPLETED")).toBe("success");
    expect(component.statusTone("PARTIAL")).toBe("warning");
    expect(component.statusTone("PARTIALLY_DELIVERED")).toBe("warning");
  });
});
