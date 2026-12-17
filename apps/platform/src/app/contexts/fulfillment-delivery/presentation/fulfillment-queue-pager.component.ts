import { ChangeDetectionStrategy, Component, computed, input, output } from "@angular/core";
import { NexaButton } from "nexa-ui";

@Component({
  selector: "platform-fulfillment-queue-pager",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NexaButton],
  template: `
    @if (pages() > 1) {
      <nav [attr.aria-label]="label()">
        <nexa-button variant="quiet" size="compact" [disabled]="locked() || page() === 0"
          (click)="move.emit(-1)"><i class="pi pi-angle-left" aria-hidden="true"></i> Previous</nexa-button>
        <span>Page {{ page() + 1 }} of {{ pages() }}</span>
        <nexa-button variant="quiet" size="compact" [disabled]="locked() || page() + 1 >= pages()"
          (click)="move.emit(1)">Next <i class="pi pi-angle-right" aria-hidden="true"></i></nexa-button>
      </nav>
    }
  `,
  styles: `
    nav { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap;
      gap: var(--nexa-space-2); border-top: 1px solid var(--nexa-color-border-default);
      padding-top: var(--nexa-space-2); }
    span { color: var(--nexa-color-text-secondary); font-size: var(--nexa-font-size-xs); }
  `,
})
export class FulfillmentQueuePagerComponent {
  readonly label = input.required<string>();
  readonly page = input.required<number>();
  readonly size = input.required<number>();
  readonly total = input.required<number>();
  readonly locked = input(false);
  readonly move = output<-1 | 1>();
  protected readonly pages = computed(() => this.size() > 0 ? Math.ceil(this.total() / this.size()) : 0);
}
