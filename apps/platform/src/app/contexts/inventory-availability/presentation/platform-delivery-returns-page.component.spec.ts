import { signal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import {
  NexaApiError,
  NexaWarehouseInventoryApi,
  type WarehouseDeliveryReturnCandidate,
  type WarehouseDeliveryReturnPage,
  type WarehouseDeliveryReturnReceipt,
} from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
} from "../../tenant-access-governance/application/public-api";
import { PlatformDeliveryReturnsPageComponent } from "./platform-delivery-returns-page.component";

const CANDIDATE: WarehouseDeliveryReturnCandidate = {
  attemptId: "attempt",
  allocationLineId: "line",
  orderNumber: "SO-618",
  warehouseName: "Main cold storage",
  batchNumber: "LOT-203",
  skuCode: "MOLDE",
  unit: "UNIT",
  maximumQuantity: 3,
};

const HELD: WarehouseDeliveryReturnReceipt = {
  ...CANDIDATE,
  id: "return",
  quantity: 2,
  status: "HOLD",
  version: 0,
  reason: "Inspected boxes",
  receivedAt: "2026-12-14T16:00:00Z",
  releaseAllowed: true,
};

function page(candidates: readonly WarehouseDeliveryReturnCandidate[], receipts: readonly WarehouseDeliveryReturnReceipt[]) {
  return of<WarehouseDeliveryReturnPage>({ candidates, receipts, hasNext: false });
}

describe("PlatformDeliveryReturnsPageComponent", () => {
  let fixture: ComponentFixture<PlatformDeliveryReturnsPageComponent>;
  const initialLease: PlatformSessionLease = {
    epoch: 1,
    scope: { tenantId: "tenant-a", workspaceId: "work-a", membershipId: "member-a", userId: "user", surface: "PLATFORM" },
  };
  const lease = signal<PlatformSessionLease | null>(initialLease);
  const permissions = signal<string[]>([]);
  const list = vi.fn();
  const receive = vi.fn();
  const dispose = vi.fn();

  beforeEach(() => {
    lease.set(initialLease);
    permissions.set(["inventory.read", "inventory.receive", "inventory.release", "inventory.waste"]);
    list.mockReset().mockReturnValue(page([CANDIDATE], []));
    receive.mockReset();
    dispose.mockReset();
    TestBed.configureTestingModule({
      imports: [PlatformDeliveryReturnsPageComponent],
      providers: [
        provideRouter([]),
        { provide: NexaWarehouseInventoryApi, useValue: {
          listDeliveryReturns: list, receiveDeliveryReturn: receive, disposeDeliveryReturn: dispose,
        } },
        { provide: PlatformSessionStore, useValue: {
          state: () => ({ status: "authenticated", session: { membership: { permissions: permissions() } } }),
          captureSessionLease: () => lease(),
          isSessionLeaseCurrent: (current: PlatformSessionLease) => current === lease(),
        } },
      ],
    });
    fixture = TestBed.createComponent(PlatformDeliveryReturnsPageComponent);
  });

  async function settle() {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  function button(label: string): HTMLButtonElement {
    return Array.from(fixture.nativeElement.querySelectorAll("button") as NodeListOf<HTMLButtonElement>)
      .find((button) => button.textContent?.trim() === label)!;
  }

  function fill(name: string, value: string, event = "input") {
    const field = fixture.nativeElement.querySelector(`[name="${name}"]`) as HTMLInputElement;
    field.value = value;
    field.dispatchEvent(new Event(event, { bubbles: true }));
    fixture.detectChanges();
  }

  it("reuses the exact receipt command after a lost response and refreshes to the recorded HOLD", async () => {
    receive
      .mockReturnValueOnce(throwError(() => new NexaApiError("network", 0, null)))
      .mockReturnValueOnce(of(HELD));
    list.mockReturnValueOnce(page([CANDIDATE], [])).mockReturnValueOnce(page([], [HELD]));
    await settle();
    button("Open receipt").click();
    await settle();
    fill("quantity", "2");
    fill("condition", "Inspected boxes");
    button("Receive into HOLD").click();
    await settle();

    expect(receive).toHaveBeenCalledExactlyOnceWith({
      attemptId: "attempt", allocationLineId: "line", quantity: 2, reason: "Inspected boxes",
    }, expect.any(String));
    expect(button("Receive into HOLD").disabled).toBe(true);
    expect(fixture.nativeElement.textContent).toContain("did not confirm");

    button("Retry operation").click();
    await settle();
    expect(receive.mock.calls[1]).toEqual(receive.mock.calls[0]);
    expect(fixture.nativeElement.textContent).toContain("Receipt recorded in HOLD.");
    expect(list).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("Inspected boxes");
      expect(button("Inspect receipt")).toBeDefined();
    });
  });

  it("hides release if unavailable and submits waste with the current server version", async () => {
    const restrictedReceipt = { ...HELD, releaseAllowed: false };
    list.mockReturnValueOnce(page([], [restrictedReceipt])).mockReturnValueOnce(
      page([], [{ ...restrictedReceipt, status: "WASTED", version: 1 }]),
    );
    dispose.mockReturnValue(of({ ...restrictedReceipt, status: "WASTED", version: 1 }));
    await settle();
    button("Inspect receipt").click();
    await settle();
    expect(fixture.nativeElement.querySelector('option[value="RELEASE"]')).toBeNull();
    fill("decision", "WASTE", "change");
    fill("inspection", "Packaging damaged");
    button("Record disposition").click();
    await settle();
    expect(dispose).toHaveBeenCalledExactlyOnceWith("return", 0, {
      decision: "WASTE", reason: "Packaging damaged",
    }, expect.any(String));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain("Disposed");
      expect(button("Inspect receipt")).toBeUndefined();
    });
  });

  it("discards data arriving from a previous workspace", async () => {
    const delayed = new Subject<WarehouseDeliveryReturnPage>();
    list.mockReturnValueOnce(delayed).mockReturnValueOnce(page([], []));
    await settle();
    lease.set({ ...initialLease, epoch: 2, scope: { ...initialLease.scope, workspaceId: "work-b" } });
    await settle();
    delayed.next({ candidates: [CANDIDATE], receipts: [HELD], hasNext: false });
    await settle();
    expect(fixture.nativeElement.textContent).not.toContain("SO-618");
    expect(button("Open receipt")).toBeUndefined();
  });
});
