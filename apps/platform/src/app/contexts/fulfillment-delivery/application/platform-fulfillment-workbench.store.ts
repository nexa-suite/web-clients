import { Injectable, DestroyRef, computed, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { Router } from "@angular/router";
import { Observable, catchError, forkJoin, map, of, switchMap, tap } from "rxjs";
import {
  NexaApiError,
  NexaCommandRetryStore,
  NexaFulfillmentDeliveryApi,
  NexaFulfillmentReadinessApi,
} from "@nexa/api";
import type {
  FulfillmentCandidatePageResponse,
  FulfillmentCandidateResponse,
  FulfillmentWorkPageResponse,
  DispatchReadinessPageResponse,
  SalesOrderResponse,
} from "@nexa/api";
import type { PlatformSessionLease } from "../../tenant-access-governance/application/public-api";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";
import {
  fulfillmentApiErrorMessage,
  isVersionConflictError,
} from "./fulfillment-api-error-message";
import { fulfillmentCommandRetryIdentity } from "./fulfillment-command-retry";

type LoadState<T> =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly value: T }
  | {
      readonly status: "error";
      readonly message: string;
      readonly retryable: boolean;
    };

type OrderSelectionState =
  | { readonly status: "idle" }
  | {
      readonly status: "ready";
      readonly id: string;
      readonly candidate: FulfillmentCandidateResponse;
      readonly currentOrder: SalesOrderResponse | null;
      readonly ifMatch: string | null;
      readonly detailStatus:
        | "not-requested"
        | "loading"
        | "ready"
        | "unavailable"
        | "error";
    }
  | {
      readonly status: "error";
      readonly id: string;
      readonly message: string;
      readonly retryable: boolean;
    };

type StartActionState =
  | { readonly status: "idle" }
  | { readonly status: "preparing" }
  | { readonly status: "submitting" }
  | { readonly status: "success"; readonly message: string }
  | {
      readonly status: "error";
      readonly message: string;
      readonly retryable: boolean;
    };

interface BoardPages {
  candidates: FulfillmentCandidatePageResponse;
  warehouseWork: FulfillmentWorkPageResponse;
  dispatchReadiness: DispatchReadinessPageResponse;
}

type Board = keyof BoardPages;

export interface FulfillmentWorkbenchState {
  readonly lease: PlatformSessionLease | null;
  readonly candidates: LoadState<FulfillmentCandidatePageResponse>;
  readonly warehouseWork: LoadState<FulfillmentWorkPageResponse>;
  readonly dispatchReadiness: LoadState<DispatchReadinessPageResponse> | { readonly status: "hidden" };
  readonly order: OrderSelectionState;
  readonly start: StartActionState;
}

const NO_CONTEXT_MESSAGE =
  "A complete current Platform context is required to load fulfillment work.";
const SESSION_CHANGED_MESSAGE =
  "The active Platform context changed before this workbench could be updated.";

function idleState(lease: PlatformSessionLease | null): FulfillmentWorkbenchState {
  const noLease: LoadState<never> = {
    status: "error",
    message: NO_CONTEXT_MESSAGE,
    retryable: false,
  };
  return {
    lease,
    candidates: lease ? { status: "loading" } : noLease,
    warehouseWork: lease ? { status: "loading" } : noLease,
    dispatchReadiness: lease ? { status: "loading" } : noLease,
    order: { status: "idle" },
    start: { status: "idle" },
  };
}

/** Owns the Platform fulfillment board, selected Sales Order, and start command. */
@Injectable()
export class PlatformFulfillmentWorkbenchStore {
  private readonly reads = inject(NexaFulfillmentReadinessApi);
  private readonly commands = inject(NexaFulfillmentDeliveryApi);
  private readonly retries = inject(NexaCommandRetryStore);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private boardRequestVersion = 0;
  private orderRequestVersion = 0;
  private startRequestVersion = 0;
  private readonly page = { candidates: 0, warehouseWork: 0, dispatchReadiness: 0 };
  private pageNavigationVersion = 0;
  private readonly readPage: { [K in Board]: (page: number) => Observable<BoardPages[K]> } = {
    candidates: page => this.reads.listOrderFulfillmentCandidates(page, 25),
    warehouseWork: page => this.reads.listFulfillmentWork(page, 25),
    dispatchReadiness: page => this.reads.listDispatchReadiness(page, 25),
  };
  private readonly snapshot = signal<FulfillmentWorkbenchState>(idleState(null));

