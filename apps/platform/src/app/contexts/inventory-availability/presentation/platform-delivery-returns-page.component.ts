import { DatePipe } from "@angular/common";
import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { RouterLink } from "@angular/router";
import type {
  WarehouseDeliveryReturnCandidate,
  WarehouseDeliveryReturnDecision,
  WarehouseDeliveryReturnReceipt,
} from "@nexa/api";
import { NexaButton, NexaStatusChip, NexaSurface } from "nexa-ui";
import { PlatformDeliveryReturnsStore } from "../application/platform-delivery-returns.store";

const DECISIONS = [
  { value: "RELEASE", label: "Release to sellable stock" },
  { value: "WASTE", label: "Record disposal" },
  { value: "RETURN_TO_SUPPLIER", label: "Record return to supplier" },
] as const;

type Selection =
  | { readonly type: "candidate"; readonly row: WarehouseDeliveryReturnCandidate }
  | { readonly type: "receipt"; readonly row: WarehouseDeliveryReturnReceipt };

@Component({
  selector: "platform-delivery-returns-page",
  imports: [DatePipe, FormsModule, RouterLink, NexaButton, NexaStatusChip, NexaSurface],
  providers: [PlatformDeliveryReturnsStore],
  templateUrl: "./platform-delivery-returns-page.component.html",
  styleUrl: "./platform-delivery-returns-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformDeliveryReturnsPageComponent {
  protected readonly store = inject(PlatformDeliveryReturnsStore);
  private readonly selection = signal<Selection | null>(null);
  protected readonly quantity = signal("");
  protected readonly reason = signal("");
  protected readonly decision = signal<WarehouseDeliveryReturnDecision | "">("");
  protected readonly statusLabel = {
    HOLD: "HOLD",
    RELEASED: "Released",
    WASTED: "Disposed",
    RETURNED_TO_SUPPLIER: "Returned to supplier",
  };
  protected readonly locked = computed(() => this.store.reading() || this.store.sending() || this.store.pending() !== null);
  protected readonly activeSelection = computed(() => {
    const selected = this.selection();
    const page = this.store.result();
    if (!selected || !page) return null;
    // Review a fresh row before issuing a new command after any reload.
    return selected.type === "candidate"
      ? page.candidates.includes(selected.row) && this.store.hasPermission("inventory.receive") ? selected : null
      : page.receipts.includes(selected.row) && this.availableDecisions(selected.row).length ? selected : null;
  });

  protected availableDecisions(receipt: WarehouseDeliveryReturnReceipt) {
    return DECISIONS.filter(({ value }) => this.store.canDecide(receipt, value));
  }

  protected select(selection: Selection | null): void {
    this.selection.set(selection);
    this.quantity.set("");
    this.reason.set("");
    this.decision.set("");
    this.store.error.set("");
  }

  protected async submit(selection: Selection): Promise<void> {
    if (this.locked() || this.activeSelection() !== selection) return;
    const decision = this.decision();
    const saved = selection.type === "candidate"
      ? await this.store.receive(selection.row, this.quantity(), this.reason())
      : decision && await this.store.dispose(selection.row, decision, this.reason());
    if (saved) this.select(null);
  }

  protected async retry(): Promise<void> {
    if (await this.store.retry()) this.select(null);
  }
}
