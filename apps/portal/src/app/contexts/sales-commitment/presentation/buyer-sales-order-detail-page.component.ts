import { DatePipe, TitleCasePipe } from "@angular/common";
import { ChangeDetectionStrategy, Component, EnvironmentInjector, OnInit, computed, inject, signal } from "@angular/core";
import { ActivatedRoute, RouterLink } from "@angular/router";
import {
  NexaBusinessDocumentsApi,
  NexaBuyerDeliveriesApi,
  NexaSalesCommitmentApi,
  type BusinessDocumentResponse,
  type BuyerDeliveryResponse,
  type SalesOrder,
} from "@nexa/api";
import {
  NexaButton,
  NexaLoadingSkeleton,
  NexaStatusChip,
  NexaSurface,
  type NexaStatusTone,
} from "nexa-ui";
import { firstValueFrom } from "rxjs";
import {
  canAccessPortalFeature,
  PORTAL_ACCESS_RULES,
} from "../../../core/portal-access-policy";
import { PortalSessionStore } from "../../tenant-access-governance/application/public-api";

interface RelatedDeliveriesState {
  readonly status: "disabled" | "loading" | "ready" | "error";
  readonly items: readonly BuyerDeliveryResponse[];
  readonly truncated: boolean;
  readonly message: string | null;
}

interface RelatedDocumentsState {
  readonly status: "disabled" | "loading" | "ready" | "error";
  readonly items: readonly BusinessDocumentResponse[];
  readonly message: string | null;
}

interface SubjectDocumentsResult {
  readonly ok: boolean;
  readonly items: readonly BusinessDocumentResponse[];
}

type SalesOrderDetailState =
  | { readonly status: "loading"; readonly order: null; readonly message: null }
  | {
      readonly status: "ready";
      readonly order: SalesOrder;
      readonly deliveries: RelatedDeliveriesState;
      readonly documents: RelatedDocumentsState;
      readonly message: null;
    }
  | { readonly status: "error"; readonly order: null; readonly message: string };

type PortalLease = NonNullable<ReturnType<PortalSessionStore["captureSessionLease"]>>;
const MAX_DELIVERY_PAGES_TO_SCAN = 4;
const LOADING_STATE: SalesOrderDetailState = { status: "loading", order: null, message: null };
const STALE_CONTEXT_STATE: SalesOrderDetailState = {
  status: "error",
  order: null,
  message: "Your Buyer context changed. Refresh after signing in to continue.",
};

