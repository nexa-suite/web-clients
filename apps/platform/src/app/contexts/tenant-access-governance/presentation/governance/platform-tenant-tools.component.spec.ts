import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { NexaApiError, NexaTenantAccessGovernanceApi, type BuyerCatalogSetting } from "@nexa/api";
import { of, Subject, throwError, type Observable } from "rxjs";
import { PlatformSessionStore } from "../../application/public-api";
import { PlatformTenantToolsComponent } from "./platform-tenant-tools.component";

describe("PlatformTenantToolsComponent", () => {
  function setup(enabled: boolean) {
    const lease = signal({ epoch: 1 });
    const update = new Subject<{ readonly body: BuyerCatalogSetting }>();
    const api = {
      getRoleToolSettings: vi.fn(() => of({ version: 0, tools: [] })),
      getBuyerCatalogSetting: vi.fn(() => of({ enabled, version: 0 })),
      updateBuyerCatalogSetting: vi.fn((): Observable<{ readonly body: BuyerCatalogSetting }> => update),
    };
    TestBed.configureTestingModule({
      imports: [PlatformTenantToolsComponent],
      providers: [
        provideRouter([]),
        { provide: NexaTenantAccessGovernanceApi, useValue: api },
        {
          provide: PlatformSessionStore,
          useValue: {
            captureSessionLease: lease,
            isSessionLeaseCurrent: (selected: { epoch: number }) => selected === lease(),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(PlatformTenantToolsComponent);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const checkbox = element.querySelector<HTMLInputElement>('input[role="switch"]')!;
    const save = element.querySelector<HTMLButtonElement>("button[type=submit]")!;
    return { fixture, element, checkbox, save, api, lease, update };
  }

  it.each([
    { enabled: true, next: "Retiro pendiente", effect: "dejarán de poder explorar el catálogo" },
    { enabled: false, next: "Publicación pendiente", effect: "podrán explorar el catálogo" },
  ])("previews a pending Buyer catalog change with enabled=$enabled", ({ enabled, next, effect }) => {
    const { fixture, element, checkbox, save, api } = setup(enabled);
    const impact = element.querySelector("#catalog-impact")!;
    const status = element.querySelector("nexa-status-chip")!;
    expect(save.disabled).toBe(true);
    expect(impact.textContent).not.toContain(next);

    checkbox.click();
    fixture.detectChanges();
    expect(impact.textContent).toContain(next);
    expect(impact.textContent).toContain(effect);
    expect(impact.textContent).toContain("conservan sus solicitudes y pedidos");
    expect(status.textContent).toContain(enabled ? "Disponible" : "Desactivado");
    expect(save.disabled).toBe(false);
    expect(api.getBuyerCatalogSetting).toHaveBeenCalledOnce();
    expect(api.updateBuyerCatalogSetting).not.toHaveBeenCalled();

    checkbox.click();
    fixture.detectChanges();
    expect(impact.textContent).not.toContain(next);
    expect(save.disabled).toBe(true);
    expect(api.updateBuyerCatalogSetting).not.toHaveBeenCalled();
  });

  it("selects a preset as an editable draft and discards it without writing", () => {
    const { fixture, element, checkbox, save, api } = setup(true);
    const [internal, buyer] = Array.from(element.querySelectorAll<HTMLInputElement>('input[name="catalog-preset"]'));
    expect(buyer.checked).toBe(true);

    internal.click();
    fixture.detectChanges();
    expect(internal.checked).toBe(true);
    expect(checkbox.checked).toBe(false);
    expect(save.disabled).toBe(false);

    checkbox.click();
    fixture.detectChanges();
    expect(buyer.checked).toBe(true);
    expect(save.disabled).toBe(true);

    internal.click();
    fixture.detectChanges();
    const discard = Array.from(element.querySelectorAll("button"))
      .find(button => button.textContent?.trim() === "Descartar cambios")!;
    discard.click();
    fixture.detectChanges();
    expect(buyer.checked).toBe(true);
    expect(save.disabled).toBe(true);
    expect(api.updateBuyerCatalogSetting).not.toHaveBeenCalled();
  });

  it.each([
    new NexaApiError("precondition", 412, null),
    new NexaApiError("network", 0, null),
  ])("discards an unconfirmed proposal and reloads the current version ($status)", async (error) => {
    const { fixture, element, checkbox, save, api } = setup(true);
    api.updateBuyerCatalogSetting.mockImplementationOnce(() => throwError(() => error));
    api.getBuyerCatalogSetting.mockReturnValueOnce(of({ enabled: false, version: 2 }));
    checkbox.click();
    fixture.detectChanges();
    save.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(element.querySelector('[role="alert"]')?.textContent).toContain("Actualiza");
    expect(element.querySelector("button[type=submit]")).toBeNull();
    expect(element.textContent).not.toContain("Retiro pendiente");
    const refresh = Array.from(element.querySelectorAll("button")).find(button => button.textContent?.trim() === "Actualizar")!;
    refresh.click();
    fixture.detectChanges();
    expect(element.querySelector<HTMLInputElement>('input[role="switch"]')?.checked).toBe(false);
    expect(element.querySelector<HTMLButtonElement>("button[type=submit]")?.disabled).toBe(true);
    expect(api.getBuyerCatalogSetting).toHaveBeenCalledTimes(2);

    element.querySelector<HTMLInputElement>('input[role="switch"]')!.click();
    fixture.detectChanges();
    element.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    expect(api.updateBuyerCatalogSetting).toHaveBeenLastCalledWith(true, 2);
  });

  it("submits the current version and discards a previous tenant's delayed result", async () => {
    const { fixture, element, checkbox, save, api, lease, update } = setup(true);
    expect(checkbox.checked).toBe(true);
    checkbox.click();
    fixture.detectChanges();
    save.click();
    expect(api.updateBuyerCatalogSetting).toHaveBeenCalledWith(false, 0);

    lease.set({ epoch: 2 });
    fixture.detectChanges();
    expect(api.getBuyerCatalogSetting).toHaveBeenCalledTimes(2);
    update.next({ body: { enabled: false, version: 1 } });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.querySelector<HTMLInputElement>('input[role="switch"]')?.checked).toBe(true);
    expect(element.textContent).not.toContain("Retiro pendiente");
    expect(element.textContent).not.toContain("Configuración guardada.");
  });
});
