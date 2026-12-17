import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { NexaTenantAccessGovernanceApi, type SalesSupervision } from "@nexa/api";
import { of } from "rxjs";
import { PlatformSessionStore } from "../../application/public-api";
import { PlatformSalesSupervisionComponent } from "./platform-sales-supervision.component";

describe("PlatformSalesSupervisionComponent", () => {
  it("assigns and withdraws supervision and refreshes its status from the server", async () => {
    const lease = { scope: { workspaceId: "workspace" } };
    const member = (id: string, displayName: string, role: string, status = "ACTIVE") => ({
      id, displayName, workspaceId: "workspace", membershipType: "INTERNAL", roles: [role], status,
    });
    let assignments: SalesSupervision[] = [];
    const api = {
      listMemberships: () => of([
        member("seller", "Elena", "SALES"),
        member("bom", "Nadia", "BUSINESS_OPERATIONS_MANAGER"),
        member("disabled", "Iván", "BUSINESS_OPERATIONS_MANAGER", "DISABLED"),
      ]),
      listSalesSupervision: vi.fn(() => of(assignments)),
      assignSalesSupervisor: vi.fn(() => {
        assignments = [{ salesMembershipId: "seller", salesDisplayName: "Elena", bomMembershipId: "bom", active: true }];
        return of(undefined);
      }),
      revokeSalesSupervisor: vi.fn(() => {
        assignments = [];
        return of(undefined);
      }),
    };
    TestBed.configureTestingModule({
      imports: [PlatformSalesSupervisionComponent],
      providers: [
        { provide: NexaTenantAccessGovernanceApi, useValue: api },
        { provide: PlatformSessionStore, useValue: { captureSessionLease: signal(lease), isSessionLeaseCurrent: (value: unknown) => value === lease } },
      ],
    });
    const fixture = TestBed.createComponent(PlatformSalesSupervisionComponent);
    const element: HTMLElement = fixture.nativeElement;
    const render = async () => {
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(element.querySelector("article")).not.toBeNull();
      });
    };
    const choose = (value: string) => {
      const select = element.querySelector<HTMLSelectElement>("select")!;
      select.value = value;
      select.dispatchEvent(new Event("change"));
      fixture.detectChanges();
    };
    const save = () => element.querySelector<HTMLButtonElement>("article button")!.click();
    await render();
    expect(element.textContent).toContain("Sin asignar");
    expect(element.textContent).not.toContain("Iván");
    choose("bom");
    save();
    await render();
    expect(api.assignSalesSupervisor).toHaveBeenCalledWith("seller", "bom");
    expect(element.textContent).toContain("Asignación guardada.");
    expect(element.querySelector<HTMLSelectElement>("select")?.value).toBe("bom");

    choose("");
    save();
    await render();
    expect(api.revokeSalesSupervisor).toHaveBeenCalledWith("seller");
    expect(element.textContent).toContain("Sin asignar");
    expect(api.listSalesSupervision).toHaveBeenCalledTimes(3);
  });
});