@Component({
  selector: "portal-buyer-sales-order-detail-page",
  standalone: true,
  imports: [DatePipe, TitleCasePipe, NexaButton, NexaLoadingSkeleton, NexaStatusChip, NexaSurface, RouterLink],
  templateUrl: "./buyer-sales-order-detail-page.component.html",
  styleUrl: "./buyer-sales-commitment-pages.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BuyerSalesOrderDetailPageComponent implements OnInit {
  private readonly api = inject(NexaSalesCommitmentApi);
  private readonly injector = inject(EnvironmentInjector);
  private readonly sessions = inject(PortalSessionStore);
  private readonly route = inject(ActivatedRoute);
  private revision = 0;
  private readonly snapshot = signal<{ readonly state: SalesOrderDetailState; readonly lease: PortalLease | null }>({
    state: LOADING_STATE,
    lease: null,
  });
  protected readonly state = computed(() => {
    const current = this.snapshot();
    if (!current.lease) return current.state.status === "error" ? current.state : LOADING_STATE;
    return this.sessions.isSessionLeaseCurrent(current.lease) ? current.state : STALE_CONTEXT_STATE;
  });

  ngOnInit(): void {
    void this.load();
  }

  protected async refresh(): Promise<void> {
    await this.load();
  }

  protected async retryDeliveries(): Promise<void> {
    const current = this.snapshot();
    if (!current.lease || current.state.status !== "ready") return;
    if (!this.sessions.isSessionLeaseCurrent(current.lease)) return;
    const revision = this.revision;
    const order = current.state.order;
    this.updateRelated({
      deliveries: { status: "loading", items: [], truncated: false, message: null },
    }, revision, current.lease);
    const deliveries = await this.fetchOrderDeliveries(order.number);
    this.updateRelated({ deliveries }, revision, current.lease);
    if (
      this.canReadDocuments() &&
      deliveries.status === "ready" &&
      deliveries.items.some(
        (delivery) =>
          delivery.proofOfDeliveryStatus === "SEALED" &&
          Boolean(delivery.proofOfDeliveryId?.trim()),
      )
    ) {
      const documents = await this.fetchOrderDocuments(order.id, deliveries.items);
      this.updateRelated({ documents }, revision, current.lease);
    }
  }

  protected async retryDocuments(): Promise<void> {
    const current = this.snapshot();
    if (!current.lease || current.state.status !== "ready") return;
    if (!this.sessions.isSessionLeaseCurrent(current.lease)) return;
    const revision = this.revision;
    const orderId = current.state.order.id;
    const linkedDeliveries = current.state.deliveries.items;
    this.updateRelated({
      documents: { status: "loading", items: [], message: null },
    }, revision, current.lease);
    const documents = await this.fetchOrderDocuments(orderId, linkedDeliveries);
    this.updateRelated({ documents }, revision, current.lease);
  }

  protected statusTone(status: string | null | undefined): NexaStatusTone {
    switch (status) {
      case "CONFIRMED":
      case "FULFILLED":
      case "COMPLETED":
      case "DELIVERED":
      case "GENERATED":
      case "SEALED":
        return "success";
      case "PARTIAL":
      case "PARTIALLY_FULFILLED":
      case "PARTIALLY_DELIVERED":
      case "PENDING":
      case "PROCESSING":
      case "CAPTURED":
        return "warning";
      case "CANCELLED":
      case "REJECTED":
      case "FAILED":
        return "danger";
      case "DISPATCHED":
      case "IN_TRANSIT":
      case "PLANNED":
        return "info";
      default:
        return "neutral";
    }
  }

  protected isPartialDeliveryContext(
    order: SalesOrder,
    deliveries: readonly BuyerDeliveryResponse[],
  ): boolean {
    return (
      order.status === "PARTIALLY_FULFILLED" ||
      deliveries.length > 1 ||
      deliveries.some(
        (delivery) =>
          delivery.status === "PARTIAL" ||
          delivery.status === "PARTIALLY_DELIVERED",
      )
    );
  }

  private async load(): Promise<void> {
    const id = this.route.snapshot.paramMap.get("orderId");
    const lease = this.sessions.captureSessionLease();
    const revision = ++this.revision;
    if (!id || !lease) {
      this.write({ status: "error", order: null, message: "This order is unavailable in the current Buyer context." }, null);
      return;
    }
    this.write(LOADING_STATE, lease);
    try {
      const response = await firstValueFrom(this.api.getSalesOrder(id));
      if (revision !== this.revision || !this.sessions.isSessionLeaseCurrent(lease)) return;
      if (!response.body) throw new Error("Empty Sales Order response.");
      const order = response.body;
      const canReadDeliveries = this.canReadDeliveries();
      const canReadDocuments = this.canReadDocuments();
      this.write(
        {
          status: "ready",
          order,
          deliveries: canReadDeliveries
            ? { status: "loading", items: [], truncated: false, message: null }
            : { status: "disabled", items: [], truncated: false, message: null },
          documents: canReadDocuments
            ? { status: "loading", items: [], message: null }
            : { status: "disabled", items: [], message: null },
          message: null,
        },
        lease,
      );

      const [deliveries, prefetchedOrderDocs] = await Promise.all([
        canReadDeliveries
          ? this.fetchOrderDeliveries(order.number)
          : Promise.resolve<RelatedDeliveriesState>({ status: "disabled", items: [], truncated: false, message: null }),
        canReadDocuments
          ? this.fetchSubjectDocuments("SALES_ORDER", order.id)
          : Promise.resolve<SubjectDocumentsResult | null>(null),
      ]);
      const documents: RelatedDocumentsState = canReadDocuments
        ? await this.fetchOrderDocuments(
            order.id,
            deliveries.items,
            prefetchedOrderDocs ?? undefined,
          )
        : { status: "disabled", items: [], message: null };
      this.updateRelated({ deliveries, documents }, revision, lease);
    } catch {
      if (revision !== this.revision || !this.sessions.isSessionLeaseCurrent(lease)) return;
      this.write({ status: "error", order: null, message: "This order could not be loaded. Try again." }, lease);
    }
  }

  private async fetchOrderDeliveries(orderNumber: string | null | undefined): Promise<RelatedDeliveriesState> {
    const deliveriesApi = this.resolveDeliveriesApi();
    if (!deliveriesApi || !orderNumber?.trim()) {
      return { status: "ready", items: [], truncated: false, message: null };
    }
    try {
      const matches: BuyerDeliveryResponse[] = [];
      let pageIndex = 0;
      let truncated = false;
      while (pageIndex < MAX_DELIVERY_PAGES_TO_SCAN) {
        const page = await firstValueFrom(deliveriesApi.list(pageIndex));
        for (const item of page.items) {
          if (item.salesOrderNumber === orderNumber) matches.push(item);
        }
        const loadedCount = (page.page + 1) * page.size;
        if (loadedCount >= page.total || page.items.length === 0) break;
        pageIndex += 1;
        if (pageIndex >= MAX_DELIVERY_PAGES_TO_SCAN && loadedCount < page.total) {
          truncated = true;
        }
      }
      return { status: "ready", items: matches, truncated, message: null };
    } catch {
      return {
        status: "error",
        items: [],
        truncated: false,
        message: "Delivery status for this order could not be confirmed right now. Try again or check My deliveries.",
      };
    }
  }

  private async fetchSubjectDocuments(
    subjectType: "SALES_ORDER" | "PROOF_OF_DELIVERY",
    subjectId: string,
  ): Promise<SubjectDocumentsResult> {
    const documentsApi = this.resolveDocumentsApi();
    if (!documentsApi) {
      return { ok: true, items: [] };
    }
    try {
      const page = await firstValueFrom(
        documentsApi.list({
          page: 0,
          size: subjectType === "SALES_ORDER" ? 100 : 25,
          subjectType,
          subjectId,
        }),
      );
      const items = page.items.filter(
        (document) =>
          document.subjectType === subjectType &&
          document.subjectId === subjectId,
      );
      return { ok: true, items };
    } catch {
      return { ok: false, items: [] };
    }
  }

  private async fetchOrderDocuments(
    orderId: string,
    deliveries: readonly BuyerDeliveryResponse[],
    prefetchedOrderDocs?: SubjectDocumentsResult,
  ): Promise<RelatedDocumentsState> {
    const documentsApi = this.resolveDocumentsApi();
    if (!documentsApi) {
      return { status: "ready", items: [], message: null };
    }
    const orderDocs =
      prefetchedOrderDocs ?? (await this.fetchSubjectDocuments("SALES_ORDER", orderId));
    const sealedPodIds = Array.from(
      new Set(
        deliveries
          .filter(
            (delivery) =>
              delivery.proofOfDeliveryStatus === "SEALED" &&
              Boolean(delivery.proofOfDeliveryId?.trim()),
          )
          .map((delivery) => delivery.proofOfDeliveryId!.trim()),
      ),
    );
    const podResults = sealedPodIds.length
      ? await Promise.all(
          sealedPodIds.map((podId) =>
            this.fetchSubjectDocuments("PROOF_OF_DELIVERY", podId),
          ),
        )
      : [];
    if (!orderDocs.ok && !podResults.some((result) => result.ok)) {
      return {
        status: "error",
        items: [],
        message: "Order documents could not be confirmed right now. Try again or open Documents.",
      };
    }
    const deduped = new Map<string, BusinessDocumentResponse>();
    for (const document of orderDocs.items) {
      deduped.set(document.id, document);
    }
    for (const result of podResults) {
      for (const document of result.items) {
        if (!deduped.has(document.id)) {
          deduped.set(document.id, document);
        }
      }
    }
    return { status: "ready", items: Array.from(deduped.values()), message: null };
  }

  protected readonly canReadRequests = computed(() => {
    const current = this.sessions.state();
    return current.status === "authenticated" && canAccessPortalFeature(current.session, PORTAL_ACCESS_RULES.purchaseRequests);
  });

  private canReadDeliveries(): boolean {
    const sessionState = this.sessions.state();
    return (
      sessionState.status === "authenticated" &&
      canAccessPortalFeature(sessionState.session, PORTAL_ACCESS_RULES.deliveries)
    );
  }

  private canReadDocuments(): boolean {
    const sessionState = this.sessions.state();
    return (
      sessionState.status === "authenticated" &&
      canAccessPortalFeature(sessionState.session, PORTAL_ACCESS_RULES.documents)
    );
  }

  private resolveDeliveriesApi(): NexaBuyerDeliveriesApi | null {
    try {
      return this.injector.get(NexaBuyerDeliveriesApi, null);
    } catch {
      return null;
    }
  }

  private resolveDocumentsApi(): NexaBusinessDocumentsApi | null {
    try {
      return this.injector.get(NexaBusinessDocumentsApi, null);
    } catch {
      return null;
    }
  }

  private updateRelated(
    patch: Partial<{ readonly deliveries: RelatedDeliveriesState; readonly documents: RelatedDocumentsState }>,
    revision: number,
    lease: PortalLease,
  ): void {
    if (revision !== this.revision || !this.sessions.isSessionLeaseCurrent(lease)) return;
    this.snapshot.update((current) => {
      if (current.state.status !== "ready" || current.lease?.epoch !== lease.epoch) return current;
      return {
        lease,
        state: {
          ...current.state,
          ...patch,
        },
      };
    });
  }

  private write(state: SalesOrderDetailState, lease: PortalLease | null): void {
    this.snapshot.set({ state, lease });
  }
}
