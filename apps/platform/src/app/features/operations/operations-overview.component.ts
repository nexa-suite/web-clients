import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  OnInit,
  computed,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { Router, RouterLink } from "@angular/router";
import {
  NEXA_API_HTTP_CONFIGURATION,
  NexaApiError,
  NexaFulfillmentReadinessApi,
  NexaLogisticsApi,
  NexaWarehouseInventoryApi,
  type DispatchReadinessPageResponse,
  type FulfillmentCandidatePageResponse,
  type FulfillmentWorkPageResponse,
  type WarehouseInventoryLotResponse,
  type WarehouseInventoryPageResponse,
  type WarehouseInventoryWarehouseResponse,
} from "@nexa/api";
import { NexaButton, NexaLoadingSkeleton } from "nexa-ui";
import { catchError, forkJoin, Observable, of } from "rxjs";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
} from "../../contexts/tenant-access-governance/application/public-api";
import { authorizedWorkspaceAreas } from "../../core/platform-workspace-navigation";
import { platformOperationsApiErrorMessage } from "./platform-operations-api-error-message";
import {
  classifyWarehouseLots,
  resolveOperationsCapabilityMode,
  toDispatchAlerts,
  toDispatchKpiCards,
  toDispatchWorkRows,
  toOperationsMetricViewModels,
  toWarehouseKpiCards,
  toWarehouseWorkRows,
  type OperationsAlertItem,
  type OperationsCapabilityMode,
  type OperationsKpiCard,
  type OperationsMetricViewModel,
  type OperationsWorkRow,
} from "./operations-overview.models";

interface OperationsReadyPayload {
  readonly status: "ready";
  readonly mode: OperationsCapabilityMode;
  readonly kpis: readonly OperationsKpiCard[];
  readonly metrics: readonly OperationsMetricViewModel[];
  readonly workHeading: string;
  readonly workSubtitle: string;
  readonly workStatus: "loading" | "ready" | "unavailable";
  readonly workRows: readonly OperationsWorkRow[];
  readonly alertsHeading: string;
  readonly alerts: readonly OperationsAlertItem[];
  readonly bannerEyebrow: string;
  readonly bannerTitle: string;
  readonly bannerNote: string;
  readonly primaryCtaLabel: string;
  readonly primaryCtaIcon: string;
  readonly primaryCtaRoute: string;
  readonly emptyWorkspace: boolean;
}

type OperationsOverviewState =
  | { readonly status: "loading" }
  | OperationsReadyPayload
  | {
      readonly status: "error";
      readonly message: string;
      readonly retryable: boolean;
    };

