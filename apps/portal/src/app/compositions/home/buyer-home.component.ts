import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { rxResource } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { NexaBuyerCatalogApi, NexaSalesCommitmentApi } from "@nexa/api";
import { NexaLoadingSkeleton, NexaStatusChip } from "nexa-ui";
import { map } from "rxjs";
import { mapBuyerCatalogItem, type BuyerCatalogItem } from "../../contexts/catalog-commercial-policy/application/public-api";
import { BuyerRequestSelectionStore } from "../../contexts/sales-commitment/application/public-api";
import { PortalSessionStore } from "../../contexts/tenant-access-governance/application/public-api";
import { canAccessPortalFeature, PORTAL_ACCESS_RULES, type PortalAccessRule } from "../../core/portal-access-policy";

@Component({
  selector: "portal-buyer-home",
  imports: [RouterLink, NexaLoadingSkeleton, NexaStatusChip],
  templateUrl: "./buyer-home.component.html",
  styleUrl: "./buyer-home.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BuyerHomeComponent {
  private readonly session = inject(PortalSessionStore);
  private readonly catalog = inject(NexaBuyerCatalogApi);
  private readonly sales = inject(NexaSalesCommitmentApi);
  protected readonly selection = inject(BuyerRequestSelectionStore);
  protected readonly catalogScope = computed(() => this.scopeFor(PORTAL_ACCESS_RULES.catalog));
  protected readonly requestScope = computed(() => this.scopeFor(PORTAL_ACCESS_RULES.purchaseRequests));
  protected readonly draftScope = computed(() => this.scopeFor(PORTAL_ACCESS_RULES.purchaseRequestDraft));
  protected readonly workspaceName = computed(() => this.session.session()?.workspace?.workspaceName);
  private readonly feedback = signal<{ scope: number; text: string } | null>(null);
  protected readonly message = computed(() => {
    const latest = this.feedback();
    return latest?.scope === this.draftScope() ? latest?.text : null;
  });

  protected readonly categories = rxResource({
    params: this.catalogScope,
    stream: () => this.catalog.filterOptions("category", "", 0, 3).pipe(map(page => page.items)),
  });
  protected readonly products = rxResource({
    params: this.catalogScope,
    stream: () => this.catalog.listCatalog({ page: 0, size: 4, sort: "itemName", direction: "asc" })
      .pipe(map(page => page.items.map(mapBuyerCatalogItem))),
  });
  protected readonly requests = rxResource({
    params: this.requestScope,
    stream: () => this.sales.listPurchaseRequests({ page: 0, size: 2, sort: "createdAt,desc" })
      .pipe(map(page => page.items)),
  });

  protected add(item: BuyerCatalogItem): void {
    const scope = this.draftScope();
    if (scope === undefined || !this.products.hasValue() || !this.products.value().includes(item)) return;
    const result = this.selection.add(item);
    const text = result === "line-limit" ? "Your selection already contains 100 products."
      : result === "unavailable" || result === "no-session" ? "This item could not be added."
      : item.itemName + " added to your request.";
    this.feedback.set({ scope, text });
  }

  private scopeFor(rule: PortalAccessRule): number | undefined {
    const current = this.session.state();
    return current.status === "authenticated" && canAccessPortalFeature(current.session, rule)
      ? this.session.captureSessionLease()?.epoch : undefined;
  }
}
