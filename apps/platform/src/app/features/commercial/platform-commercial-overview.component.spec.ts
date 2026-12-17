import { provideZonelessChangeDetection, signal, type WritableSignal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { defer, of, Subject, throwError } from "rxjs";
import {
  NEXA_API_HTTP_CONFIGURATION,
  NexaAuditViewerApi,
  NexaBusinessDocumentsApi,
  NexaCreditAccountConfigurationApi,
  NexaNotificationsApi,
  NexaOperationalExceptionsApi,
  NexaPlatformClientAccountsApi,
  NexaSalesCommitmentApi,
  type SessionResponse,
} from "@nexa/api";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
  type PlatformSessionState,
} from "../../contexts/tenant-access-governance/application/public-api";
import { PlatformCommercialOverviewComponent } from "./platform-commercial-overview.component";

function buildSession(
  roles: readonly string[],
  permissions: readonly string[],
): SessionResponse {
  return {
    surface: "PLATFORM",
    user: { userId: "user-1", displayName: "Test User" },
    tenant: { tenantId: "tenant-1", tenantName: "Tenant A", tenantSlug: "tenant-a" },
    workspace: { workspaceId: "ws-1", workspaceName: "Main", workspaceSlug: "main" },
    membership: {
      membershipId: "mem-1",
      roles,
      permissions,
    },
  };
}