@Component({
  selector: "platform-operations-overview",
  standalone: true,
  imports: [RouterLink, NexaButton, NexaLoadingSkeleton],
  templateUrl: "./operations-overview.component.html",
  styleUrl: "./operations-overview.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformOperationsOverviewComponent implements OnInit {
  private readonly api = inject(NexaLogisticsApi);
  private readonly injector = inject(Injector);
  private readonly hasHttpConfig = Boolean(inject(NEXA_API_HTTP_CONFIGURATION, { optional: true }));
  private readonly readinessApi = this.hasHttpConfig
    ? this.injector.get(NexaFulfillmentReadinessApi, null, { optional: true })
    : null;
  private readonly inventoryApi = this.hasHttpConfig
    ? this.injector.get(NexaWarehouseInventoryApi, null, { optional: true })
    : null;
  private readonly sessions = inject(PlatformSessionStore);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  private requestVersion = 0;
  private readonly stateSnapshot = signal<{
    readonly value: OperationsOverviewState;
    readonly lease: PlatformSessionLease | null;
  }>({ value: { status: "loading" }, lease: null });

  protected readonly state = computed(() => {
    const snapshot = this.stateSnapshot();
    if (
      snapshot.lease &&
      !this.sessions.isSessionLeaseCurrent(snapshot.lease)
    ) {
      return {
        status: "error" as const,
        message:
          "The active session changed before this overview could be updated.",
        retryable: this.sessions.captureSessionLease() !== null,
      };
    }
    return snapshot.value;
  });

  protected readonly metricGroups = computed(() => {
    const state = this.state();
    if (state.status !== "ready" || state.metrics.length === 0) return [];
    const { metrics } = state;
    return [
      { label: "Warehouse", metrics: metrics.filter((metric) => metric.tone === "work") },
      {
        label: "Dispatch and delivery",
        metrics: metrics.filter(
          (metric) => metric.tone === "dispatch" || metric.tone === "complete",
        ),
      },
      {
        label: "Needs attention",
        metrics: metrics.filter((metric) => metric.tone === "attention"),
      },
    ];
  });

  ngOnInit(): void {
    this.load();
  }

  protected refresh(): void {
    this.load();
  }

  private load(): void {
    const requestVersion = ++this.requestVersion;
    const lease = this.sessions.captureSessionLease();
    if (!lease) {
      this.stateSnapshot.set({
        value: {
          status: "error",
          message:
            "A complete current Platform context is required to load this overview.",
          retryable: false,
        },
        lease: null,
      });
      return;
    }

    const sessionState = this.sessions.state();
    const session = sessionState.status === "authenticated" ? sessionState.session : undefined;
    const mode = resolveOperationsCapabilityMode(
      session?.membership?.permissions,
      Boolean(session),
    );
    const areas = session ? authorizedWorkspaceAreas(session) : [];
    const exceptionsRoute = areas.some((area) => area.id === "operational-exceptions")
      ? "/operations/exceptions"
      : "/fulfillment-delivery";

    this.stateSnapshot.set({ value: { status: "loading" }, lease });

    if (mode === "warehouse") {
      this.loadWarehouseOverview(requestVersion, lease);
      return;
    }

    this.loadDispatchOrCombinedOverview(requestVersion, lease, mode, exceptionsRoute);
  }

  private loadDispatchOrCombinedOverview(
    requestVersion: number,
    lease: PlatformSessionLease,
    mode: OperationsCapabilityMode,
    exceptionsRoute: string,
  ): void {
    this.api
      .getOperationsDashboard()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (dashboard) => {
          if (!this.isCurrentRequest(requestVersion, lease)) return;
          try {
            const metrics = toOperationsMetricViewModels(dashboard);
            const kpis = toDispatchKpiCards(dashboard, exceptionsRoute);
            const alerts = toDispatchAlerts(dashboard, [], exceptionsRoute);
            const activeDispatches =
              dashboard.assigned + dashboard.scheduled + dashboard.readyForRoute + dashboard.inRoute;
            const totalAlerts = dashboard.incidents + dashboard.temperatureAlerts;
            this.stateSnapshot.set({
              value: {
                status: "ready",
                mode,
                kpis,
                metrics,
                workHeading: "Dispatch readiness queue",
                workSubtitle:
                  "Orders blocked before route are prioritized first with exact missing prerequisites.",
                workStatus: "loading",
                workRows: [],
                alertsHeading: "Operational alerts",
                alerts,
                bannerEyebrow: "Dispatch · Active shift",
                bannerTitle: `${activeDispatches} active dispatches, ${dashboard.podPending} pending POD and ${totalAlerts} open alert(s).`,
                bannerNote:
                  "Advance dispatches from route readiness to delivery confirmation and POD verification.",
                primaryCtaLabel: "Open dispatch board",
                primaryCtaIcon: "pi-truck",
                primaryCtaRoute: "/fulfillment-delivery",
                emptyWorkspace: false,
              },
              lease,
            });

            this.loadDispatchSupplements(requestVersion, lease, mode, dashboard, exceptionsRoute);
          } catch (error: unknown) {
            this.stateSnapshot.set({
              value: {
                status: "error",
                message: platformOperationsApiErrorMessage(error),
                retryable: true,
              },
              lease,
            });
          }
        },
        error: (error: unknown) => this.handleLoadError(requestVersion, lease, error),
      });
  }

  private loadDispatchSupplements(
    requestVersion: number,
    lease: PlatformSessionLease,
    mode: OperationsCapabilityMode,
    dashboard: Parameters<typeof toOperationsMetricViewModels>[0],
    exceptionsRoute: string,
  ): void {
    const dispatchReadiness$: Observable<DispatchReadinessPageResponse | null> = this.readinessApi
      ? this.readinessApi.listDispatchReadiness(0, 8).pipe(catchError(() => of(null)))
      : of(null);

    const lots$: Observable<WarehouseInventoryPageResponse<WarehouseInventoryLotResponse> | null> =
      mode === "combined" && this.inventoryApi
        ? this.inventoryApi.listLots({ page: 0, size: 100 }).pipe(catchError(() => of(null)))
        : of(null);

    forkJoin({ readiness: dispatchReadiness$, lots: lots$ })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(({ readiness, lots }) => {
        if (requestVersion !== this.requestVersion || !this.sessions.isSessionLeaseCurrent(lease)) {
          return;
        }
        const current = this.stateSnapshot().value;
        if (current.status !== "ready") return;

        const readinessItems = readiness?.items ?? [];
        const workRows = toDispatchWorkRows(readinessItems);
        const hasAttention = workRows.some((row) => row.needsAttention);
        const dispatchAlerts = toDispatchAlerts(dashboard, readinessItems, exceptionsRoute);
        const lotAlerts = lots ? classifyWarehouseLots(lots.items).alerts : [];
        const alerts = [...dispatchAlerts, ...lotAlerts].slice(0, 6);

        this.stateSnapshot.set({
          value: {
            ...current,
            workHeading: hasAttention ? "Dispatch attention queue" : "Dispatch readiness queue",
            workStatus: readiness ? "ready" : "unavailable",
            workRows,
            alerts,
            emptyWorkspace: readiness !== null &&
              readiness.totalItems === 0 &&
              current.metrics.every((metric) => metric.value === 0),
          },
          lease,
        });
      });
  }

  private loadWarehouseOverview(
    requestVersion: number,
    lease: PlatformSessionLease,
  ): void {
    if (!this.inventoryApi) {
      this.stateSnapshot.set({
        value: {
          status: "error",
          message: "Warehouse inventory transport is unavailable in this configuration.",
          retryable: false,
        },
        lease,
      });
      return;
    }

    const lots$: Observable<WarehouseInventoryPageResponse<WarehouseInventoryLotResponse>> =
      this.inventoryApi.listLots({ page: 0, size: 100 });
    const warehouses$: Observable<WarehouseInventoryPageResponse<WarehouseInventoryWarehouseResponse> | null> =
      this.inventoryApi.listWarehouses(0, 50).pipe(catchError(() => of(null)));
    const candidates$: Observable<FulfillmentCandidatePageResponse | null> = this.readinessApi
      ? this.readinessApi.listOrderFulfillmentCandidates(0, 8).pipe(catchError(() => of(null)))
      : of(null);
    const fulfillments$: Observable<FulfillmentWorkPageResponse | null> = this.readinessApi
      ? this.readinessApi.listFulfillmentWork(0, 8).pipe(catchError(() => of(null)))
      : of(null);

    forkJoin({
      lots: lots$,
      warehouses: warehouses$,
      candidates: candidates$,
      fulfillments: fulfillments$,
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ lots, warehouses, candidates, fulfillments }) => {
          if (!this.isCurrentRequest(requestVersion, lease)) return;
          const classified = classifyWarehouseLots(lots.items);
          const candidateItems = candidates?.items ?? [];
          const fulfillmentItems = fulfillments?.items ?? [];
          const awaitingCount = candidates?.total ?? candidateItems.length;
          const activeFulfillmentsCount = fulfillments?.totalItems ?? fulfillmentItems.length;
          const warehousesCount = warehouses?.total ?? warehouses?.items?.length ?? 0;

          const kpis = toWarehouseKpiCards({
            criticalLotsCount: classified.criticalLots.length,
            fefoLotsCount: classified.fefoLots.length,
            awaitingWarehouseCount: awaitingCount,
            activeFulfillmentsCount,
            warehousesCount,
          });
          const workRows = toWarehouseWorkRows(candidateItems, fulfillmentItems);
          const emptyWorkspace =
            lots.items.length === 0 &&
            awaitingCount === 0 &&
            activeFulfillmentsCount === 0;

          this.stateSnapshot.set({
            value: {
              status: "ready",
              mode: "warehouse",
              kpis,
              metrics: [],
              workHeading: "Warehouse preparation queue",
              workSubtitle:
                "Confirmed sales orders awaiting preparation and active warehouse allocations.",
              workStatus: candidates && fulfillments ? "ready" : "unavailable",
              workRows,
              alertsHeading: "Stock & FEFO alerts",
              alerts: classified.alerts,
              bannerEyebrow: "Warehouse · Stock & preparation",
              bannerTitle: `${awaitingCount} orders awaiting preparation, ${activeFulfillmentsCount} active fulfillments and ${classified.fefoLots.length} FEFO lots due within 30 days.`,
              bannerNote:
                "Prioritize FEFO lot rotation, inbound cold-chain receipts, and picking completion.",
              primaryCtaLabel: "Inventory control",
              primaryCtaIcon: "pi-database",
              primaryCtaRoute: "/inventory",
              emptyWorkspace: candidates !== null && fulfillments !== null && emptyWorkspace,
            },
            lease,
          });
        },
        error: (error: unknown) => this.handleLoadError(requestVersion, lease, error),
      });
  }

  private handleLoadError(
    requestVersion: number,
    lease: PlatformSessionLease,
    error: unknown,
  ): void {
    if (!this.isCurrentRequest(requestVersion, lease)) return;
    const unauthorized =
      error instanceof NexaApiError && error.kind === "unauthenticated";
    if (unauthorized) {
      this.sessions.expireSessionIfCurrent(lease);
      void this.router.navigate(["/sign-in"], {
        queryParams: { returnUrl: this.router.url },
      });
      return;
    }
    const contextInvalid =
      error instanceof NexaApiError &&
      error.kind === "forbidden" &&
      error.problem?.code === "ACCESS_CONTEXT_INVALID";
    if (contextInvalid) {
      this.sessions.invalidateContextIfCurrent(lease);
      void this.router.navigate(["/sign-in"], {
        queryParams: { returnUrl: this.router.url },
      });
      return;
    }
    const forbidden =
      error instanceof NexaApiError && error.kind === "forbidden";
    this.stateSnapshot.set({
      value: {
        status: "error",
        message: platformOperationsApiErrorMessage(error),
        retryable: !unauthorized && !forbidden,
      },
      lease,
    });
  }

  private isCurrentRequest(
    requestVersion: number,
    lease: PlatformSessionLease,
  ): boolean {
    if (requestVersion !== this.requestVersion) return false;
    if (this.sessions.isSessionLeaseCurrent(lease)) return true;
    this.stateSnapshot.set({
      value: {
        status: "error",
        message:
          "The active session changed before this overview could be updated.",
        retryable: this.sessions.captureSessionLease() !== null,
      },
      lease,
    });
    return false;
  }
}
