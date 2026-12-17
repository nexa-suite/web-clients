import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { NexaApiError, NexaReceivablesApi, type CreditExposureResponse } from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import { PlatformSessionStore, type PlatformSessionLease, type PlatformSessionState } from "../../tenant-access-governance/application/public-api";
import { PlatformClientCreditComponent } from "./platform-client-credit.component";

const lease: PlatformSessionLease = {
  epoch: 1,
  scope: {
    userId: "sales-user",
    tenantId: "tenant",
    workspaceId: "workspace",
    membershipId: "sales-membership",
    surface: "PLATFORM",
  },
};

const credit: CreditExposureResponse = {
  clientAccountId: "client-one",
  currency: "PEN",
  creditLimit: 1000,
  ledgerExposure: 175,
  outstandingReceivables: 175,
  reservedExposure: 25,
  used: 200,
  availableCredit: 800,
  active: true,
  creditEligible: true,
  asOf: "2026-12-03T15:00:00Z",
};

function setup(salesOwnerId: string | null = lease.scope.membershipId, permissions = ["client.read"]) {
  const state = signal<PlatformSessionState>({
    status: "authenticated",
    session: { membership: { roles: ["SALES"], permissions } },
  });
  const api = { creditForAccount: vi.fn() };
  TestBed.configureTestingModule({
    imports: [PlatformClientCreditComponent],
    providers: [
      { provide: NexaReceivablesApi, useValue: api },
      {
        provide: PlatformSessionStore,
        useValue: {
          state,
          captureSessionLease: () => lease,
          isSessionLeaseCurrent: () => state().status === "authenticated",
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(PlatformClientCreditComponent);
  fixture.componentRef.setInput("accountId", credit.clientAccountId);
  fixture.componentRef.setInput("salesOwnerId", salesOwnerId);
  const element = fixture.nativeElement as HTMLElement;
  return { api, fixture, element, state };
}

describe("PlatformClientCreditComponent", () => {
  it("shows loading and the server facts for the assigned account", () => {
    const { api, fixture, element } = setup();
    const result = new Subject<CreditExposureResponse>();
    api.creditForAccount.mockReturnValue(result);
    fixture.detectChanges();

    expect(api.creditForAccount).toHaveBeenCalledWith("client-one");
    expect(element.querySelector("[role=status]")?.textContent).toContain("Consultando");

    result.next(credit);
    fixture.detectChanges();

    expect(element.textContent).toContain("Cuenta de crédito activa");
    expect(element.textContent).toMatch(/PEN\s*800\.00/);
    expect(element.querySelector("time")?.dateTime).toBe(credit.asOf);
  });

  it.each([
    ["another-sales-membership", ["client.read"]],
    [lease.scope.membershipId, []],
  ] as const)("hides credit when ownership or permission is missing", (owner, permissions) => {
    const { api, fixture, element } = setup(owner, [...permissions]);
    fixture.detectChanges();

    expect(api.creditForAccount).not.toHaveBeenCalled();
    expect(element.querySelector("section")).toBeNull();
  });

  it("retries a failed read and renders an empty response separately", () => {
    const { api, fixture, element } = setup();
    api.creditForAccount
      .mockReturnValueOnce(throwError(() => new NexaApiError("network", 0, null)))
      .mockReturnValueOnce(of(null));
    fixture.detectChanges();

    expect(element.querySelector("[role=alert]")?.textContent).toContain("No se pudo consultar");
    element.querySelector("button")!.click();
    fixture.detectChanges();

    expect(api.creditForAccount).toHaveBeenCalledTimes(2);
    expect(element.querySelector("[role=status]")?.textContent).toContain("Sin datos");
  });

  it("clears previous account values while another account is loaded and respects a server denial", () => {
    const { api, fixture, element } = setup();
    const current = new Subject<CreditExposureResponse>();
    api.creditForAccount.mockReturnValueOnce(of(credit)).mockReturnValueOnce(current);
    fixture.detectChanges();
    expect(element.querySelector("dl")).not.toBeNull();

    fixture.componentRef.setInput("accountId", "client-two");
    fixture.detectChanges();

    expect(element.querySelector("dl")).toBeNull();
    expect(api.creditForAccount).toHaveBeenLastCalledWith("client-two");
    current.error(new NexaApiError("not-found", 404, null));
    fixture.detectChanges();

    expect(element.textContent).toContain("ya no está disponible");
  });

  it("ignores an in-flight response when the Platform context closes", () => {
    const { api, fixture, element, state } = setup();
    const result = new Subject<CreditExposureResponse>();
    api.creditForAccount.mockReturnValue(result);
    fixture.detectChanges();

    state.set({ status: "unauthenticated" });
    result.next(credit);
    fixture.detectChanges();

    expect(element.querySelector("section")).toBeNull();
  });
});
