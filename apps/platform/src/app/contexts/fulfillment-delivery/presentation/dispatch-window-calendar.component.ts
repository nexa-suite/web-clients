import { DatePipe } from "@angular/common";
import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output } from "@angular/core";

type WindowField = "windowStart" | "windowEnd";
type DateTimeParts = readonly [date: string, time: string];

function dateKey(value: Date): string {
  return [
    String(value.getFullYear()).padStart(4, "0"),
    String(value.getMonth() + 1).padStart(2, "0"),
    String(value.getDate()).padStart(2, "0"),
  ].join("-");
}

function dateWithOffset(key: string, offset: number): Date {
  const date = new Date(key + "T12:00");
  date.setDate(date.getDate() + offset);
  return date;
}

function parts(value: string): DateTimeParts {
  const [date = "", time = ""] = value.split("T");
  return [date, time];
}

@Component({
  selector: "platform-dispatch-window-calendar",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DatePipe],
  templateUrl: "./dispatch-window-calendar.component.html",
  styleUrl: "./dispatch-window-calendar.component.scss",
})
export class DispatchWindowCalendarComponent {
  readonly start = input.required<string>();
  readonly end = input.required<string>();
  readonly locked = input(false);
  readonly windowEdit = output<{ field: WindowField; value: string }>();

  protected readonly startParts = computed(() => parts(this.start()));
  protected readonly endParts = computed(() => parts(this.end()));
  protected readonly firstDay = linkedSignal<string, string>({
    source: () => this.startParts()[0],
    computation: (selected, previous) => {
      const first = previous?.value;
      if (first && (!selected || (selected >= first && selected <= dateKey(dateWithOffset(first, 6))))) {
        return first;
      }
      return selected || dateKey(new Date());
    },
  });
  protected readonly days = computed(() =>
    Array.from({ length: 7 }, (_, index) => {
      const date = dateWithOffset(this.firstDay(), index);
      return { date, key: dateKey(date) };
    }),
  );
  protected readonly endPrecedesStart = computed(() => {
    const start = Date.parse(this.start());
    const end = Date.parse(this.end());
    return Number.isFinite(start) && Number.isFinite(end) && end <= start;
  });

  protected moveWeek(offset: -7 | 7): void {
    this.firstDay.update(key => dateKey(dateWithOffset(key, offset)));
  }

  protected chooseDate(key: string): void {
    const [startDay, startTime] = this.startParts();
    const [endDay, endTime] = this.endParts();
    this.windowEdit.emit({ field: "windowStart", value: key + "T" + startTime });
    if (!endDay || endDay === startDay) {
      this.windowEdit.emit({ field: "windowEnd", value: key + "T" + endTime });
    }
  }

  protected edit(field: WindowField, part: 0 | 1, value: string): void {
    const [date, time] = field === "windowStart" ? this.startParts() : this.endParts();
    const updated = part === 0 ? value + "T" + time : date + "T" + value;
    this.windowEdit.emit({ field, value: updated });
  }
}
