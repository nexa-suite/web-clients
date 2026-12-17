import { computed, inject, Injectable, signal } from "@angular/core";
import { Observable, catchError, defer, finalize, firstValueFrom, forkJoin, map, of, switchMap, tap, throwError } from "rxjs";
import {
  NexaApiError,
  NexaBusinessDocumentsApi,
  NexaBuyerDeliveriesApi,
  type BusinessDocumentResponse,
  type BuyerDeliveryEventResponse,
  type BuyerDeliveryLocationSample,
  type BuyerDeliveryPageResponse,
  type BuyerDeliveryReceiptResponse,
  type BuyerDeliveryResponse,
} from "@nexa/api";
import { canAccessPortalFeature, PORTAL_ACCESS_RULES } from "../../../core/portal-access-policy";
import { PortalSessionStore, type PortalSessionLease } from "../../tenant-access-governance/application/public-api";

interface DeliveryState {
  readonly lease: PortalSessionLease;
  readonly loading: boolean;
  readonly error: string | null;
  readonly refreshWarning: string | null;
  readonly page: BuyerDeliveryPageResponse | null;
  readonly deliveryId: string | null;
  readonly detail: BuyerDeliveryResponse | null;
  readonly events: readonly BuyerDeliveryEventResponse[];
  readonly receipts: readonly BuyerDeliveryReceiptResponse[];
  readonly receiptsError: boolean;
  readonly podDocuments: readonly BusinessDocumentResponse[];
  readonly podDocumentsStatus: "idle" | "loading" | "ready" | "error";
  readonly liveLocation: BuyerDeliveryLocationSample | null;
  readonly liveLocationLoading: boolean;
  readonly liveTrackingTerminal: boolean;
}

@Injectable({ providedIn: "root" })
export class BuyerDeliveriesStore {
  private readonly api = inject(NexaBuyerDeliveriesApi);
  private readonly documentsApi = inject(NexaBusinessDocumentsApi, { optional: true });
  private readonly session = inject(PortalSessionStore);
  private readonly snapshot = signal<DeliveryState | null>(null);
  private revision = 0;
  private detailRefreshRevision: number | null = null;
  readonly state = computed(() => {
    const state = this.snapshot();
    return state && this.session.isSessionLeaseCurrent(state.lease) ? state : null;
  });
  async list(page = 0): Promise<void> { await this.load(null, Math.max(0, page)); }
  async detail(id: string): Promise<void> {
    const state = this.state();
    if (state?.deliveryId === id && state.detail) {
      await firstValueFrom(this.refreshDetail(id, state.lease, true));
    } else {
      await this.load(id, 0);
    }
  }

  refreshListForPolling(lease: PortalSessionLease): Observable<boolean> {
    const currentState = this.snapshot();
    if (!currentState || !this.isCurrent(currentState, lease)) return of(false);
    const pageIndex = currentState.page?.page ?? 0;
    const revision = ++this.revision;
    return this.api.list(pageIndex).pipe(
      tap((page) => {
        if (!this.isRequestCurrent(revision, currentState, lease)) return;
        this.snapshot.update((state) => state ? { ...state, loading: false, error: null, refreshWarning: null, page } : state);
      }),
      map(() => this.isRequestCurrent(revision, currentState, lease)),
      catchError((error: unknown) => {
        if (!this.isRequestCurrent(revision, currentState, lease)) return of(false);
        return of(this.handlePollingError(error, lease));
      }),
    );
  }

  refreshDetailForPolling(id: string, lease: PortalSessionLease): Observable<boolean> {
    return this.refreshDetail(id, lease, false);
  }

  private refreshDetail(id: string, lease: PortalSessionLease, retryLocation: boolean): Observable<boolean> {
    return defer(() => {
      const current = this.snapshot();
      if (!current || !this.isCurrent(current, lease) || current.deliveryId !== id) return of(false);
      if (current.loading || current.liveLocationLoading || this.detailRefreshRevision === this.revision) return of(true);

      const revision = ++this.revision;
      this.detailRefreshRevision = revision;
      return this.readDetailRefresh(id, current, revision, retryLocation).pipe(
        finalize(() => {
          if (this.detailRefreshRevision === revision) this.detailRefreshRevision = null;
        }),
      );
    });
  }

