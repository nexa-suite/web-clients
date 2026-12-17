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
import { DatePipe, DOCUMENT } from "@angular/common";
import { FormsModule } from "@angular/forms";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { takeUntilDestroyed, toObservable } from "@angular/core/rxjs-interop";
import {
  Observable,
  catchError,
  combineLatest,
  filter,
  firstValueFrom,
  forkJoin,
  map,
  of,
  take,
  tap,
  throwError,
} from "rxjs";
import {
  NexaApiError,
  NexaSalesCommitmentApi,
  type SalesOrder,
  type SalesOrderEvent,
  type SalesOrderPage,
} from "@nexa/api";
import {
  NexaButton,
  NexaLoadingSkeleton,
  NexaStatusChip,
  NexaSurface,
  startForegroundRefresh,
  type NexaStatusTone,
} from "nexa-ui";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";
import type { PlatformSessionLease } from "../../tenant-access-governance/application/public-api";
import {
  canAccessPlatformFeature,
  PLATFORM_ACCESS_RULES,
  type PlatformAccessRule,
} from "../../../core/platform-access-policy";

import { PlatformFileDownloadService } from "../../../core/platform-file-download.service";

interface SalesOrderRead {
  readonly page: SalesOrderPage | null;
  readonly order: SalesOrder | null;
  readonly events: readonly SalesOrderEvent[] | null;
}

const EMPTY_READ: SalesOrderRead = { page: null, order: null, events: null };
const ORDER_STATUSES: Readonly<
  Record<string, { label: string; tone: NexaStatusTone }>
> = {
  PENDING: { label: "Pending", tone: "neutral" },
  CONFIRMED: { label: "Confirmed", tone: "info" },
  IN_FULFILLMENT: { label: "In fulfillment", tone: "info" },
  PARTIALLY_FULFILLED: { label: "Partially fulfilled", tone: "warning" },
  FULFILLED: { label: "Fulfilled", tone: "info" },
  PARTIALLY_DELIVERED: { label: "Partially delivered", tone: "warning" },
  COMPLETED: { label: "Completed", tone: "success" },
  REJECTED: { label: "Rejected", tone: "danger" },
  CANCELLED: { label: "Cancelled", tone: "neutral" },
};

const PAYMENT_LABELS: Readonly<Record<string, string>> = {
  BANK_TRANSFER: "Bank transfer",
  CARD_STRIPE: "Card",
  CASH: "Cash",
  CASH_ON_DELIVERY: "Cash on delivery",
  CREDIT_LINE: "Credit line",
  IMMEDIATE: "Immediate payment",
  PREPAID: "Prepaid",
  WALLET: "Wallet",
};

const EVENT_LABELS: Readonly<Record<string, string>> = {
  ORDER_CREATED: "Order created",
  ORDER_STATUS_CHANGED: "Status updated",
  SALES_ORDER_STATUS_CHANGED: "Status updated",
  DIRECT_ORDER_PAYMENT_PENDING: "Awaiting payment",
  DIRECT_ORDER_CONFIRMED: "Direct order confirmed",
};

function isReadDenied(error: unknown): error is NexaApiError {
  return (
    error instanceof NexaApiError &&
    (error.kind === "unauthenticated" ||
      error.kind === "forbidden" ||
      error.kind === "not-found")
  );
}

function cancellationErrorMessage(error: unknown): string {
  if (error instanceof NexaApiError) {
    if (error.status === 409 && error.problem?.code === "SALES_ORDER_PAYMENT_PENDING") {
      return "A payment is still under review. Resolve the payment before cancelling this order.";
    }
    if (error.status === 409 || error.status === 412) {
      return "The order changed or cannot be cancelled. Review its latest status.";
    }
  }
  return "Cancellation could not be verified. Check the current status before retrying.";
}