  readonly state = computed<FulfillmentWorkbenchState>(() => {
    const current = this.snapshot();
    if (!current.lease || this.sessions.isSessionLeaseCurrent(current.lease)) {
      return current;
    }
    const error: LoadState<never> = {
      status: "error",
      message: SESSION_CHANGED_MESSAGE,
      retryable: this.sessions.captureSessionLease() !== null,
    };
    return {
      ...current,
      lease: null,
      candidates: error,
      warehouseWork: error,
      dispatchReadiness: error,
      order: { status: "idle" },
      start: { status: "idle" },
    };
  });

  readonly hasDispatchRead = computed(() => this.hasPermission("dispatch.read"));

  readonly hasFulfillmentManage = computed(() =>
    this.hasPermission("fulfillment.manage"),
  );

  readonly hasSalesOrderRead = computed(() => {
    const session = this.sessions.state();
    const permissions =
      session.status === "authenticated"
        ? session.session.membership?.permissions
        : undefined;
    return permissions?.includes("sales.order.read") === true;
  });

  readonly canStartFulfillment = computed(() => {
    const page = this.state();
    const order = page.order;
    // The candidate query filters to confirmed orders. A loaded Sales Order
    // detail can invalidate that projection before the command is sent.
    return (
      page.lease !== null &&
      this.hasFulfillmentManage() &&
      order.status === "ready" &&
      order.ifMatch !== null &&
      (order.currentOrder === null || order.currentOrder.status === "CONFIRMED") &&
      page.start.status !== "preparing" &&
      page.start.status !== "submitting" &&
      page.start.status !== "success" &&
      (page.start.status !== "error" || page.start.retryable)
    );
  });

  refresh(): void {
    const lease = this.sessions.captureSessionLease();
    if (!lease || this.snapshot().lease?.epoch !== lease.epoch) {
      this.page.candidates = 0;
      this.page.warehouseWork = 0;
      this.page.dispatchReadiness = 0;
    }
    this.orderRequestVersion += 1;
    const version = ++this.boardRequestVersion;
    if (!lease) {
      this.snapshot.set(idleState(null));
      return;
    }
    this.snapshot.set(idleState(lease));
    this.loadBoards(lease, version);
  }