  private readDetailRefresh(
    id: string, current: DeliveryState, revision: number, retryLocation: boolean,
  ): Observable<boolean> {
    const { lease } = current;
    const stillCurrent = () => this.isRequestCurrent(revision, current, lease);
    return forkJoin({
      detail: this.api.detail(id),
      events: this.api.events(id),
      receipts: this.readReceipts(id),
    }).pipe(
      switchMap(({ detail, events, receipts }) => {
        if (!stillCurrent()) return of(false);
        const active = isActiveDelivery(detail.status);
        const becameTerminal = isActiveDelivery(current.detail?.status) && !active;
        const trackingTerminal = becameTerminal || (current.liveTrackingTerminal && !retryLocation);
        const canTrack = active && !trackingTerminal;
        const shouldLoadPodDocs = this.shouldReadPodDocuments(detail);
        const samePod = shouldLoadPodDocs &&
          detail.proofOfDeliveryId?.trim() === current.detail?.proofOfDeliveryId?.trim();
        this.snapshot.update((state) => state ? {
          ...state,
          error: null,
          refreshWarning: canTrack ? state.refreshWarning : null,
          detail,
          events,
          receipts: receipts ?? state.receipts,
          receiptsError: receipts === null,
          podDocuments: samePod ? state.podDocuments : [],
          podDocumentsStatus: shouldLoadPodDocs
            ? (samePod && state.podDocumentsStatus === "ready" ? "ready" : "loading")
            : "idle",
          liveLocation: canTrack ? state.liveLocation : null,
          liveTrackingTerminal: trackingTerminal,
        } : state);

        const podDocs$: Observable<boolean> = shouldLoadPodDocs
          ? this.readPodDocuments(detail).pipe(
              map((result) => {
                if (!stillCurrent()) return false;
                this.snapshot.update((state) => state ? {
                  ...state,
                  podDocuments: result.items,
                  podDocumentsStatus: result.status,
                } : state);
                return true;
              }),
            )
          : of(true);

        if (!canTrack) return podDocs$;

        const location$ = this.api.liveLocation(id).pipe(
          map((tracking) => ({
            location: tracking.deliveryId === id ? unexpiredLocation(tracking.location) : null,
            terminal: tracking.deliveryId !== id,
          })),
          catchError((error: unknown) => isNotFound(error)
            ? of({ location: null, terminal: true })
            : throwError(() => error)),
          map(({ location, terminal }) => {
            if (!stillCurrent()) return false;
            this.snapshot.update((state) => state ? {
              ...state,
              refreshWarning: null,
              liveLocation: location,
              liveTrackingTerminal: terminal,
            } : state);
            return true;
          }),
          catchError((error: unknown) => stillCurrent()
            ? of(this.handlePollingError(error, lease, "Live location could not be refreshed. Showing the latest confirmed delivery status and history."))
            : of(false)),
        );

        return shouldLoadPodDocs
          ? forkJoin({ pod: podDocs$, location: location$ }).pipe(map(({ pod, location }) => pod && location))
          : location$;
      }),
      catchError((error: unknown) => stillCurrent() ? of(this.handlePollingError(error, lease)) : of(false)),
    );
  }

  clearDeliveryState(deliveryId: string): void {
    const current = this.snapshot();
    if (current?.deliveryId !== deliveryId) return;
    this.revision += 1;
    this.snapshot.set(null);
  }

  clearForStaleScope(lease: PortalSessionLease): void {
    const current = this.snapshot();
    if (!current || current.lease.epoch !== lease.epoch || this.session.isSessionLeaseCurrent(lease)) return;
    this.revision += 1;
    this.snapshot.set(null);
  }

