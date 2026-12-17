import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  computed,
  effect,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import {
  NEXA_API_HTTP_CONFIGURATION,
  NexaAuditViewerApi,
  NexaBusinessDocumentsApi,
  NexaCreditAccountConfigurationApi,
  NexaNotificationsApi,
  NexaOperationalExceptionsApi,
  NexaPlatformClientAccountsApi,
  NexaSalesCommitmentApi,
  type AuditPageResponse,
  type BusinessDocumentPageResponse,
  type ClientAccountPage,
  type CreditConfigurationCustomerAccountPage,
  type NotificationPageResponse,
  type OperationalExceptionSnapshot,
  type PurchaseRequestPage,
  type SalesOrderPage,
  type SessionResponse,
} from "@nexa/api";
import { NexaButton, NexaLoadingSkeleton } from "nexa-ui";
import { catchError, forkJoin, map, Observable, of, switchMap } from "rxjs";
import {
  canAccessPlatformFeature,
  PLATFORM_ACCESS_RULES,
} from "../../core/platform-access-policy";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
} from "../../contexts/tenant-access-governance/application/public-api";
import {
  commercialScopeCopy,
  resolveCommercialRoleScope,
  toAuditRow,
  toCreditAccountRow,
  toDocumentRow,
  toExceptionRow,
  toNotificationRow,
  toPurchaseRequestPriorityRow,
  toSalesOrderPriorityRow,
  type CommercialAuditRow,
  type CommercialCreditAccountRow,
  type CommercialDocumentRow,
  type CommercialExceptionRow,
  type CommercialKpiCard,
  type CommercialNotificationRow,
  type CommercialPriorityRow,
  type CommercialQuickAction,
  type CommercialRoleScope,
} from "./platform-commercial-overview.models";

interface CommercialDashboardSnapshot {
  readonly scope: CommercialRoleScope;
  readonly kpis: readonly CommercialKpiCard[];
  readonly bannerTitle: string;
  readonly bannerAction: CommercialQuickAction | null;
  readonly headerActions: readonly CommercialQuickAction[];
  readonly priorityHeading: string;
  readonly prioritySubtitle: string;
  readonly priorityViewAllRoute: string | null;
  readonly priorityMode: "purchase-requests" | "sales-orders" | "none";
  readonly priorityRows: readonly CommercialPriorityRow[];
  readonly priorityUnavailable: boolean;
  readonly secondaryKind: "documents" | "exceptions" | "none";
  readonly documents: readonly CommercialDocumentRow[];
  readonly documentsUnavailable: boolean;
  readonly exceptions: readonly CommercialExceptionRow[];
  readonly exceptionsUnavailable: boolean;
  readonly creditAccounts: readonly CommercialCreditAccountRow[];
  readonly creditAllowed: boolean;
  readonly creditUnavailable: boolean;
  readonly quickActions: readonly CommercialQuickAction[];
  readonly notifications: readonly CommercialNotificationRow[];
  readonly notificationsAllowed: boolean;
  readonly notificationsUnavailable: boolean;
  readonly auditEvents: readonly CommercialAuditRow[];
  readonly auditAllowed: boolean;
  readonly auditUnavailable: boolean;
  readonly primaryFailed: boolean;
  readonly emptyWorkspace: boolean;
}

interface PurchaseRequestOverview {
  readonly submitted: PurchaseRequestPage | null;
  readonly preview: PurchaseRequestPage | null;
}

