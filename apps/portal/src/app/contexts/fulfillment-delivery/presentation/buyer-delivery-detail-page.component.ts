import { DatePipe, DecimalPipe, DOCUMENT, TitleCasePipe } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, Injector, OnInit, computed, effect, inject, linkedSignal, signal } from "@angular/core";
import { takeUntilDestroyed, toObservable } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import type { BusinessDocumentResponse } from "@nexa/api";
import { filter, Subscription, take, tap } from "rxjs";
import {
  NexaButton,
  NexaLoadingSkeleton,
  NexaLogo,
  NexaStatusChip,
  NexaSurface,
  type NexaStatusTone,
  startForegroundRefresh,
} from "nexa-ui";
import { canAccessPortalFeature, PORTAL_ACCESS_RULES } from "../../../core/portal-access-policy";
import { PORTAL_DELIVERY_MAP_CONFIGURATION } from "../../../core/portal-delivery-map-configuration";
import { PortalSessionStore } from "../../tenant-access-governance/application/public-api";
import { BuyerDeliveriesStore } from "../application/buyer-deliveries.store";
import { buildBuyerDeliveryLiveMap, isCurrentLocation, locationDisplayDeadline } from "./buyer-delivery-live-map";

@Component({
  selector: "portal-buyer-delivery-detail",
  imports: [DatePipe, DecimalPipe, TitleCasePipe, RouterLink, NexaButton, NexaLoadingSkeleton, NexaLogo, NexaStatusChip, NexaSurface],
  styleUrl: "./buyer-deliveries-pages.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="buyer-deliveries-page" aria-labelledby="delivery-tracking-heading">
      <nav class="buyer-deliveries-page__back-row" aria-label="Delivery navigation">
        <a class="buyer-deliveries-page__link" routerLink="/deliveries">All deliveries</a>
        @if (canViewOrders()) {
          <a class="buyer-deliveries-page__link" routerLink="/orders">My orders</a>
        }
        @if (canViewDocuments()) {
          <a class="buyer-deliveries-page__link" routerLink="/documents">Related documents</a>
        }
      </nav>

      @if (!store.state()?.detail) {
        <header class="buyer-deliveries-page__heading">
          <div>
            <p class="buyer-deliveries-page__eyebrow">DELIVERY TRACKING</p>
            <h1 id="delivery-tracking-heading">Delivery tracking</h1>
          </div>
          <nexa-button variant="secondary" size="compact" (click)="refresh()">Refresh delivery</nexa-button>
        </header>
      }

      @if (store.state(); as state) {
        @if (state.loading) {
          <p role="status" aria-live="polite">Loading delivery…</p>
          <nexa-loading-skeleton height="3.5rem" ariaLabel="Loading delivery" />
        }
        @if (state.error) {
          <p class="buyer-deliveries-page__notice buyer-deliveries-page__notice--error" role="alert">{{ state.error }}</p>
        }
        @if (state.refreshWarning) {
          <p class="buyer-deliveries-page__notice buyer-deliveries-page__notice--warning" role="status">{{ state.refreshWarning }}</p>
        }
        @if (state.detail; as delivery) {
          @if (isPartialDelivery(delivery.status) && delivery.salesOrderStatus !== "COMPLETED") {
            <p class="buyer-deliveries-page__notice buyer-deliveries-page__notice--warning" role="status">
              Partial delivery reported by the supplier: this order is not completed yet; only part of the order was delivered in this shipment, and remaining items remain open for follow-up on the Sales Order.
            </p>
          }

          <section class="delivery-map-hero" data-testid="delivery-map-hero" aria-labelledby="delivery-tracking-heading">
            <div class="delivery-hero__map-stage">
              @if (isTrackable(delivery.status)) {
                @if (state.liveTrackingTerminal) {
                  <div class="delivery-hero__map-fallback" role="status">
                    <div class="delivery-hero__fallback-badge" aria-hidden="true">
                      <svg class="delivery-hero__compass-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="9" />
                        <polygon points="15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6 15.5 8.5" />
                      </svg>
                    </div>
                    <nexa-logo variant="primary" [decorative]="true" class="delivery-hero__fallback-logo" />
                    <p class="delivery-hero__fallback-title">Live location is no longer available for this delivery.</p>
                    <p class="delivery-hero__fallback-note">{{ nonTrackableLocationNote(delivery.status) }}</p>
                  </div>
                } @else if (state.liveLocationLoading) {
                  <div class="delivery-hero__map-fallback" role="status">
                    <div class="delivery-hero__fallback-badge" aria-hidden="true">
                      <svg class="delivery-hero__compass-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="9" />
                        <polygon points="15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6 15.5 8.5" />
                      </svg>
                    </div>
                    <nexa-logo variant="primary" [decorative]="true" class="delivery-hero__fallback-logo" />
                    <p class="delivery-hero__fallback-title">Checking the latest driver location…</p>
                    <p class="delivery-hero__fallback-note">Delivery status and history remain available while we check for updates.</p>
                  </div>
                } @else if (currentLocation()) {
                  @if (mapConfiguration; as configuration) {
                    @if (liveMap(); as map) {
                      @if (mapTileFailed().failed) {
                        <div class="delivery-hero__map-fallback" role="status">
                          <div class="delivery-hero__fallback-badge" aria-hidden="true">
                            <svg class="delivery-hero__compass-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                              <circle cx="12" cy="12" r="9" />
                              <polygon points="15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6 15.5 8.5" />
                            </svg>
                          </div>
                          <nexa-logo variant="primary" [decorative]="true" class="delivery-hero__fallback-logo" />
                          <p class="delivery-hero__fallback-title">The map could not load. Delivery status and history remain available.</p>
                          <div class="delivery-hero__attribution delivery-hero__attribution--inline">
                            @if (configuration.attributionUrl; as attributionUrl) {
                              <a class="delivery-hero__attribution-link" [href]="attributionUrl" target="_blank" rel="noreferrer">{{ configuration.attribution }}</a>
                            } @else {
                              <span>{{ configuration.attribution }}</span>
                            }
                          </div>
                        </div>
                      } @else {
                        <div class="delivery-live-map" role="img" aria-label="Map showing latest authorized driver location">
                          @for (tile of map.tiles; track tile.key) {
                            <img [src]="tile.url" alt="" loading="lazy" referrerpolicy="strict-origin" [style.gridColumn]="tile.column" [style.gridRow]="tile.row" (error)="markMapTileFailure(tile.key)" />
                          }
                          <span class="delivery-live-marker" [style.left.%]="map.markerLeftPercent" [style.top.%]="map.markerTopPercent">
                            <span class="delivery-live-accuracy" [style.width.px]="map.accuracyDiameterPixels" [style.height.px]="map.accuracyDiameterPixels"></span>
                          </span>
                        </div>
                        <div class="delivery-hero__map-vignette" aria-hidden="true"></div>
                        <div class="delivery-hero__attribution">
                          @if (configuration.attributionUrl; as attributionUrl) {
                            <a class="delivery-hero__attribution-link" [href]="attributionUrl" target="_blank" rel="noreferrer">{{ configuration.attribution }}</a>
                          } @else {
                            <span>{{ configuration.attribution }}</span>
                          }
                        </div>
                      }
                    } @else {
                      <div class="delivery-hero__map-fallback" role="status">
                        <div class="delivery-hero__fallback-badge" aria-hidden="true">
                          <svg class="delivery-hero__compass-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                            <circle cx="12" cy="12" r="9" />
                            <polygon points="15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6 15.5 8.5" />
                          </svg>
                        </div>
                        <nexa-logo variant="primary" [decorative]="true" class="delivery-hero__fallback-logo" />
                        <p class="delivery-hero__fallback-title">The map is unavailable. Delivery status and history remain available.</p>
                      </div>
                    }
                  } @else {
                    <div class="delivery-hero__map-fallback" role="status">
                      <div class="delivery-hero__fallback-badge" aria-hidden="true">
                        <svg class="delivery-hero__compass-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                          <circle cx="12" cy="12" r="9" />
                          <polygon points="15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6 15.5 8.5" />
                        </svg>
                      </div>
                      <nexa-logo variant="primary" [decorative]="true" class="delivery-hero__fallback-logo" />
                      <p class="delivery-hero__fallback-title">The map is unavailable. Delivery status and history remain available.</p>
                    </div>
                  }
                } @else if (state.liveLocation) {
                  <div class="delivery-hero__map-fallback" data-testid="delivery-location-stale" role="status">
                    <div class="delivery-hero__fallback-badge" aria-hidden="true">
                      <svg class="delivery-hero__compass-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="9" />
                        <polygon points="15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6 15.5 8.5" />
                      </svg>
                    </div>
                    <nexa-logo variant="primary" [decorative]="true" class="delivery-hero__fallback-logo" />
                    <p class="delivery-hero__fallback-title">The last driver location is no longer current. Follow this delivery in its history.</p>
                  </div>
                } @else {
                  <div class="delivery-hero__map-fallback" data-testid="delivery-location-unavailable" role="status">
                    <div class="delivery-hero__fallback-badge" aria-hidden="true">
                      <svg class="delivery-hero__compass-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="12" cy="12" r="9" />
                        <polygon points="15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6 15.5 8.5" />
                      </svg>
                    </div>
                    <nexa-logo variant="primary" [decorative]="true" class="delivery-hero__fallback-logo" />
                    <p class="delivery-hero__fallback-title">Live location is unavailable. Follow this delivery in its history.</p>
                  </div>
                }
              } @else {
                <div class="delivery-hero__map-fallback" role="status">
                  <div class="delivery-hero__fallback-badge" aria-hidden="true">
                    <svg class="delivery-hero__compass-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="12" cy="12" r="9" />
                      <polygon points="15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6 15.5 8.5" />
                    </svg>
                  </div>
                  <nexa-logo variant="primary" [decorative]="true" class="delivery-hero__fallback-logo" />
                  <p class="delivery-hero__fallback-title">Live location is no longer available for this delivery.</p>
                  <p class="delivery-hero__fallback-note">{{ nonTrackableLocationNote(delivery.status) }}</p>
                </div>
              }
            </div>

            <div class="delivery-hero__summary">
              <header class="delivery-hero__header">
                <div class="delivery-hero__eyebrow-row">
                  <p class="buyer-deliveries-page__eyebrow">{{ isTrackable(delivery.status) ? "LIVE TRACKING" : "DELIVERY TRACKING" }}</p>
                  <nexa-status-chip [tone]="statusTone(delivery.status)">{{ delivery.status.replaceAll('_', ' ') | titlecase }}</nexa-status-chip>
                </div>
                <h1 id="delivery-tracking-heading">Delivery tracking</h1>
                <p class="delivery-hero__order">Order {{ delivery.salesOrderNumber }}</p>
                <p class="delivery-hero__updated">Last delivery update <time [attr.datetime]="delivery.updatedAt">{{ delivery.updatedAt | date: "medium" }}</time></p>
              </header>

              <div class="delivery-hero__meta">
                <div class="delivery-hero__destination">
                  <span class="delivery-hero__meta-label">Destination</span>
                  <strong class="delivery-hero__meta-value">{{ delivery.destination ?? "Not available" }}</strong>
                </div>
                @if (isTrackable(delivery.status) && !state.liveTrackingTerminal && currentLocation(); as location) {
                  <p class="delivery-hero__location-pill" role="status">
                    Driver location recorded
                    <time [attr.datetime]="location.capturedAt">{{ location.capturedAt | date: "medium" }}</time>
                    · accuracy ±{{ location.accuracyMeters | number: "1.0-0" }} m
                  </p>
                }
              </div>

              <div class="delivery-hero__actions">
                @if (delivery.proofOfDeliveryStatus === "SEALED" && canViewDocuments() && generatedPodDocument(state.podDocuments); as podDoc) {
                  <nexa-button variant="primary" size="compact" [routerLink]="'/documents/' + podDoc.id">Open proof of delivery</nexa-button>
                  <nexa-button variant="secondary" size="compact" (click)="refresh()">Refresh delivery</nexa-button>
                } @else {
                  <nexa-button variant="primary" size="compact" (click)="refresh()">Refresh delivery</nexa-button>
                  @if (canViewOrders()) {
                    <nexa-button variant="quiet" size="compact" routerLink="/orders">My orders</nexa-button>
                  }
                }
              </div>
            </div>
          </section>

          <div class="delivery-detail-grid">
            <nexa-surface tone="default">
              <div class="buyer-deliveries-page__card-header">
                <h2>Delivery summary</h2>
                <nexa-status-chip [tone]="statusTone(delivery.status)">{{ delivery.status.replaceAll('_', ' ') | titlecase }}</nexa-status-chip>
              </div>
              <dl class="buyer-deliveries-page__facts">
                <div><dt>Destination</dt><dd>{{ delivery.destination ?? "Not available" }}</dd></div>
                <div><dt>Scheduled</dt><dd>{{ delivery.scheduledAt ? (delivery.scheduledAt | date: "medium") : "Not scheduled" }}</dd></div>
                <div><dt>Dispatched</dt><dd>{{ delivery.dispatchedAt ? (delivery.dispatchedAt | date: "medium") : "Not available" }}</dd></div>
                <div><dt>Delivered</dt><dd>{{ delivery.deliveredAt ? (delivery.deliveredAt | date: "medium") : "Not available" }}</dd></div>
                <div><dt>Proof of delivery</dt><dd>{{ delivery.proofOfDeliveryStatus ? (delivery.proofOfDeliveryStatus.replaceAll("_", " ") | titlecase) : "Not available" }}</dd></div>
              </dl>
              <details class="nexa-references">
                <summary>Delivery references</summary>
                <dl class="buyer-deliveries-page__facts">
                  <div><dt>Delivery ID</dt><dd>{{ delivery.id }}</dd></div>
                  @if (delivery.proofOfDeliveryId) {
                    <div><dt>Proof of delivery ID</dt><dd>{{ delivery.proofOfDeliveryId }}</dd></div>
                  }
                </dl>
              </details>
            </nexa-surface>

            <nexa-surface tone="default">
              <h2>Delivery history</h2>
              @if (!state.events.length) {
                <p class="buyer-deliveries-page__notice">No delivery events available yet.</p>
              } @else {
                <ol class="buyer-deliveries-page__timeline">
                  @for (event of state.events; track $index) {
                    <li>
                      <strong>{{ eventLabel(event.type) ?? (event.type.replaceAll('_', ' ') | titlecase) }}</strong>
                      <time [attr.datetime]="event.occurredAt">{{ event.occurredAt | date: "medium" }}</time>
                    </li>
                  }
                </ol>
              }
            </nexa-surface>
          </div>

          @if (state.receipts.length > 0 || state.receiptsError) {
            <nexa-surface tone="default" aria-labelledby="buyer-receipt-heading">
              <h2 id="buyer-receipt-heading">Buyer receipt</h2>
              @if (state.receiptsError && !state.receipts.length) {
                <p class="buyer-deliveries-page__notice" role="status">
                  Buyer receipt records could not be confirmed right now. Refresh delivery to check again.
                </p>
              } @else if (state.receipts.length) {
                <ol class="buyer-deliveries-page__receipts" data-testid="buyer-delivery-receipts-list">
                  @for (receipt of state.receipts; track receipt.id) {
                    <li class="buyer-deliveries-page__receipt-card">
                      <div class="buyer-deliveries-page__card-header">
                        <nexa-status-chip [tone]="receipt.decision === 'ACCEPTED' ? 'success' : 'warning'">
                          {{ receipt.decision === "ACCEPTED" ? "Confirmed receipt" : "Discrepancy reported" }}
                        </nexa-status-chip>
                        <time [attr.datetime]="receipt.occurredAt">{{ receipt.occurredAt | date: "medium" }}</time>
                      </div>
                      <p class="buyer-deliveries-page__receipt-meta">
                        Accepted quantity: <strong>{{ receipt.acceptedQuantity }}</strong>
                        · Delivered by driver: {{ receipt.driverDeliveredQuantity }}
                      </p>
                      @if (receipt.reason) {
                        <p class="buyer-deliveries-page__receipt-meta">Reason: {{ receipt.reason }}</p>
                      }
                      <details class="nexa-references">
                        <summary>Receipt references</summary>
                        <dl class="buyer-deliveries-page__facts">
                          <div><dt>Receipt ID</dt><dd>{{ receipt.id }}</dd></div>
                          <div><dt>Attempt ID</dt><dd>{{ receipt.attemptId }}</dd></div>
                        </dl>
                      </details>
                    </li>
                  }
                </ol>
              }
            </nexa-surface>
          }

          @if (delivery.proofOfDeliveryStatus === "SEALED" && delivery.proofOfDeliveryId && canViewDocuments()) {
            <nexa-surface tone="default" aria-labelledby="buyer-pod-document-heading" data-testid="buyer-pod-document-section">
              <div class="buyer-deliveries-page__card-header">
                <h2 id="buyer-pod-document-heading">Proof of delivery document</h2>
                <nexa-button variant="secondary" size="compact" (click)="refresh()">Refresh document</nexa-button>
              </div>
              @if (state.podDocumentsStatus === "loading") {
                <p role="status">Checking authorized proof of delivery document…</p>
              } @else if (state.podDocumentsStatus === "error") {
                <p class="buyer-deliveries-page__notice buyer-deliveries-page__notice--warning" role="status">
                  Proof of delivery document could not be checked right now. Refresh to try again.
                </p>
              } @else if (generatedPodDocument(state.podDocuments); as podDoc) {
                <div class="buyer-deliveries-page__pod-doc">
                  <div>
                    <div class="buyer-deliveries-page__card-header">
                      <strong>Proof of delivery ({{ podDoc.format }})</strong>
                      <nexa-status-chip tone="success">Available</nexa-status-chip>
                    </div>
                    <p class="buyer-deliveries-page__receipt-meta">
                      @if (podDoc.documentNumber) {
                        {{ podDoc.documentNumber }} ·
                      }
                      @if (podDoc.generatedAt) {
                        Generated {{ podDoc.generatedAt | date: "medium" }}
                      } @else {
                        Ready to view and download
                      }
                    </p>
                  </div>
                  <a class="buyer-deliveries-page__link" [routerLink]="['/documents', podDoc.id]">Open proof of delivery</a>
                </div>
              } @else if (hasFailedPodDocument(state.podDocuments)) {
                <p class="buyer-deliveries-page__notice buyer-deliveries-page__notice--warning" role="status">
                  The proof of delivery document could not be generated yet. Refresh to check again or open Related documents.
                </p>
              } @else {
                <p class="buyer-deliveries-page__notice" role="status">
                  Proof of delivery is sealed. The authorized PDF document is still being generated and will appear here once ready.
                </p>
              }
            </nexa-surface>
          }
        }
      }
    </section>
  `,
})
export class BuyerDeliveryDetailPageComponent implements OnInit {
  protected readonly store = inject(BuyerDeliveriesStore);
  protected readonly mapConfiguration = inject(PORTAL_DELIVERY_MAP_CONFIGURATION);
  private readonly route = inject(ActivatedRoute);
  private readonly sessions = inject(PortalSessionStore);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly document = inject(DOCUMENT);
  private readonly locationSample = computed(() => this.store.state()?.liveLocation ?? null);
  private readonly expiryCheckedAt = signal(0);
  private polling?: Subscription;
  private id = "";

  protected readonly currentLocation = computed(() => {
    const location = this.locationSample();
    const now = Math.max(this.expiryCheckedAt(), Date.now());
    return location && isCurrentLocation(location, now) ? location : null;
  });

  protected readonly liveMap = computed(() => {
    const location = this.currentLocation();
    return location ? buildBuyerDeliveryLiveMap(location, this.mapConfiguration) : null;
  });

  private readonly mapGrid = computed(() => {
    const map = this.liveMap();
    return map ? `${this.store.state()?.deliveryId}:${map.tiles.map((tile) => tile.key).join(",")}` : null;
  });

  protected readonly mapTileFailed = linkedSignal(() => ({ grid: this.mapGrid(), failed: false }));

  protected readonly canViewOrders = computed(() => {
    const state = this.sessions.state();
    return (
      state.status === "authenticated" &&
      canAccessPortalFeature(state.session, PORTAL_ACCESS_RULES.orders)
    );
  });

  protected readonly canViewDocuments = computed(() => {
    const state = this.sessions.state();
    return (
      state.status === "authenticated" &&
      canAccessPortalFeature(state.session, PORTAL_ACCESS_RULES.documents)
    );
  });

  constructor() {
    effect((onCleanup) => {
      const location = this.locationSample();
      const windowRef = this.document.defaultView;
      if (!location || !windowRef || !isCurrentLocation(location)) return;

      const expiry = locationDisplayDeadline(location);
      let timeout: number;
      const checkExpiry = () => {
        const now = Date.now();
        const remaining = expiry - now;
        if (remaining <= 0) this.expiryCheckedAt.set(now);
        else timeout = windowRef.setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
      };
      checkExpiry();
      onCleanup(() => windowRef.clearTimeout(timeout));
    });

    this.destroyRef.onDestroy(() => {
      this.polling?.unsubscribe();
      if (this.id) this.store.clearDeliveryState(this.id);
    });
  }

  ngOnInit(): void {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      this.polling?.unsubscribe();
      if (this.id) this.store.clearDeliveryState(this.id);
      this.id = params.get("id") ?? "";
      if (!this.id) return;
      void this.store.detail(this.id);
      this.startPolling(this.id);
    });
  }

  protected refresh(): void {
    this.mapTileFailed.set({ grid: this.mapGrid(), failed: false });
    if (this.id) void this.store.detail(this.id);
  }

  protected isTrackable(status: string): boolean {
    return status === "DISPATCHED" || status === "IN_TRANSIT";
  }

  protected isPartialDelivery(status: string): boolean {
    return status === "PARTIAL" || status === "PARTIALLY_DELIVERED";
  }

  protected eventLabel(type: string): string | null {
    switch (type) {
      case "ATTEMPT_FAILED": return "Delivery attempt failed. A new attempt is possible.";
      case "ATTEMPT_REFUSED":
      case "ATTEMPT_REJECTED": return "Delivery refused";
      case "ATTEMPT_ABSENT": return "No one was available to receive the order";
      case "ATTEMPT_UNDELIVERED": return "Goods not delivered";
      default: return null;
    }
  }

  protected nonTrackableLocationNote(status: string): string {
    if (this.isPartialDelivery(status)) {
      return "Partial delivery reported. Review the delivery summary, buyer receipt, and timeline for open items.";
    }
    if (status === "DELIVERED" || status === "COMPLETED") {
      return "This delivery is complete. Review delivery history, buyer receipt, and proof of delivery below.";
    }
    if (status === "FAILED") {
      return "Delivery was unsuccessful. Check the latest attempt below and contact your supplier about next steps.";
    }
    if (status === "CANCELLED") {
      return "This delivery is closed. Review delivery history and status details below.";
    }
    return "Follow the delivery summary and timeline for the latest updates.";
  }

  protected generatedPodDocument(
    documents: readonly BusinessDocumentResponse[] | undefined,
  ): BusinessDocumentResponse | null {
    return documents?.find(
      (doc) => doc.documentType === "POD_REPORT" && doc.status === "GENERATED",
    ) ?? null;
  }

  protected hasFailedPodDocument(
    documents: readonly BusinessDocumentResponse[] | undefined,
  ): boolean {
    return documents?.some((doc) => doc.documentType === "POD_REPORT" && doc.status === "FAILED") ?? false;
  }

  protected markMapTileFailure(tileKey: string): void {
    if (this.liveMap()?.tiles.some((tile) => tile.key === tileKey)) {
      this.mapTileFailed.set({ grid: this.mapGrid(), failed: true });
    }
  }

  protected statusTone(status: string): NexaStatusTone {
    switch (status) {
      case "DELIVERED":
      case "COMPLETED":
      case "SEALED":
      case "GENERATED":
      case "ACCEPTED":
        return "success";
      case "PARTIAL":
      case "PARTIALLY_DELIVERED":
      case "CAPTURED":
      case "DISPUTED":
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

  private startPolling(id: string): void {
    const lease = this.sessions.captureSessionLease();
    if (!lease) return;
    const stopWhen = toObservable(this.sessions.state, { injector: this.injector }).pipe(
      filter(() => !this.sessions.isSessionLeaseCurrent(lease)),
      take(1),
      tap(() => this.store.clearForStaleScope(lease)),
    );
    this.polling = startForegroundRefresh({
      document: this.document,
      destroyRef: this.destroyRef,
      stopWhen,
      refresh: () => this.store.refreshDetailForPolling(id, lease),
    });
  }
}