  private async load(id: string | null, page: number): Promise<void> {
    const revision = ++this.revision;
    const lease = this.session.captureSessionLease();
    if (!lease) { this.snapshot.set(null); return; }
    const empty: DeliveryState = {
      lease,
      loading: true,
      error: null,
      refreshWarning: null,
      page: null,
      deliveryId: id,
      detail: null,
      events: [],
      receipts: [],
      receiptsError: false,
      podDocuments: [],
      podDocumentsStatus: "idle",
      liveLocation: null,
      liveLocationLoading: false,
      liveTrackingTerminal: false,
    };
    this.snapshot.set(empty);
    try {
      if (id) {
        const [detail, events, receipts] = await Promise.all([
          firstValueFrom(this.api.detail(id)),
          firstValueFrom(this.api.events(id)),
          firstValueFrom(this.readReceipts(id)),
        ]);
        if (!this.isRequestCurrent(revision, empty, lease)) return;
        const liveLocationLoading = isActiveDelivery(detail.status);
        const shouldLoadPodDocs = this.shouldReadPodDocuments(detail);
        const confirmed: DeliveryState = {
          ...empty,
          loading: false,
          detail,
          events,
          receipts: receipts ?? [],
          receiptsError: receipts === null,
          podDocumentsStatus: shouldLoadPodDocs ? "loading" : "idle",
          liveLocationLoading,
        };
        this.snapshot.set(confirmed);
        const secondaryTasks: Promise<void>[] = [];
        if (liveLocationLoading) {
          secondaryTasks.push(this.loadInitialLocation(id, confirmed, revision));
        }
        if (shouldLoadPodDocs) {
          secondaryTasks.push(this.loadInitialPodDocuments(detail, confirmed, revision));
        }
        if (secondaryTasks.length) {
          await Promise.all(secondaryTasks);
        }
      } else {
        const pageResult = await firstValueFrom(this.api.list(page));
        if (revision !== this.revision || !this.session.isSessionLeaseCurrent(lease)) return;
        this.snapshot.set({ ...empty, loading: false, page: pageResult });
      }
    } catch (error) {
      if (revision !== this.revision || !this.session.isSessionLeaseCurrent(lease)) return;
      if (error instanceof NexaApiError && error.kind === "unauthenticated") this.session.expireSessionIfCurrent(lease);
      if (error instanceof NexaApiError && error.problem?.code === "ACCESS_CONTEXT_INVALID") this.session.invalidateContextIfCurrent(lease);
      this.snapshot.set({ ...empty, loading: false, error: "Delivery information could not be loaded. Refresh with a current Buyer context." });
    }
  }

  private async loadInitialLocation(
    id: string,
    confirmed: DeliveryState,
    revision: number,
  ): Promise<void> {
    const { lease } = confirmed;
    try {
      const response = await firstValueFrom(this.api.liveLocation(id));
      if (!this.isRequestCurrent(revision, confirmed, lease)) return;
      const matchesDelivery = response.deliveryId === id;
      this.snapshot.update((state) => state ? {
        ...state,
        liveLocationLoading: false,
        liveLocation: matchesDelivery ? unexpiredLocation(response.location) : null,
        liveTrackingTerminal: !matchesDelivery,
      } : state);
    } catch (error) {
      if (!this.isRequestCurrent(revision, confirmed, lease)) return;
      this.snapshot.update((state) => state ? {
        ...state,
        liveLocationLoading: false,
        liveTrackingTerminal: isNotFound(error),
      } : state);
      if (!isNotFound(error)) this.handlePollingError(error, lease);
    }
  }

  private async loadInitialPodDocuments(
    detail: BuyerDeliveryResponse,
    confirmed: DeliveryState,
    revision: number,
  ): Promise<void> {
    const { lease } = confirmed;
    const result = await firstValueFrom(this.readPodDocuments(detail));
    if (!this.isRequestCurrent(revision, confirmed, lease)) return;
    this.snapshot.update((state) => state ? {
      ...state,
      podDocuments: result.items,
      podDocumentsStatus: result.status,
    } : state);
  }

  private canReadDocuments(): boolean {
    if (typeof this.session.state !== "function") return false;
    const sessionState = this.session.state();
    return (
      sessionState.status === "authenticated" &&
      canAccessPortalFeature(sessionState.session, PORTAL_ACCESS_RULES.documents)
    );
  }