  openOrder(candidate: FulfillmentCandidateResponse, preserveStart = false): void {
    const page = this.snapshot();
    const lease = page.lease;
    const requestVersion = ++this.orderRequestVersion;
    if (!lease || !this.sessions.isSessionLeaseCurrent(lease)) {
      this.refresh();
      return;
    }
    const ifMatch = salesOrderIfMatchFromVersion(candidate.version);
    if (!ifMatch) {
      this.snapshot.update((current) => ({
        ...current,
        order: {
          status: "error",
          id: candidate.id,
          message:
            "The candidate did not include a safe current order version, so fulfillment cannot start.",
          retryable: false,
        },
      }));
      return;
    }

    const canLoadDetail = this.hasSalesOrderRead();
    this.snapshot.update((current) => ({
      ...current,
      order: {
        status: "ready",
        id: candidate.id,
        candidate,
        currentOrder: null,
        ifMatch,
        detailStatus: canLoadDetail ? "loading" : "not-requested",
      },
      start: preserveStart ? current.start : { status: "idle" },
    }));
    if (!canLoadDetail) return;

    this.reads
      .getSalesOrder(candidate.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (order) => {
          if (!this.isOrderRequestCurrent(requestVersion, lease)) return;
          if (
            order.body.id !== candidate.id ||
            versionEtag(order.etag, order.body.version) === null
          ) {
            this.updateSelectedOrder(candidate.id, (current) => ({
              ...current,
              ifMatch: null,
              detailStatus: "error",
            }));
            return;
          }
          this.updateSelectedOrder(candidate.id, (current) => ({
            ...current,
            currentOrder: order.body,
            ifMatch: order.etag,
            detailStatus: "ready",
          }));
        },
        error: (error: unknown) => {
          if (!this.isOrderRequestCurrent(requestVersion, lease)) return;
          this.handleSessionError(error, lease);
          this.updateSelectedOrder(candidate.id, (current) => ({
            ...current,
            detailStatus: isForbidden(error) ? "unavailable" : "error",
          }));
        },
      });
  }

  retryOrder(id: string): void {
    const candidates = this.snapshot().candidates;
    if (candidates.status !== "ready") return;
    const candidate = candidates.value.items.find((item) => item.id === id);
    if (candidate) this.openOrder(candidate);
  }

  async startFulfillment(): Promise<boolean> {
    if (!this.canStartFulfillment()) return false;
    const page = this.snapshot();
    const lease = page.lease;
    if (!lease || page.order.status !== "ready" || !page.order.ifMatch) return false;

    const { candidate, ifMatch } = page.order;
    const requestVersion = ++this.startRequestVersion;
    this.snapshot.update((current) => ({ ...current, start: { status: "preparing" } }));
    let identity;
    try {
      identity = await fulfillmentCommandRetryIdentity(
        this.retries,
        this.sessions,
        lease,
        candidate.id,
        "fulfillment-start",
        ifMatch,
        null,
      );
    } catch {
      identity = null;
    }
    if (!this.isStartRequestCurrent(requestVersion, lease)) return false;
    if (!identity) {
      this.snapshot.update((current) => ({
        ...current,
        start: {
          status: "error",
          message:
            "This browser could not preserve a scoped retry key. Fulfillment was not started.",
          retryable: false,
        },
      }));
      return false;
    }

    this.snapshot.update((current) => ({
      ...current,
      start: { status: "submitting" },
    }));
    this.commands
      .startFulfillment(candidate.id, ifMatch, identity.key)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          if (!this.isStartRequestCurrent(requestVersion, lease)) return;
          if (result.body.salesOrderId !== candidate.id || !result.body.id) {
            this.snapshot.update((current) => ({
              ...current,
              start: {
                status: "error",
                message:
                  "The API response did not match the selected Sales Order.",
                retryable: false,
              },
            }));
            return;
          }
          try {
            this.retries.remove(identity.storageKey);
          } catch {
            // A completed command remains successful even if browser cleanup is unavailable.
          }
          this.snapshot.update((current) => ({
            ...current,
            order:
              current.order.status === "ready" && current.order.id === candidate.id
                ? {
                    ...current.order,
                    candidate: { ...current.order.candidate, status: "IN_FULFILLMENT" },
                    currentOrder: current.order.currentOrder
                      ? { ...current.order.currentOrder, status: "IN_FULFILLMENT" }
                      : null,
                    ifMatch: null,
                  }
                : current.order,
            start: {
              status: "success",
              message: `Warehouse preparation started for order ${candidate.number}.`,
            },
          }));
          this.refreshBoards(lease);
        },
        error: (error: unknown) => {
          if (!this.isStartRequestCurrent(requestVersion, lease)) return;
          this.handleSessionError(error, lease);
          const staleConflict = isVersionConflictError(error);
          if (staleConflict) {
            try {
              this.retries.remove(identity.storageKey);
            } catch {
              // Keep conflict recovery working even if browser cleanup is unavailable.
            }
          }
          this.snapshot.update((current) => ({
            ...current,
            start: {
              status: "error",
              message: fulfillmentApiErrorMessage(error),
              retryable: !staleConflict,
            },
          }));
        },
      });
    return true;
  }

  refreshBoards(lease = this.snapshot().lease): void {
    if (!lease || !this.sessions.isSessionLeaseCurrent(lease)) return;
    const version = ++this.boardRequestVersion;
    this.snapshot.update((current) => ({
      ...current,
      candidates: { status: "loading" },
      warehouseWork: { status: "loading" },
      dispatchReadiness: { status: "loading" },
    }));
    this.loadBoards(lease, version);
  }

  /** Refreshes only server-backed board projections and preserves selected work/form state. */
  refreshBoardsForPolling(lease: PlatformSessionLease): Observable<boolean> {
    if (!this.isBoardRequestCurrent(this.boardRequestVersion, lease)) return of(false);
    const current = this.snapshot();
    if ([current.candidates, current.warehouseWork, current.dispatchReadiness]
      .some(board => board.status === "loading")) return of(true);
    const version = this.boardRequestVersion;
    const navigation = this.pageNavigationVersion;
    const pollIsCurrent = () => this.isBoardRequestCurrent(version, lease) && navigation === this.pageNavigationVersion;

    return forkJoin({
      candidates: this.requestPage("candidates"),
      warehouseWork: this.requestPage("warehouseWork"),
      dispatchReadiness: this.hasDispatchRead() ? this.requestPage("dispatchReadiness") : of(null),
    }).pipe(
      tap(({ candidates, warehouseWork, dispatchReadiness }) => {
        if (!pollIsCurrent()) return;
        this.page.candidates = candidates.page;
        this.page.warehouseWork = warehouseWork.page;
        if (dispatchReadiness) this.page.dispatchReadiness = dispatchReadiness.page;
        this.snapshot.update((current) => ({
          ...current,
          candidates: { status: "ready", value: candidates },
          warehouseWork: { status: "ready", value: warehouseWork },
          dispatchReadiness: dispatchReadiness && this.hasDispatchRead()
            ? { status: "ready", value: dispatchReadiness }
            : { status: "hidden" },
        }));
      }),
      map(() => this.isBoardRequestCurrent(version, lease)),
      catchError((error: unknown) => {
        if (!pollIsCurrent()) return of(this.isBoardRequestCurrent(version, lease));
        this.handleSessionError(error, lease);
        if (isAccessDenied(error)) {
          if (error instanceof NexaApiError && error.kind === "forbidden") {
            this.snapshot.update((current) => ({
              ...current,
              candidates: {
                status: "error",
                message: "Your active membership cannot read fulfillment work.",
                retryable: false,
              },
              warehouseWork: {
                status: "error",
                message: "Your active membership cannot read fulfillment work.",
                retryable: false,
              },
              dispatchReadiness: {
                status: "error",
                message: "Your active membership cannot read fulfillment work.",
                retryable: false,
              },
              order: { status: "idle" },
              start: { status: "idle" },
            }));
          }
          return of(false);
        }
        return of(true);
      }),
    );
  }

  readonly canChangeCandidatePage = computed(() => {
    const page = this.state();
    return (
      page.lease !== null &&
      page.candidates.status === "ready" &&
      page.start.status !== "preparing" &&
      page.start.status !== "submitting" &&
      (page.start.status !== "error" || !page.start.retryable)
    );
  });

  changeCandidatePage(offset: number): void {
    const page = this.state();
    if (
      !this.canChangeCandidatePage() ||
      !page.lease ||
      page.candidates.status !== "ready"
    )
      return;
    if (!this.changePage("candidates", offset)) return;
    this.orderRequestVersion += 1;
    this.snapshot.update((current) => ({
      ...current,
      order: { status: "idle" },
      start: { status: "idle" },
    }));
  }

  changeQueuePage(queue: "warehouseWork" | "dispatchReadiness", offset: -1 | 1): void {
    this.changePage(queue, offset);
  }

  private changePage(board: Board, offset: number): boolean {
    const state = this.state();
    const current = state[board];
    if (board === "dispatchReadiness" && !this.hasDispatchRead()) return false;
    if (!state.lease || current.status !== "ready") return false;
    const value = current.value;
    const next = value.page + offset;
    if (!Number.isSafeInteger(next) || Math.abs(offset) !== 1 || next < 0 ||
        next * value.size >= pageTotal(value)) return false;
    this.page[board] = next;
    this.pageNavigationVersion++;
    this.snapshot.update(state => ({ ...state, [board]: { status: "loading" } }));
    this.loadPage(board, state.lease, this.boardRequestVersion);
    return true;
  }

  private requestPage<K extends Board>(board: K): Observable<BoardPages[K]> {
    const read = this.readPage[board];
    return read(this.page[board]).pipe(switchMap(value => {
      const last = Math.max(0, Math.ceil(pageTotal(value) / value.size) - 1);
      return value.page > last ? read(last) : of(value);
    }));
  }

  private loadPage<K extends Board>(board: K, lease: PlatformSessionLease, version: number): void {
    this.requestPage(board).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: value => {
        if (!this.isBoardRequestCurrent(version, lease)) return;
        this.page[board] = value.page;
        this.snapshot.update(state => ({ ...state, [board]: { status: "ready", value } }));
      },
      error: (error: unknown) => {
        if (!this.isBoardRequestCurrent(version, lease)) return;
        this.handleSessionError(error, lease);
        this.snapshot.update(state => ({ ...state, [board]: this.loadError(error) }));
      },
    });
  }

  private loadBoards(lease: PlatformSessionLease, version: number): void {
    this.loadPage("candidates", lease, version);
    this.loadPage("warehouseWork", lease, version);
    if (this.hasDispatchRead()) {
      this.loadPage("dispatchReadiness", lease, version);
    } else {
      this.snapshot.update(state => ({ ...state, dispatchReadiness: { status: "hidden" } }));
    }
  }

  private updateSelectedOrder(
    id: string,
    update: (current: Extract<OrderSelectionState, { status: "ready" }>) =>
      Extract<OrderSelectionState, { status: "ready" }>,
  ): void {
    this.snapshot.update((current) => {
      if (current.order.status !== "ready" || current.order.id !== id) return current;
      return { ...current, order: update(current.order) };
    });
  }

  private loadError<T>(error: unknown): LoadState<T> {
    return {
      status: "error",
      message: fulfillmentApiErrorMessage(error),
      retryable: !isForbidden(error),
    };
  }

  private hasPermission(permission: string): boolean {
    const session = this.sessions.state();
    return (
      session.status === "authenticated" &&
      session.session.membership?.permissions?.includes(permission) === true
    );
  }

  private isBoardRequestCurrent(version: number, lease: PlatformSessionLease): boolean {
    return (
      !this.destroyRef.destroyed &&
      version === this.boardRequestVersion &&
      this.snapshot().lease?.epoch === lease.epoch &&
      this.sessions.isSessionLeaseCurrent(lease)
    );
  }

  private isOrderRequestCurrent(version: number, lease: PlatformSessionLease): boolean {
    return (
      !this.destroyRef.destroyed &&
      version === this.orderRequestVersion &&
      this.snapshot().lease?.epoch === lease.epoch &&
      this.sessions.isSessionLeaseCurrent(lease)
    );
  }

  private isStartRequestCurrent(version: number, lease: PlatformSessionLease): boolean {
    return (
      !this.destroyRef.destroyed &&
      version === this.startRequestVersion &&
      this.snapshot().lease?.epoch === lease.epoch &&
      this.sessions.isSessionLeaseCurrent(lease)
    );
  }

  private handleSessionError(error: unknown, lease: PlatformSessionLease): void {
    if (!(error instanceof NexaApiError)) return;
    if (error.kind === "unauthenticated") {
      if (this.sessions.expireSessionIfCurrent(lease)) {
        void this.router.navigate(["/sign-in"], {
          queryParams: { returnUrl: this.router.url },
        });
      }
      return;
    }
    if (
      error.kind === "forbidden" &&
      error.problem?.code === "ACCESS_CONTEXT_INVALID" &&
      this.sessions.invalidateContextIfCurrent(lease)
    ) {
      void this.router.navigate(["/sign-in"], {
        queryParams: { returnUrl: this.router.url },
      });
    }
  }

}

function pageTotal(value: BoardPages[Board]): number {
  return "total" in value ? value.total : value.totalItems;
}

function isForbidden(error: unknown): boolean {
  return error instanceof NexaApiError && error.kind === "forbidden";
}

function isAccessDenied(error: unknown): boolean {
  return (
    error instanceof NexaApiError &&
    (error.kind === "unauthenticated" || error.kind === "forbidden")
  );
}

function salesOrderIfMatchFromVersion(version: number): string | null {
  if (!Number.isSafeInteger(version) || version < 0) return null;
  return `"${version}"`;
}

function versionEtag(etag: string | null, version: number): string | null {
  if (!etag || !Number.isSafeInteger(version) || version < 0) return null;
  return etag === `"${version}"` ? etag : null;
}