describe("PlatformCommercialOverviewComponent", () => {
  const lease: PlatformSessionLease = {
    epoch: 1,
    scope: {
      userId: "user-1",
      tenantId: "tenant-1",
      workspaceId: "ws-1",
      membershipId: "mem-1",
      surface: "PLATFORM",
    },
  };

  let sessionState: WritableSignal<PlatformSessionState>;
  let isSessionLeaseCurrent: ReturnType<typeof vi.fn>;
  let clientsList: ReturnType<typeof vi.fn>;
  let listPurchaseRequests: ReturnType<typeof vi.fn>;
  let purchaseRequestSubscriptions: number;
  let listSalesOrders: ReturnType<typeof vi.fn>;
  let listDocuments: ReturnType<typeof vi.fn>;
  let listCreditAccounts: ReturnType<typeof vi.fn>;
  let listExceptions: ReturnType<typeof vi.fn>;
  let listNotifications: ReturnType<typeof vi.fn>;
  let listAuditLogs: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    sessionState = signal<PlatformSessionState>({ status: "idle" });
    isSessionLeaseCurrent = vi.fn(() => true);
    clientsList = vi.fn(() =>
      of({
        items: [
          {
            id: "acc-1",
            code: "CL-01",
            businessName: "Distribuidora Norte SAC",
            commercialName: "Norte Fresh",
            segment: "HORECA",
            status: "ACTIVE",
            buyerMembershipId: "buyer-1",
            version: 1,
          },
        ],
        page: 0,
        size: 25,
        total: 4,
      }),
    );
    purchaseRequestSubscriptions = 0;
    listPurchaseRequests = vi.fn(() => defer(() => {
      purchaseRequestSubscriptions += 1;
      return of({
        items: [
          {
            id: "pr-1",
            code: "PR-2026-001",
            clientAccountId: "acc-1",
            status: "SUBMITTED",
            priority: "HIGH",
            requestedDeliveryDate: "2026-12-05",
            lineCount: 3,
            version: 1,
          },
        ],
        page: 0,
        size: 6,
        total: 2,
      });
    }));
    listSalesOrders = vi.fn(() =>
      of({
        items: [
          {
            id: "so-1",
            number: "SO-2026-010",
            tenantId: "tenant-1",
            workspaceId: "ws-1",
            clientAccountId: "acc-1",
            createdByMembershipId: "mem-1",
            buyerMembershipId: "buyer-1",
            sourcePurchaseRequestId: "pr-1",
            priority: "NORMAL",
            requestedDeliveryDate: "2026-12-06",
            deliverySnapshot: null,
            paymentOption: "CREDIT",
            notes: null,
            currency: "PEN",
            total: 1250.5,
            status: "IN_FULFILLMENT",
            createdAt: "2026-12-02T10:00:00Z",
            updatedAt: "2026-12-02T10:00:00Z",
            confirmedAt: "2026-12-02T10:00:00Z",
            rejectedAt: null,
            cancelledAt: null,
            rejectionReason: null,
            version: 1,
            lines: [],
            originType: "PURCHASE_REQUEST",
            commercialCommitmentId: null,
          },
        ],
        page: 0,
        size: 6,
        total: 3,
      }),
    );
    listDocuments = vi.fn(() =>
      of({
        items: [
          {
            id: "doc-1",
            clientAccountId: "acc-1",
            subjectType: "SALES_ORDER",
            subjectId: "so-1",
            documentType: "ORDER_SUMMARY",
            documentNumber: "OS-001",
            version: 1,
            status: "GENERATED",
            format: "PDF",
            storageObjectKey: "k",
            checksumSha256: null,
            contentType: "application/pdf",
            byteSize: 1024,
            generatedAt: "2026-12-02T11:00:00Z",
            failureCode: null,
            failureDetail: null,
            createdAt: "2026-12-02T11:00:00Z",
            updatedAt: "2026-12-02T11:00:00Z",
            replacementOfDocumentId: null,
          },
        ],
        page: 0,
        size: 6,
        total: 5,
      }),
    );
    listCreditAccounts = vi.fn(() =>
      of({
        items: [{ id: "acc-1", commercialName: "Norte Fresh", status: "ACTIVE" }],
        page: 0,
        size: 5,
        total: 1,
      }),
    );
    listExceptions = vi.fn(() =>
      of({
        asOf: "2026-12-02T12:00:00Z",
        exceptions: [
          {
            id: "exc-1",
            deliveryId: "del-1",
            deliveryVersion: 1,
            sourceKind: "INCIDENT",
            sourceIncidentId: null,
            affectedObjectType: "DELIVERY",
            affectedObjectId: "del-1",
            type: "TEMPERATURE_EXCURSION",
            severity: "HIGH",
            status: "OPEN",
            reason: "Puerta abierta en ruta",
            description: null,
            place: "Lima",
            resolution: null,
            outcome: null,
            reportedByMembershipId: null,
            occurredAt: null,
            reportedAt: null,
            responsibleMembershipId: null,
            claimedAt: null,
            underReviewByMembershipId: null,
            underReviewAt: null,
            coordinationOwnerMembershipId: null,
            coordinationClaimedAt: null,
            evidenceObjectIds: [],
          },
        ],
      }),
    );
    listNotifications = vi.fn(() =>
      of({
        unreadCount: 1,
        limit: 20,
        items: [
          {
            id: "notif-1",
            category: "ORDER_CONFIRMED",
            title: "Pedido confirmado",
            message: "SO-2026-010 ingresó a preparación.",
            deepLink: "/sales/orders/so-1",
            subjectType: "SALES_ORDER",
            subjectId: "so-1",
            createdAt: "2026-12-02T12:15:00Z",
            readAt: null,
          },
        ],
      }),
    );
    listAuditLogs = vi.fn(() =>
      of({
        limit: 10,
        items: [
          {
            id: "audit-1",
            tenantId: "tenant-1",
            workspaceId: "ws-1",
            actorMembershipId: "11111111-2222-3333-4444-555555555555",
            actorWorkArea: "PLATFORM",
            eventType: "SALES_ORDER_CONFIRMED",
            subjectType: "SALES_ORDER",
            subjectId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
            correlationId: "corr-secret-999",
            occurredAt: "2026-12-02T12:30:00Z",
            metadata: { internalToken: "secret-meta-value" },
          },
        ],
      }),
    );

    await TestBed.configureTestingModule({
      imports: [PlatformCommercialOverviewComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: NEXA_API_HTTP_CONFIGURATION,
          useValue: { apiBaseUrl: "http://test.local/api/v1" },
        },
        {
          provide: PlatformSessionStore,
          useValue: {
            state: sessionState,
            captureSessionLease: vi.fn(() => lease),
            isSessionLeaseCurrent,
          },
        },
        { provide: NexaPlatformClientAccountsApi, useValue: { list: clientsList } },
        {
          provide: NexaSalesCommitmentApi,
          useValue: { listPurchaseRequests, listSalesOrders },
        },
        { provide: NexaBusinessDocumentsApi, useValue: { list: listDocuments } },
        {
          provide: NexaCreditAccountConfigurationApi,
          useValue: { listCustomerAccounts: listCreditAccounts },
        },
        { provide: NexaOperationalExceptionsApi, useValue: { list: listExceptions } },
        { provide: NexaNotificationsApi, useValue: { list: listNotifications } },
        { provide: NexaAuditViewerApi, useValue: { list: listAuditLogs } },
      ],
    }).compileComponents();
  });

  it("renders the full Vue-equivalent commercial dashboard for Sales using real portfolio endpoints", () => {
    sessionState.set({
      status: "authenticated",
      session: buildSession(
        ["SALES"],
        [
          "sales.purchase_request.read",
          "sales.order.read",
          "client.read",
          "document.read",
          "client.credit.configuration.manage",
          "notification.read",
        ],
      ),
    });

    const fixture = TestBed.createComponent(PlatformCommercialOverviewComponent);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain("Tu cartera comercial");
    expect(text).toContain("Solicitudes por revisar");
    expect(text).toContain("Pedidos en preparación");
    expect(text).toContain("Documentos comerciales");
    expect(text).toContain("Cuentas de clientes");
    expect(text).toContain("PR-2026-001");
    expect(text).toContain("Norte Fresh");
    expect(text).toContain("Pedido confirmado");
    expect(
      fixture.nativeElement.querySelectorAll(".commercial-kpi-card"),
    ).toHaveLength(4);
    expect(
      fixture.nativeElement.querySelector('[data-testid="missing-contract-credit-requests"]'),
    ).not.toBeNull();
    expect(text).not.toContain("credit-requests");
    expect(
      fixture.nativeElement.querySelector('[data-testid="missing-contract-activity-log"]'),
    ).toBeNull();
    expect(text).not.toContain("audit-logs");
    expect(
      fixture.nativeElement.querySelector('[data-testid="commercial-audit-panel"]'),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelectorAll('[data-testid="commercial-quick-actions"] a').length,
    ).toBeLessThanOrEqual(4);
    expect(listAuditLogs).not.toHaveBeenCalled();
    expect(listExceptions).not.toHaveBeenCalled();
    expect(purchaseRequestSubscriptions).toBe(1);
  });

  it("renders supervised BOM orders without querying the unused purchase request preview", () => {
    sessionState.set({
      status: "authenticated",
      session: buildSession(
        ["BUSINESS_OPERATIONS_MANAGER"],
        [
          "sales.order.supervised.read",
          "sales.purchase_request.supervised.read",
          "client.credit.configuration.manage",
          "delivery.exception.read",
          "notification.read",
        ],
      ),
    });

    const fixture = TestBed.createComponent(PlatformCommercialOverviewComponent);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain("Supervisión comercial");
    expect(text).toContain("Pedidos supervisados");
    expect(text).toContain("Cuentas supervisadas");
    expect(text).toContain("Incidencias operativas");
    expect(text).toContain("SO-2026-010");
    expect(text).toContain("Puerta abierta en ruta");
    expect(listPurchaseRequests).not.toHaveBeenCalled();
    expect(listDocuments).not.toHaveBeenCalled();
    expect(listAuditLogs).not.toHaveBeenCalled();
    expect(text).not.toContain("audit-logs");
    expect(text).not.toContain("document.read");
    expect(clientsList).toHaveBeenCalledOnce();
    expect(listSalesOrders).toHaveBeenCalledOnce();
    expect(listExceptions).toHaveBeenCalledOnce();
  });

  it("renders an explicit empty-workspace banner for Company Owner when all server counts are zero", () => {
    clientsList.mockReturnValue(of({ items: [], page: 0, size: 25, total: 0 }));
    listPurchaseRequests.mockReturnValue(of({ items: [], page: 0, size: 6, total: 0 }));
    listSalesOrders.mockReturnValue(of({ items: [], page: 0, size: 6, total: 0 }));
    listDocuments.mockReturnValue(of({ items: [], page: 0, size: 6, total: 0 }));
    listCreditAccounts.mockReturnValue(of({ items: [], page: 0, size: 5, total: 0 }));
    listNotifications.mockReturnValue(of({ unreadCount: 0, limit: 20, items: [] }));

    sessionState.set({
      status: "authenticated",
      session: buildSession(
        ["COMPANY_OWNER"],
        [
          "sales.purchase_request.read",
          "sales.order.read",
          "client.read",
          "document.read",
          "client.credit.configuration.manage",
          "tenant.member.read",
          "notification.read",
        ],
      ),
    });

    const fixture = TestBed.createComponent(PlatformCommercialOverviewComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      "Actividad comercial de la empresa",
    );
    expect(
      fixture.nativeElement.querySelector('[data-testid="commercial-empty-workspace"]'),
    ).not.toBeNull();
  });

  it("keeps the submitted count while showing a failure for the recent request preview", () => {
    listPurchaseRequests
      .mockReturnValueOnce(of({ items: [], page: 0, size: 6, total: 0 }))
      .mockReturnValueOnce(throwError(() => new Error("Network unavailable")));
    sessionState.set({
      status: "authenticated",
      session: buildSession(["SALES"], ["sales.purchase_request.read"]),
    });

    const fixture = TestBed.createComponent(PlatformCommercialOverviewComponent);
    fixture.detectChanges();

    expect(listPurchaseRequests.mock.calls).toEqual([
      [{ status: "SUBMITTED", page: 0, size: 6 }],
      [{ page: 0, size: 6 }],
    ]);
    expect(fixture.nativeElement.textContent).toContain("0 solicitudes por revisar");
    expect(fixture.nativeElement.textContent).toContain("No se pudo consultar la bandeja prioritaria");
    expect(fixture.nativeElement.querySelector('[data-testid="commercial-empty-workspace"]')).toBeNull();
  });

  it("does not present failed commercial indicators as zero", () => {
    listPurchaseRequests.mockReturnValue(throwError(() => new Error("Network unavailable")));
    sessionState.set({
      status: "authenticated",
      session: buildSession(["SALES"], ["sales.purchase_request.read"]),
    });

    const fixture = TestBed.createComponent(PlatformCommercialOverviewComponent);
    fixture.detectChanges();

    expect(listPurchaseRequests).toHaveBeenCalledOnce();
    expect(fixture.nativeElement.textContent).not.toContain("0 solicitudes por revisar");
    expect(fixture.nativeElement.querySelector('[data-testid="commercial-error-state"]')).not.toBeNull();
  });

  it("discards stale responses when the session lease changes mid-flight", () => {
    const pendingClients = new Subject<{ items: []; page: number; size: number; total: number }>();
    clientsList.mockReturnValue(pendingClients.asObservable());

    sessionState.set({
      status: "authenticated",
      session: buildSession(["SALES"], ["client.read"]),
    });

    const fixture = TestBed.createComponent(PlatformCommercialOverviewComponent);
    fixture.detectChanges();

    isSessionLeaseCurrent.mockReturnValue(false);
    pendingClients.next({ items: [], page: 0, size: 25, total: 99 });
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).not.toContain("99");
  });

  it("does not render for Tenant Admin", () => {
    sessionState.set({
      status: "authenticated",
      session: buildSession(["TENANT_ADMIN"], ["tenant.workspace.manage"]),
    });

    const fixture = TestBed.createComponent(PlatformCommercialOverviewComponent);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector(".commercial-overview")).toBeNull();
    expect(listAuditLogs).not.toHaveBeenCalled();
  });

  it("loads audit logs only for Company Owner with tenant.audit.read and renders safe labels without raw metadata", () => {
    sessionState.set({
      status: "authenticated",
      session: buildSession(
        ["COMPANY_OWNER"],
        [
          "sales.purchase_request.read",
          "sales.order.read",
          "client.read",
          "notification.read",
          "tenant.audit.read",
        ],
      ),
    });

    const fixture = TestBed.createComponent(PlatformCommercialOverviewComponent);
    fixture.detectChanges();

    expect(listAuditLogs).toHaveBeenCalledOnce();
    expect(listAuditLogs).toHaveBeenCalledWith(10);
    const auditPanel = fixture.nativeElement.querySelector(
      '[data-testid="commercial-audit-panel"]',
    ) as HTMLElement | null;
    expect(auditPanel).not.toBeNull();
    expect(auditPanel?.textContent).toContain("Auditoría de la empresa");
    expect(auditPanel?.textContent).toContain("Pedido de venta confirmado");
    expect(auditPanel?.textContent).toContain("Plataforma · Pedido de venta");
    expect(auditPanel?.textContent).not.toContain("secret-meta-value");
    expect(auditPanel?.textContent).not.toContain("corr-secret-999");
    expect(auditPanel?.textContent).not.toContain("11111111-2222-3333-4444-555555555555");
    expect(auditPanel?.textContent).not.toContain("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(auditPanel?.textContent).not.toContain("SALES_ORDER_CONFIRMED");
  });

  it("does not call audit-logs for Company Owner without tenant.audit.read", () => {
    sessionState.set({
      status: "authenticated",
      session: buildSession(
        ["COMPANY_OWNER"],
        ["sales.purchase_request.read", "client.read", "notification.read"],
      ),
    });

    const fixture = TestBed.createComponent(PlatformCommercialOverviewComponent);
    fixture.detectChanges();

    expect(listAuditLogs).not.toHaveBeenCalled();
    expect(
      fixture.nativeElement.querySelector('[data-testid="commercial-audit-panel"]'),
    ).toBeNull();
  });

  it("handles empty audit state and retries cleanly when audit-logs fails", () => {
    listAuditLogs
      .mockReturnValueOnce(throwError(() => new Error("network")))
      .mockReturnValueOnce(of({ limit: 10, items: [] }));

    sessionState.set({
      status: "authenticated",
      session: buildSession(
        ["COMPANY_OWNER"],
        ["sales.purchase_request.read", "client.read", "tenant.audit.read"],
      ),
    });

    const fixture = TestBed.createComponent(PlatformCommercialOverviewComponent);
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[data-testid="commercial-audit-error"]'),
    ).not.toBeNull();
    const retryBtn = fixture.nativeElement.querySelector(
      '[data-testid="commercial-audit-retry"] button',
    ) as HTMLButtonElement;
    expect(retryBtn.textContent).toContain("Reintentar");

    retryBtn.click();
    fixture.detectChanges();

    expect(listAuditLogs).toHaveBeenCalledTimes(2);
    expect(
      fixture.nativeElement.querySelector('[data-testid="commercial-audit-empty"]'),
    ).not.toBeNull();
  });
});
