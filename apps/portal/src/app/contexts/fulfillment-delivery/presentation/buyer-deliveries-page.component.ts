import { DatePipe, DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, Injector, OnInit, computed, inject, signal } from "@angular/core";
import { toObservable } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { filter, take } from "rxjs";
import {
  NexaButton,
  NexaLoadingSkeleton,
  NexaStatusChip,
  NexaSurface,
  type NexaStatusTone,
  startForegroundRefresh,
} from "nexa-ui";
import { PortalSessionStore } from "../../tenant-access-governance/application/public-api";
import { BuyerDeliveriesStore } from "../application/buyer-deliveries.store";

@Component({
  selector: "portal-buyer-deliveries",
  imports: [DatePipe, RouterLink, NexaButton, NexaLoadingSkeleton, NexaStatusChip, NexaSurface],
  styleUrl: "./buyer-deliveries-pages.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="buyer-deliveries-page" aria-labelledby="deliveries-heading">
      <header class="buyer-deliveries-page__heading">
        <div>
          <p class="buyer-deliveries-page__eyebrow">FULFILLMENT &amp; TRACKING</p>
          <h1 id="deliveries-heading">My deliveries</h1>
          <p>Delivery status and schedule reported by this supplier.</p>
        </div>
        <div class="buyer-deliveries-page__back-row">
          <a class="buyer-deliveries-page__link" routerLink="/orders">My orders</a>
          <nexa-button variant="secondary" size="compact" (click)="store.list(store.state()?.page?.page ?? 0)">Refresh deliveries</nexa-button>
        </div>
      </header>

      @if (store.state(); as state) {
        @if (state.loading) {
          <p role="status" aria-live="polite">Loading deliveries…</p>
          <nexa-loading-skeleton height="3.5rem" ariaLabel="Loading deliveries" />
        }
        @if (state.error) {
          <p class="buyer-deliveries-page__notice buyer-deliveries-page__notice--error" role="alert">{{ state.error }}</p>
        }
        @if (state.refreshWarning) {
          <p class="buyer-deliveries-page__notice buyer-deliveries-page__notice--warning" role="status">{{ state.refreshWarning }}</p>
        }
        @if (state.page; as page) {
          @if (!page.items.length) {
            <nexa-surface tone="inset">
              <p class="buyer-deliveries-page__notice">No deliveries for this account yet. Dispatched supplier deliveries will appear here automatically.</p>
            </nexa-surface>
          } @else {
            <div class="buyer-deliveries-page__toolbar">
              <label class="buyer-deliveries-page__filter">
                Filter current page by order number or status
                <input
                  type="search"
                  [value]="searchTerm()"
                  placeholder="e.g. SO- or DISPATCHED"
                  (input)="setSearch($event)"
                />
              </label>
              <span>Showing {{ filteredItems().length }} of {{ page.items.length }} on this page</span>
            </div>

            @if (!filteredItems().length) {
              <p class="buyer-deliveries-page__notice">No deliveries on this page match "{{ searchTerm() }}".</p>
            } @else {
              <div class="buyer-deliveries-page__list">
                @for (delivery of filteredItems(); track delivery.id) {
                  <nexa-surface tone="default">
                    <div class="buyer-deliveries-page__card-header">
                      <h2><a [routerLink]="['/deliveries', delivery.id]">Order {{ delivery.salesOrderNumber }}</a></h2>
                      <nexa-status-chip [tone]="statusTone(delivery.status)">{{ delivery.status.replaceAll('_', ' ') }}</nexa-status-chip>
                    </div>
                    <div class="buyer-deliveries-page__card-meta">
                      <p>Order: {{ delivery.salesOrderNumber }}</p>
                      <p>Status: {{ delivery.status }}</p>
                      <p>Scheduled: {{ delivery.scheduledAt ? (delivery.scheduledAt | date: "medium") : "Not scheduled" }}</p>
                      @if (delivery.dispatchedAt) {
                        <p>Dispatched: {{ delivery.dispatchedAt | date: "medium" }}</p>
                      }
                      @if (delivery.proofOfDeliveryStatus) {
                        <p>Proof of delivery: {{ delivery.proofOfDeliveryStatus }}</p>
                      }
                      @if (isPartialDelivery(delivery.status) && delivery.salesOrderStatus !== "COMPLETED") {
                        <p class="buyer-deliveries-page__notice buyer-deliveries-page__notice--warning" role="status">
                          Partial delivery: this order is not completed yet; remaining items stay open for follow-up.
                        </p>
                      }
                    </div>
                  </nexa-surface>
                }
              </div>
            }
          }
          <nav class="buyer-deliveries-page__pagination" aria-label="Delivery pages">
            <nexa-button variant="secondary" size="compact" [disabled]="page.page === 0" (click)="store.list(page.page - 1)">Previous deliveries</nexa-button>
            <span>Page {{ page.page + 1 }}</span>
            <nexa-button variant="secondary" size="compact" [disabled]="(page.page + 1) * page.size >= page.total" (click)="store.list(page.page + 1)">Next deliveries</nexa-button>
          </nav>
        }
      }
    </section>
  `,
})
export class BuyerDeliveriesPageComponent implements OnInit {
  protected readonly store = inject(BuyerDeliveriesStore);
  private readonly sessions = inject(PortalSessionStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);

  protected readonly searchTerm = signal("");
  protected readonly filteredItems = computed(() => {
    const items = this.store.state()?.page?.items ?? [];
    const term = this.searchTerm().trim().toLowerCase();
    if (!term) return items;
    return items.filter(
      (delivery) =>
        delivery.salesOrderNumber.toLowerCase().includes(term) ||
        delivery.status.toLowerCase().includes(term),
    );
  });

  ngOnInit(): void {
    void this.store.list();
    this.startPolling();
  }

  protected setSearch(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      this.searchTerm.set(target.value);
    }
  }

  protected isPartialDelivery(status: string): boolean {
    return status === "PARTIAL" || status === "PARTIALLY_DELIVERED";
  }

  protected statusTone(status: string): NexaStatusTone {
    switch (status) {
      case "DELIVERED":
      case "COMPLETED":
      case "SEALED":
        return "success";
      case "PARTIAL":
      case "PARTIALLY_DELIVERED":
      case "CAPTURED":
        return "warning";
      case "FAILED":
      case "CANCELLED":
        return "danger";
      case "DISPATCHED":
      case "IN_TRANSIT":
      case "PLANNED":
        return "info";
      default:
        return "neutral";
    }
  }

  private startPolling(): void {
    const lease = this.sessions.captureSessionLease();
    if (!lease) return;
    const stopWhen = toObservable(this.sessions.state, { injector: this.injector }).pipe(
      filter(() => !this.sessions.isSessionLeaseCurrent(lease)),
      take(1),
    );
    startForegroundRefresh({
      document: this.document,
      destroyRef: this.destroyRef,
      stopWhen,
      refresh: () => this.store.refreshListForPolling(lease),
    });
  }
}