  private shouldReadPodDocuments(detail: BuyerDeliveryResponse): boolean {
    return (
      detail.proofOfDeliveryStatus === "SEALED" &&
      Boolean(detail.proofOfDeliveryId?.trim()) &&
      this.canReadDocuments() &&
      this.documentsApi !== null
    );
  }

  private readReceipts(id: string): Observable<readonly BuyerDeliveryReceiptResponse[] | null> {
    if (typeof this.api.receipts !== "function") {
      return of([] as readonly BuyerDeliveryReceiptResponse[]);
    }
    return this.api.receipts(id).pipe(catchError(() => of(null)));
  }

  private readPodDocuments(detail: BuyerDeliveryResponse): Observable<{
    readonly status: "idle" | "ready" | "error";
    readonly items: readonly BusinessDocumentResponse[];
  }> {
    const podId = detail.proofOfDeliveryId?.trim();
    if (!this.shouldReadPodDocuments(detail) || !podId || !this.documentsApi) {
      return of({ status: "idle" as const, items: [] });
    }
    return this.documentsApi
      .list({
        page: 0,
        size: 25,
        subjectType: "PROOF_OF_DELIVERY",
        subjectId: podId,
      })
      .pipe(
        map((page) => ({
          status: "ready" as const,
          items: page.items.filter(
            (doc) =>
              doc.subjectType === "PROOF_OF_DELIVERY" &&
              doc.subjectId === podId,
          ),
        })),
        catchError(() => of({ status: "error" as const, items: [] })),
      );
  }

  private handlePollingError(error: unknown, lease: PortalSessionLease, warning?: string): boolean {
    if (!(error instanceof NexaApiError)) {
      this.markUnconfirmedRefresh(warning);
      return true;
    }
    if (error.status === 404) {
      this.snapshot.update((state) => state ? {
        ...state,
        loading: false,
        error: "This delivery is no longer available in the current Buyer context.",
        refreshWarning: null,
        page: null,
        deliveryId: null,
        detail: null,
        events: [],
        receipts: [],
        receiptsError: false,
        podDocuments: [],
        podDocumentsStatus: "idle",
        liveLocation: null,
        liveTrackingTerminal: true,
      } : null);
      return false;
    }
    if (error.kind !== "unauthenticated" && error.kind !== "forbidden") {
      this.markUnconfirmedRefresh(warning);
      return true;
    }
    if (error.kind === "unauthenticated") {
      this.session.expireSessionIfCurrent(lease);
      this.snapshot.set(null);
    } else if (error.problem?.code === "ACCESS_CONTEXT_INVALID") {
      this.session.invalidateContextIfCurrent(lease);
      this.snapshot.set(null);
    } else {
      this.snapshot.update((state) => state ? {
        ...state,
        loading: false,
        error: "Your current Buyer membership cannot read delivery information.",
        refreshWarning: null,
        page: null,
        deliveryId: null,
        detail: null,
        events: [],
        receipts: [],
        receiptsError: false,
        podDocuments: [],
        podDocumentsStatus: "idle",
        liveLocation: null,
        liveTrackingTerminal: true,
      } : null);
    }
    return false;
  }

  private markUnconfirmedRefresh(
    warning = "Latest delivery refresh could not be confirmed. Showing the last confirmed supplier snapshot.",
  ): void {
    this.snapshot.update((state) => state ? {
      ...state,
      refreshWarning: warning,
    } : null);
  }

  private isCurrent(state: DeliveryState, lease: PortalSessionLease): boolean {
    return state.lease.epoch === lease.epoch && this.session.isSessionLeaseCurrent(lease);
  }

  private isRequestCurrent(revision: number, state: DeliveryState, lease: PortalSessionLease): boolean {
    return revision === this.revision && this.isCurrent(state, lease);
  }
}

function isActiveDelivery(status: string | undefined): boolean {
  return status === "DISPATCHED" || status === "IN_TRANSIT";
}

function isNotFound(error: unknown): boolean {
  return error instanceof NexaApiError && error.status === 404;
}

function unexpiredLocation(location: BuyerDeliveryLocationSample | null): BuyerDeliveryLocationSample | null {
  if (!location) return null;
  const expiresAt = Date.parse(location.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt > Date.now() ? location : null;
}