@Component({
  selector: "platform-sales-orders-page",
  imports: [
    DatePipe,
    FormsModule,
    RouterLink,
    NexaButton,
    NexaLoadingSkeleton,
    NexaStatusChip,
    NexaSurface,
  ],
  templateUrl: "./platform-sales-orders-page.component.html",
  styleUrl: "./platform-sales-commitment-pages.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformSalesOrdersPageComponent implements OnInit {
  private readonly api = inject(NexaSalesCommitmentApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly downloader = inject(PlatformFileDownloadService);
  private exportRevision = 0;
  protected readonly formats = ["pdf", "csv"] as const;
  protected readonly canExport = computed(() => this.allowed(PLATFORM_ACCESS_RULES.orderSummaryExport));
  protected readonly downloading = signal<"pdf" | "csv" | null>(null);
  protected readonly exportError = signal("");
  private revision = 0;
  private loadedPage = 0;
  private appliedQuery = { search: "", status: "", clientAccountId: "" };
  private readonly snapshot = signal({
    lease: this.sessions.captureSessionLease(),
    busy: false,
    error: "",
    ...EMPTY_READ,
  });
  protected readonly state = computed(() => {
    const value = this.snapshot();
    return value.lease && this.sessions.isSessionLeaseCurrent(value.lease)
      ? value
      : {
          lease: null,
          busy: false,
          ...EMPTY_READ,
          error:
            "Your Platform context changed. Refresh to load current orders.",
        };
  });
  protected search = "";
  protected status = "";
  protected clientAccountId = "";
  protected readonly isOrderDetail = signal(false);
  protected readonly confirming = signal<SalesOrder | null>(null);
  protected readonly cancelling = signal(false);
  protected readonly cancellationNotice = signal("");
  protected readonly canCancel = computed(() => {
    const { lease, order, error } = this.state();
    const session = this.sessions.state();
    if (!lease || !order || error || session.status !== "authenticated" ||
        order.status !== "CONFIRMED" || order.tenantId !== lease.scope.tenantId ||
        order.workspaceId !== lease.scope.workspaceId ||
        !Number.isSafeInteger(order.version) || order.version < 0) return false;
    const membership = session.session.membership;
    if (!membership?.permissions?.includes("sales.order.cancel")) return false;
    return (
      (membership.roles?.includes("COMPANY_OWNER") && membership.permissions.includes("sales.order.read")) ||
      (membership.roles?.includes("BUSINESS_OPERATIONS_MANAGER") && membership.permissions.includes("sales.order.supervised.read"))
    );
  });
  protected readonly isSupervisedPortfolio = computed(() => {
    const state = this.sessions.state();
    if (state.status !== "authenticated") return false;
    const membership = state.session.membership;
    return (
      membership?.roles?.includes("BUSINESS_OPERATIONS_MANAGER") === true &&
      !membership.roles.includes("COMPANY_OWNER") &&
      membership.permissions?.includes("sales.order.supervised.read") === true
    );
  });
  protected readonly canViewClient = computed(() =>
    this.allowed(PLATFORM_ACCESS_RULES.clients),
  );
  protected readonly canViewRequests = computed(() =>
    this.allowed(PLATFORM_ACCESS_RULES.purchaseRequests),
  );
  protected readonly canViewFulfillment = computed(() =>
    this.allowed(PLATFORM_ACCESS_RULES.fulfillment),
  );
  ngOnInit(): void {
    combineLatest([this.route.paramMap, this.route.queryParamMap])
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(([params, query]) => {
        this.isOrderDetail.set(params.has("orderId"));
        this.clientAccountId = query.get("clientAccountId") ?? "";
        this.status =
          query.get("status") === "IN_FULFILLMENT" ? "IN_FULFILLMENT" : "";
        void this.load();
      });
    this.startPolling();
  }
  protected async load(page = 0): Promise<void> {
    const lease = this.sessions.captureSessionLease();
    const revision = ++this.revision;
    if (!lease) return;
    this.confirming.set(null);
    this.cancelling.set(false);
    this.cancellationNotice.set("");
    this.exportRevision++;
    this.exportError.set("");
    this.downloading.set(null);
    this.loadedPage = page;
    this.appliedQuery = {
      search: this.search.trim(),
      status: this.status,
      clientAccountId: this.clientAccountId,
    };
    this.snapshot.set({
      lease,
      busy: true,
      error: "",
      ...EMPTY_READ,
    });
    const current = () =>
      !this.destroyRef.destroyed &&
      revision === this.revision &&
      this.sessions.isSessionLeaseCurrent(lease);
    try {
      const result = await firstValueFrom(this.read());
      if (current()) this.applyRead(lease, result);
    } catch (error: unknown) {
      if (!current()) return;
      if (isReadDenied(error)) {
        this.applyDeniedRead(lease, error);
        return;
      }
      this.snapshot.set({
        lease,
        busy: false,
        ...EMPTY_READ,
        error: "Sales orders could not be loaded. Refresh to try again.",
      });
    }
  }

  protected async cancelOrder(): Promise<void> {
    const { order, lease } = this.state();
    const selected = this.confirming();
    if (!lease || !order || !selected || !this.canCancel() || this.cancelling() ||
        selected.id !== order.id || selected.version !== order.version) return;

    // Supersede reads already in flight. A lost response only triggers a new read.
    const revision = ++this.revision;
    const current = () => !this.destroyRef.destroyed && this.revision === revision &&
      this.sessions.isSessionLeaseCurrent(lease);
    this.cancelling.set(true);
    this.cancellationNotice.set("");
    try {
      const { body } = await firstValueFrom(this.api.cancelSalesOrder(order.id, order.version)
        .pipe(takeUntilDestroyed(this.destroyRef)));
      if (!current()) return;
      if (!body || body.id !== order.id || body.clientAccountId !== order.clientAccountId ||
          body.tenantId !== order.tenantId || body.workspaceId !== order.workspaceId ||
          body.status !== "CANCELLED" || !Number.isSafeInteger(body.version) || body.version <= order.version) {
        throw new NexaApiError("unknown", null, null);
      }
      this.confirming.set(null);
      this.applyRead(lease, { ...EMPTY_READ, order: body });
      this.cancellationNotice.set("Order cancelled.");
      this.api.listSalesOrderEvents(order.id).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
        next: events => {
          if (current()) this.snapshot.update(state => ({ ...state, events }));
        },
        error: error => {
          if (current() && isReadDenied(error)) this.applyDeniedRead(lease, error);
        },
      });
    } catch (error) {
      if (!current()) return;
      this.confirming.set(null);
      if (isReadDenied(error)) {
        this.applyDeniedRead(lease, error, true);
        return;
      }
      this.cancellationNotice.set(cancellationErrorMessage(error));
      try {
        const result = await firstValueFrom(this.read().pipe(takeUntilDestroyed(this.destroyRef)));
        if (!current()) return;
        this.applyRead(lease, result);
      } catch (readError) {
        if (!current()) return;
        if (isReadDenied(readError)) this.applyDeniedRead(lease, readError);
        else this.snapshot.set({ lease, ...EMPTY_READ, busy: false,
          error: "Cancellation could not be verified. Refresh when connected to check the order." });
      }
    } finally {
      if (current()) this.cancelling.set(false);
    }
  }

  protected async downloadSummary(format: "pdf" | "csv"): Promise<void> {
    const { order, lease } = this.state();
    if (!order || !lease || !this.canExport() || this.downloading()) return;
    const revision = ++this.exportRevision;
    const current = () => !this.destroyRef.destroyed && revision === this.exportRevision
      && this.sessions.isSessionLeaseCurrent(lease) && this.state().order?.id === order.id && this.canExport();
    this.downloading.set(format);
    this.exportError.set("");
    try {
      const file = await firstValueFrom(this.api.downloadSalesOrderSummary(order.id, format)
        .pipe(takeUntilDestroyed(this.destroyRef)));
      if (!current()) return;
      const mime = format === "pdf" ? "application/pdf" : "text/csv";
      if (!file.size || file.type.split(";")[0] !== mime) throw new Error("Invalid order summary");
      const number = (order.number ?? "").replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80);
      this.downloader.download(file, `nexa-order-summary-${number || "order"}.${format}`);
    } catch (error) {
      if (current()) this.exportError.set(isReadDenied(error)
        ? "Order export is unavailable for your current access. Refresh your session."
        : "Could not download the order summary. Please try again.");
    } finally {
      if (!this.destroyRef.destroyed && revision === this.exportRevision) this.downloading.set(null);
    }
  }

  protected orderStatus(status: string) {
    return (
      ORDER_STATUSES[status] ?? {
        label: "Status unavailable",
        tone: "neutral" as const,
      }
    );
  }

  protected paymentLabel(option: string | null): string {
    return option
      ? (PAYMENT_LABELS[option] ?? "Payment option unavailable")
      : "Not provided";
  }

  protected eventLabel(eventType: string): string {
    return EVENT_LABELS[eventType] ?? "Order activity";
  }

  private read(): Observable<SalesOrderRead> {
    const id = this.route.snapshot.paramMap.get("orderId");
    if (!id) {
      return this.api
        .listSalesOrders({
          page: this.loadedPage,
          size: 25,
          sort: "createdAt,desc",
          ...this.appliedQuery,
        })
        .pipe(map((page) => ({ ...EMPTY_READ, page })));
    }
    return forkJoin({
      response: this.api.getSalesOrder(id),
      events: this.api
        .listSalesOrderEvents(id)
        .pipe(
          catchError((error: unknown) =>
            isReadDenied(error) ? throwError(() => error) : of(null),
          ),
        ),
    }).pipe(
      map(({ response, events }) => {
        if (response.body?.id !== id)
          throw new NexaApiError("not-found", null, null);
        return { ...EMPTY_READ, order: response.body, events };
      }),
    );
  }

  private applyRead(lease: PlatformSessionLease, result: SalesOrderRead): void {
    const selected = this.confirming();
    if (selected && (selected.id !== result.order?.id || selected.version !== result.order.version ||
        result.order.status !== "CONFIRMED")) {
      this.confirming.set(null);
      this.cancellationNotice.set("Order changed. Review its latest status.");
    }
    if (this.cancellationNotice() && result.order?.status === "CANCELLED") {
      this.cancellationNotice.set("Order cancelled.");
    }
    if (result.page) this.loadedPage = result.page.page;
    this.snapshot.set({ lease, busy: false, error: "", ...result });
  }

  private applyDeniedRead(
    lease: PlatformSessionLease,
    error: NexaApiError,
    cancelling = false,
  ): void {
    this.confirming.set(null);
    this.cancellationNotice.set("");
    this.snapshot.set({
      lease,
      busy: false,
      ...EMPTY_READ,
      error:
        error.kind === "not-found"
          ? "This order is unavailable in your current workspace."
          : cancelling
            ? "You no longer have access to cancel this order. Refresh your session."
            : "Your current membership cannot read sales orders.",
    });
    const sessionInvalid =
      error.kind === "unauthenticated"
        ? this.sessions.expireSessionIfCurrent(lease)
        : error.problem?.code === "ACCESS_CONTEXT_INVALID" &&
          this.sessions.invalidateContextIfCurrent(lease);
    if (sessionInvalid) {
      void this.router.navigate(["/sign-in"], {
        queryParams: { returnUrl: this.router.url },
      });
    }
  }

  private allowed(rule: PlatformAccessRule): boolean {
    const state = this.sessions.state();
    return (
      state.status === "authenticated" &&
      canAccessPlatformFeature(state.session, rule)
    );
  }

  private startPolling(): void {
    const lease = this.sessions.captureSessionLease();
    if (!lease) return;
    const stopWhen = toObservable(this.sessions.state, {
      injector: this.injector,
    }).pipe(
      filter(() => !this.sessions.isSessionLeaseCurrent(lease)),
      take(1),
    );
    startForegroundRefresh({
      document: this.document,
      destroyRef: this.destroyRef,
      stopWhen,
      refresh: () => this.refreshReadModel(lease),
    });
  }

  private refreshReadModel(lease: PlatformSessionLease): Observable<boolean> {
    if (!this.sessions.isSessionLeaseCurrent(lease) || this.snapshot().busy || this.cancelling())
      return of(true);
    const revision = ++this.revision;
    const current = () =>
      !this.destroyRef.destroyed &&
      revision === this.revision &&
      this.sessions.isSessionLeaseCurrent(lease);
    return this.read().pipe(
      tap((result) => {
        if (current()) this.applyRead(lease, result);
      }),
      map(() => true),
      catchError((error: unknown) => {
        if (!current()) return of(true);
        if (isReadDenied(error)) {
          this.applyDeniedRead(lease, error);
          return of(error.kind === "not-found");
        }
        this.snapshot.update((state) => ({
          ...state,
          error: "Sales orders could not be refreshed. Try again.",
        }));
        return of(true);
      }),
    );
  }
}