@Component({
  selector: "platform-commercial-overview",
  standalone: true,
  imports: [RouterLink, NexaButton, NexaLoadingSkeleton],
  templateUrl: "./platform-commercial-overview.component.html",
  styleUrl: "./platform-commercial-overview.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformCommercialOverviewComponent {
  private readonly sessions = inject(PlatformSessionStore);
  private readonly clients = inject(NexaPlatformClientAccountsApi);
  private readonly sales = inject(NexaSalesCommitmentApi);
  private readonly injector = inject(Injector);
  private readonly hasHttpConfig = Boolean(inject(NEXA_API_HTTP_CONFIGURATION, { optional: true }));
  private readonly documentsApi = this.hasHttpConfig
    ? this.injector.get(NexaBusinessDocumentsApi, null, { optional: true })
    : null;
  private readonly creditApi = this.hasHttpConfig
    ? this.injector.get(NexaCreditAccountConfigurationApi, null, { optional: true })
    : null;
  private readonly exceptionsApi = this.hasHttpConfig
    ? this.injector.get(NexaOperationalExceptionsApi, null, { optional: true })
    : null;
  private readonly notificationsApi = this.hasHttpConfig
    ? this.injector.get(NexaNotificationsApi, null, { optional: true })
    : null;
  private readonly auditApi = this.hasHttpConfig
    ? this.injector.get(NexaAuditViewerApi, null, { optional: true })
    : null;
  private readonly destroyRef = inject(DestroyRef);

  private requestVersion = 0;
  private activeLease = signal<PlatformSessionLease | null>(null);
  private readonly reloadTick = signal(0);

  protected readonly loading = signal(false);
  protected readonly snapshot = signal<CommercialDashboardSnapshot | null>(null);

  protected readonly session = computed(() => {
    const state = this.sessions.state();
    return state.status === "authenticated" ? state.session : null;
  });

  protected readonly scope = computed<CommercialRoleScope | null>(() => {
    const roles = this.session()?.membership?.roles ?? [];
    return resolveCommercialRoleScope(roles);
  });

  protected readonly copy = computed(() => {
    const scope = this.scope();
    return scope ? commercialScopeCopy(scope) : null;
  });

  protected readonly heading = computed(() => this.copy()?.title ?? "");

  protected readonly leaseValid = computed(() => {
    const lease = this.activeLease();
    return !lease || this.sessions.isSessionLeaseCurrent(lease);
  });

  constructor() {
    effect((onCleanup) => {
      this.reloadTick();
      const session = this.session();
      const scope = this.scope();
      const lease = this.sessions.captureSessionLease();

      this.snapshot.set(null);
      this.loading.set(false);
      this.activeLease.set(lease);

      if (!session || !scope || !lease) return;

      const canClients = canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.clients);
      const canRequests = canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.purchaseRequests);
      const showRequestOverview = canRequests && scope !== "bom";
      const canOrders = canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.salesOrders);
      const canDocuments =
        Boolean(this.documentsApi) &&
        canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.documents);
      const canCredit =
        Boolean(this.creditApi) &&
        canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.creditConfiguration);
      const canExceptions =
        Boolean(this.exceptionsApi) &&
        canAccessPlatformFeature(session, PLATFORM_ACCESS_RULES.operationalExceptions);
      const permissions = session.membership?.permissions ?? [];
      const canNotifications =
        Boolean(this.notificationsApi) && permissions.includes("notification.read");
      const canAudit =
        Boolean(this.auditApi) &&
        scope === "owner" &&
        permissions.includes("tenant.audit.read");

      if (
        !canClients && !canRequests && !canOrders && !canDocuments &&
        !canCredit && !canExceptions && !canNotifications && !canAudit
      ) {
        return;
      }

      const version = ++this.requestVersion;
      this.loading.set(true);

      const clients$: Observable<ClientAccountPage | null> = canClients
        ? this.clients.list("", 0).pipe(catchError(() => of(null)))
        : of(null);

      const requests$: Observable<PurchaseRequestOverview> = showRequestOverview
        ? this.loadPurchaseRequestOverview()
        : of({ submitted: null, preview: null });

      const inFulfillmentOrders$: Observable<SalesOrderPage | null> =
        canOrders && scope !== "bom"
          ? this.sales
              .listSalesOrders({ status: "IN_FULFILLMENT", page: 0, size: 1 })
              .pipe(catchError(() => of(null)))
          : of(null);

      const recentOrders$: Observable<SalesOrderPage | null> =
        canOrders && (scope === "bom" || !canRequests)
          ? this.sales
              .listSalesOrders({ page: 0, size: 6 })
              .pipe(catchError(() => of(null)))
          : of(null);

      const documents$: Observable<BusinessDocumentPageResponse | null> =
        canDocuments && this.documentsApi
          ? this.documentsApi.list({ page: 0, size: 6 }).pipe(catchError(() => of(null)))
          : of(null);

      const creditAccounts$: Observable<CreditConfigurationCustomerAccountPage | null> =
        canCredit && this.creditApi
          ? this.creditApi
              .listCustomerAccounts("", "", 0, 5)
              .pipe(catchError(() => of(null)))
          : of(null);

      const exceptions$: Observable<OperationalExceptionSnapshot | null> =
        canExceptions && this.exceptionsApi
          ? this.exceptionsApi.list().pipe(catchError(() => of(null)))
          : of(null);

      const notifications$: Observable<NotificationPageResponse | null> =
        canNotifications && this.notificationsApi
          ? this.notificationsApi.list(false).pipe(catchError(() => of(null)))
          : of(null);

      const auditLogs$: Observable<AuditPageResponse | null> =
        canAudit && this.auditApi
          ? this.auditApi.list(10).pipe(catchError(() => of(null)))
          : of(null);

      const subscription = forkJoin({
        clients: clients$,
        requests: requests$,
        inFulfillmentOrders: inFulfillmentOrders$,
        recentOrders: recentOrders$,
        documents: documents$,
        creditAccounts: creditAccounts$,
        exceptions: exceptions$,
        notifications: notifications$,
        auditLogs: auditLogs$,
      })
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe((results) => {
          if (version !== this.requestVersion || !this.sessions.isSessionLeaseCurrent(lease)) {
            return;
          }
          this.snapshot.set(
            this.buildSnapshot(session, scope, {
              ...results,
              submittedRequests: results.requests.submitted,
              previewRequests: results.requests.preview,
              canClients,
              canRequests,
              canOrders,
              canDocuments,
              canCredit,
              canExceptions,
              canNotifications,
              canAudit,
            }),
          );
          this.loading.set(false);
        });

      onCleanup(() => subscription.unsubscribe());
    });
  }

  protected refresh(): void {
    this.reloadTick.update((count) => count + 1);
  }

  private loadPurchaseRequestOverview(): Observable<PurchaseRequestOverview> {
    return this.sales.listPurchaseRequests({ status: "SUBMITTED", page: 0, size: 6 }).pipe(
      switchMap((submitted) => {
        if (submitted.total > 0 || submitted.items.length > 0) {
          return of({ submitted, preview: submitted });
        }
        return this.sales.listPurchaseRequests({ page: 0, size: 6 }).pipe(
          map((preview) => ({ submitted, preview })),
          catchError(() => of({ submitted, preview: null })),
        );
      }),
      catchError(() => of({ submitted: null, preview: null })),
    );
  }

  private buildSnapshot(
    session: SessionResponse,
    scope: CommercialRoleScope,
    data: {
      readonly clients: ClientAccountPage | null;
      readonly submittedRequests: PurchaseRequestPage | null;
      readonly previewRequests: PurchaseRequestPage | null;
      readonly inFulfillmentOrders: SalesOrderPage | null;
      readonly recentOrders: SalesOrderPage | null;
      readonly documents: BusinessDocumentPageResponse | null;
      readonly creditAccounts: CreditConfigurationCustomerAccountPage | null;
      readonly exceptions: OperationalExceptionSnapshot | null;
      readonly notifications: NotificationPageResponse | null;
      readonly auditLogs: AuditPageResponse | null;
      readonly canClients: boolean;
      readonly canRequests: boolean;
      readonly canOrders: boolean;
      readonly canDocuments: boolean;
      readonly canCredit: boolean;
      readonly canExceptions: boolean;
      readonly canNotifications: boolean;
      readonly canAudit: boolean;
    },
  ): CommercialDashboardSnapshot {
    const accountNames = new Map<string, string>();
    for (const account of data.clients?.items ?? []) {
      accountNames.set(account.id, account.commercialName || account.businessName);
    }

    const kpis: CommercialKpiCard[] = [];
    if (scope === "bom") {
      if (data.canOrders) {
        kpis.push({
          id: "supervised-orders",
          label: "Pedidos supervisados",
          subtitle: "Órdenes de vendedores supervisados",
          icon: "pi-file-edit",
          tone: "info",
          route: "/sales/orders",
          count: data.recentOrders?.total ?? null,
        });
      }
      if (data.canClients) {
        kpis.push({
          id: "supervised-clients",
          label: "Cuentas supervisadas",
          subtitle: "Cartera comercial bajo supervisión",
          icon: "pi-users",
          tone: "cold",
          route: "/clients",
          count: data.clients?.total ?? null,
        });
      }
      if (data.canCredit) {
        kpis.push({
          id: "credit-accounts",
          label: "Crédito configurable",
          subtitle: "Cuentas habilitadas para límite",
          icon: "pi-sliders-h",
          tone: "warning",
          route: "/credit-configuration",
          count: data.creditAccounts?.total ?? null,
        });
      }
      if (data.canExceptions) {
        const exceptionCount = data.exceptions?.exceptions?.length ?? null;
        kpis.push({
          id: "operational-exceptions",
          label: "Incidencias operativas",
          subtitle: "Excepciones de entrega por coordinar",
          icon: "pi-exclamation-triangle",
          tone: exceptionCount !== null && exceptionCount > 0 ? "danger" : "success",
          route: "/operations/exceptions",
          count: exceptionCount,
        });
      }
    } else {
      if (data.canRequests) {
        kpis.push({
          id: "purchase-requests",
          label: "Solicitudes por revisar",
          subtitle: "Solicitudes enviadas por compradores",
          icon: "pi-inbox",
          tone: "info",
          route: "/sales/purchase-requests",
          queryParams: { status: "SUBMITTED" },
          count: data.submittedRequests?.total ?? null,
        });
      }
      if (data.canOrders) {
        kpis.push({
          id: "sales-orders",
          label: "Pedidos en preparación",
          subtitle: "Órdenes activas en cumplimiento",
          icon: "pi-box",
          tone: "warning",
          route: "/sales/orders",
          queryParams: { status: "IN_FULFILLMENT" },
          count: data.inFulfillmentOrders?.total ?? null,
        });
      }
      if (data.canDocuments) {
        kpis.push({
          id: "documents",
          label: "Documentos comerciales",
          subtitle: "Emitidos y en seguimiento documental",
          icon: "pi-file",
          tone: "cold",
          route: "/documents",
          count: data.documents?.total ?? null,
        });
      }
      if (data.canClients) {
        kpis.push({
          id: "clients",
          label: "Cuentas de clientes",
          subtitle:
            scope === "owner"
              ? "Cartera comercial de la empresa"
              : "Cuentas asignadas a tu cartera",
          icon: "pi-users",
          tone: "success",
          route: "/clients",
          count: data.clients?.total ?? null,
        });
      }
    }

    const priorityMode: CommercialDashboardSnapshot["priorityMode"] =
      scope === "bom"
        ? data.canOrders
          ? "sales-orders"
          : "none"
        : data.canRequests
          ? "purchase-requests"
          : data.canOrders
            ? "sales-orders"
            : "none";

    const priorityRows: readonly CommercialPriorityRow[] =
      priorityMode === "purchase-requests"
        ? (data.previewRequests?.items ?? [])
            .slice(0, 6)
            .map((item) => toPurchaseRequestPriorityRow(item, accountNames))
        : priorityMode === "sales-orders"
          ? (data.recentOrders?.items ?? [])
              .slice(0, 6)
              .map((item) => toSalesOrderPriorityRow(item, accountNames))
          : [];

    const priorityUnavailable =
      (priorityMode === "purchase-requests" && data.previewRequests === null) ||
      (priorityMode === "sales-orders" && data.recentOrders === null);

    const secondaryKind: CommercialDashboardSnapshot["secondaryKind"] =
      data.canDocuments ? "documents" : data.canExceptions ? "exceptions" : "none";

    const documents = (data.documents?.items ?? [])
      .slice(0, 6)
      .map((item) => toDocumentRow(item, accountNames));

    const exceptions = (data.exceptions?.exceptions ?? [])
      .slice(0, 5)
      .map(toExceptionRow);

    const creditAccounts = (data.creditAccounts?.items ?? [])
      .slice(0, 5)
      .map(toCreditAccountRow);

    const notifications = (data.notifications?.items ?? [])
      .slice(0, 6)
      .map(toNotificationRow);

    const auditEvents = (data.auditLogs?.items ?? [])
      .slice(0, 8)
      .map(toAuditRow);

    const headerActions = this.buildHeaderActions(scope, data);
    const quickActions = this.buildQuickActions(session);
    const bannerAction = this.buildBannerAction(scope, data);
    const bannerTitle = this.buildBannerTitle(scope, data);

    const enabledPrimaryChecks: boolean[] = [];
    if (data.canClients) enabledPrimaryChecks.push(data.clients !== null);
    if (data.canRequests && scope !== "bom") enabledPrimaryChecks.push(data.submittedRequests !== null);
    if (data.canOrders) {
      enabledPrimaryChecks.push(
        scope === "bom" || !data.canRequests
          ? data.recentOrders !== null
          : data.inFulfillmentOrders !== null,
      );
    }
    if (data.canDocuments) enabledPrimaryChecks.push(data.documents !== null);
    if (data.canCredit) enabledPrimaryChecks.push(data.creditAccounts !== null);
    if (data.canExceptions) enabledPrimaryChecks.push(data.exceptions !== null);

    const primaryFailed =
      enabledPrimaryChecks.length > 0 && enabledPrimaryChecks.every((ok) => !ok);

    const knownCounts = kpis
      .map((card) => card.count)
      .filter((value): value is number => value !== null);
    const emptyWorkspace =
      !priorityUnavailable &&
      enabledPrimaryChecks.every(Boolean) &&
      knownCounts.length > 0 &&
      knownCounts.every((value) => value === 0) &&
      priorityRows.length === 0 &&
      documents.length === 0 &&
      exceptions.length === 0;

    return {
      scope,
      kpis,
      bannerTitle,
      bannerAction,
      headerActions,
      priorityHeading:
        priorityMode === "sales-orders"
          ? scope === "bom"
            ? "Pedidos supervisados"
            : "Pedidos de venta"
          : "Solicitudes de compra",
      prioritySubtitle:
        priorityMode === "sales-orders"
          ? "Órdenes recientes dentro de tu alcance autorizado."
          : data.submittedRequests?.total === 0
            ? "Actividad reciente de compradores."
            : "Solicitudes de compradores listas para revisión comercial.",
      priorityViewAllRoute:
        priorityMode === "sales-orders"
          ? "/sales/orders"
          : priorityMode === "purchase-requests"
            ? "/sales/purchase-requests"
            : null,
      priorityMode,
      priorityRows,
      priorityUnavailable,
      secondaryKind,
      documents,
      documentsUnavailable: data.canDocuments && data.documents === null,
      exceptions,
      exceptionsUnavailable: data.canExceptions && data.exceptions === null,
      creditAccounts,
      creditAllowed: data.canCredit,
      creditUnavailable: data.canCredit && data.creditAccounts === null,
      quickActions,
      notifications,
      notificationsAllowed: data.canNotifications,
      notificationsUnavailable: data.canNotifications && data.notifications === null,
      auditEvents,
      auditAllowed: data.canAudit,
      auditUnavailable: data.canAudit && data.auditLogs === null,
      primaryFailed,
      emptyWorkspace,
    };
  }

  private buildBannerTitle(
    scope: CommercialRoleScope,
    data: {
      readonly clients: ClientAccountPage | null;
      readonly submittedRequests: PurchaseRequestPage | null;
      readonly inFulfillmentOrders: SalesOrderPage | null;
      readonly recentOrders: SalesOrderPage | null;
      readonly documents: BusinessDocumentPageResponse | null;
      readonly exceptions: OperationalExceptionSnapshot | null;
      readonly canClients: boolean;
      readonly canRequests: boolean;
      readonly canOrders: boolean;
      readonly canDocuments: boolean;
      readonly canExceptions: boolean;
    },
  ): string {
    if (scope === "bom") {
      const parts: string[] = [];
      if (data.canOrders && data.recentOrders) {
        parts.push(`${data.recentOrders.total} pedidos supervisados`);
      }
      if (data.canClients && data.clients) {
        parts.push(`${data.clients.total} cuentas de clientes`);
      }
      if (data.canExceptions && data.exceptions) {
        parts.push(`${data.exceptions.exceptions.length} incidencias operativas`);
      }
      return parts.length
        ? `Resumen activo: ${parts.join(", ")}.`
        : "Supervisión comercial conectada al espacio activo.";
    }

    const parts: string[] = [];
    if (data.canRequests && data.submittedRequests) {
      parts.push(`${data.submittedRequests.total} solicitudes por revisar`);
    }
    if (data.canOrders && data.inFulfillmentOrders) {
      parts.push(`${data.inFulfillmentOrders.total} pedidos en preparación`);
    }
    if (data.canDocuments && data.documents) {
      parts.push(`${data.documents.total} documentos comerciales`);
    }
    if (!parts.length && data.canClients && data.clients) {
      parts.push(`${data.clients.total} cuentas de clientes`);
    }
    return parts.length
      ? `Hay ${parts.join(", ")} en tu alcance actual.`
      : "Operación comercial conectada al espacio activo.";
  }

  private buildBannerAction(
    scope: CommercialRoleScope,
    data: {
      readonly canDocuments: boolean;
      readonly canCredit: boolean;
      readonly canClients: boolean;
      readonly canRequests: boolean;
    },
  ): CommercialQuickAction | null {
    if (scope !== "bom" && data.canDocuments) {
      return {
        id: "banner-documents",
        label: "Documentos comerciales",
        icon: "pi-file",
        route: "/documents",
        primary: true,
      };
    }
    if (data.canCredit) {
      return {
        id: "banner-credit",
        label: "Configurar crédito",
        icon: "pi-sliders-h",
        route: "/credit-configuration",
        primary: true,
      };
    }
    if (data.canRequests) {
      return {
        id: "banner-requests",
        label: "Solicitudes de compra",
        icon: "pi-inbox",
        route: "/sales/purchase-requests",
        primary: true,
      };
    }
    if (data.canClients) {
      return {
        id: "banner-clients",
        label: "Cuentas de clientes",
        icon: "pi-users",
        route: "/clients",
        primary: true,
      };
    }
    return null;
  }

  private buildHeaderActions(
    scope: CommercialRoleScope,
    data: {
      readonly canClients: boolean;
      readonly canRequests: boolean;
      readonly canOrders: boolean;
    },
  ): readonly CommercialQuickAction[] {
    const actions: CommercialQuickAction[] = [];
    if (scope === "bom") {
      if (data.canClients) {
        actions.push({
          id: "header-clients",
          label: "Cuentas de clientes",
          icon: "pi-users",
          route: "/clients",
        });
      }
      if (data.canOrders) {
        actions.push({
          id: "header-orders",
          label: "Pedidos supervisados",
          icon: "pi-file-edit",
          route: "/sales/orders",
          primary: true,
        });
      }
      return actions;
    }

    if (data.canOrders) {
      actions.push({
        id: "header-orders",
        label: "Pedidos de venta",
        icon: "pi-file-edit",
        route: "/sales/orders",
      });
    }
    if (data.canRequests) {
      actions.push({
        id: "header-requests",
        label: "Solicitudes de compra",
        icon: "pi-inbox",
        route: "/sales/purchase-requests",
        primary: true,
      });
    }
    return actions;
  }

  private buildQuickActions(session: SessionResponse): readonly CommercialQuickAction[] {
    const candidates: readonly (CommercialQuickAction & {
      readonly rule: (typeof PLATFORM_ACCESS_RULES)[keyof typeof PLATFORM_ACCESS_RULES];
    })[] = [
      {
        id: "qa-requests",
        label: "Solicitudes de compra",
        icon: "pi-inbox",
        route: "/sales/purchase-requests",
        primary: true,
        rule: PLATFORM_ACCESS_RULES.purchaseRequests,
      },
      {
        id: "qa-orders",
        label: "Pedidos de venta",
        icon: "pi-file-edit",
        route: "/sales/orders",
        rule: PLATFORM_ACCESS_RULES.salesOrders,
      },
      {
        id: "qa-clients",
        label: "Cuentas de clientes",
        icon: "pi-users",
        route: "/clients",
        rule: PLATFORM_ACCESS_RULES.clients,
      },
      {
        id: "qa-documents",
        label: "Documentos comerciales",
        icon: "pi-file",
        route: "/documents",
        rule: PLATFORM_ACCESS_RULES.documents,
      },
      {
        id: "qa-credit",
        label: "Configuración de crédito",
        icon: "pi-sliders-h",
        route: "/credit-configuration",
        rule: PLATFORM_ACCESS_RULES.creditConfiguration,
      },
      {
        id: "qa-exceptions",
        label: "Incidencias operativas",
        icon: "pi-exclamation-triangle",
        route: "/operations/exceptions",
        rule: PLATFORM_ACCESS_RULES.operationalExceptions,
      },
      {
        id: "qa-sales-team",
        label: "Equipo comercial",
        icon: "pi-sitemap",
        route: "/organization/sales-team",
        rule: PLATFORM_ACCESS_RULES.salesSupervision,
      },
      {
        id: "qa-catalog",
        label: "Catálogo comercial",
        icon: "pi-box",
        route: "/catalog",
        rule: PLATFORM_ACCESS_RULES.catalog,
      },
    ];

    return candidates
      .filter((item) => canAccessPlatformFeature(session, item.rule))
      .slice(0, 4)
      .map(({ rule: _rule, ...action }) => action);
  }
}
