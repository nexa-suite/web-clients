import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { NexaApiError, NexaTenantAccessGovernanceApi, type RoleToolSettings } from "@nexa/api";
import { of, Subject, throwError, type Observable } from "rxjs";
import { PlatformSessionStore } from "../../application/public-api";
import { PlatformRoleToolsComponent } from "./platform-role-tools.component";

describe("PlatformRoleToolsComponent", () => {
  const catalog = { role: "SALES", permission: "catalog.read", enabled: true };
  const exports = { role: "SALES", permission: "order_export.read", enabled: false };
  const warehouse = { ...catalog, role: "WAREHOUSE" };
  const initial = { version: 7, tools: [catalog, exports, warehouse] };
  function setup() {
    const lease = signal({ epoch: 1 });
    const update = new Subject<{ body: RoleToolSettings }>();
    const api = {
      getRoleToolSettings: vi.fn((): Observable<RoleToolSettings> => of(initial)),
      updateRoleTool: vi.fn((): Observable<{ body: RoleToolSettings }> => update),
    };
    TestBed.configureTestingModule({
      imports: [PlatformRoleToolsComponent],
      providers: [
        { provide: NexaTenantAccessGovernanceApi, useValue: api },
        { provide: PlatformSessionStore, useValue: {
          captureSessionLease: lease,
          isSessionLeaseCurrent: (value: unknown) => value === lease(),
        } },
      ],
    });
    const fixture = TestBed.createComponent(PlatformRoleToolsComponent);
    const element: HTMLElement = fixture.nativeElement;
    const field = (tool = catalog) => element.querySelector<HTMLButtonElement>(
      `[data-testid="role-tool-${tool.role}-${tool.permission}"]`,
    )!;
    function click(target: string | HTMLButtonElement) {
      const button = typeof target === "string" ? Array.from(element.querySelectorAll("button"))
        .find(item => item.textContent?.trim() === target)! : target;
      button.click();
      fixture.detectChanges();
    }
    fixture.detectChanges();
    return { element, field, click, api, update, fixture, lease };
  }

  it("previews one change, permits cancel, and uses only server-provided options", () => {
    const { element, field, click, api } = setup();
    expect(element.querySelectorAll('[role="switch"]')).toHaveLength(3);
    expect(element.textContent).not.toContain("SALES");
    click(field());
    expect(field().getAttribute("aria-checked")).toBe("true");
    expect(element.textContent).toContain("dejará de consultar promociones");
    expect(field(warehouse).disabled).toBe(true);
    click("Cancelar");
    expect(element.textContent).not.toContain("Confirmar cambio");
    expect(field(warehouse).disabled).toBe(false);
    expect(api.updateRoleTool).not.toHaveBeenCalled();
  });

  it("combines role, accent-insensitive search and disabled filters without changing settings", () => {
    const { element, field, click, api, fixture, lease } = setup();
    const role = element.querySelector("select")!;
    const query = element.querySelector<HTMLInputElement>('input[type="search"]')!;
    const disabled = element.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    role.value = "SALES";
    role.dispatchEvent(new Event("change"));
    query.value = " CATALOGO ";
    query.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    expect(element.textContent).toContain("1 resultado");
    expect(element.textContent).toContain("1 de 2 activas en el rol");
    expect(field()).not.toBeNull();
    expect(field(warehouse)).toBeNull();
    click(field());
    expect(element.querySelector("fieldset")!.disabled).toBe(true);
    click("Cancelar");
    disabled.click();
    fixture.detectChanges();
    expect(element.textContent).toContain("Ninguna herramienta");
    click("Limpiar filtros");
    expect(element.querySelectorAll('[role="switch"]')).toHaveLength(3);
    disabled.click();
    fixture.detectChanges();
    expect(field(exports)).not.toBeNull();
    expect(field()).toBeNull();
    lease.set({ epoch: 2 });
    fixture.detectChanges();
    expect(element.querySelectorAll('[role="switch"]')).toHaveLength(3);
    expect(api.updateRoleTool).not.toHaveBeenCalled();
  });

  it("renders server-provided supervised requests and dispatch documents with translated labels", () => {
    const { api, element, click } = setup();
    api.getRoleToolSettings.mockReturnValueOnce(of({ version: 8, tools: [
      { role: "BUSINESS_OPERATIONS_MANAGER", permission: "sales.purchase_request.supervised.read", enabled: true },
      { role: "DISPATCH", permission: "document.read", enabled: true },
    ] }));
    click("Actualizar roles");
    expect(element.textContent).toContain("Consultar solicitudes de compra del equipo comercial");
    expect(element.textContent).toContain("Consultar documentos");
    expect(element.querySelectorAll('[role="switch"]')).toHaveLength(2);
  });

  it("accepts the confirmed matrix and uses its version on subsequent changes", () => {
    const { field, click, api, update, fixture, element } = setup();
    click(field(exports));
    click("Confirmar cambio");
    expect(api.updateRoleTool).toHaveBeenCalledExactlyOnceWith({ ...exports, enabled: true }, 7);
    update.next({ body: { version: 8, tools: [{ ...exports, enabled: true }, warehouse] } });
    fixture.detectChanges();
    expect(element.textContent).toContain("Acceso del rol actualizado.");
    expect(field()).toBeNull();
    expect(field(exports).getAttribute("aria-checked")).toBe("true");
    click(field(warehouse));
    click("Confirmar cambio");
    expect(api.updateRoleTool).toHaveBeenLastCalledWith({ ...warehouse, enabled: false }, 8);
  });

  it.each([412, 409, 403, 0])("requires a fresh read after status %i", status => {
    const { element, field, api, click } = setup();
    api.updateRoleTool.mockReturnValueOnce(throwError(() => new NexaApiError("http", status, null)));
    click(field());
    click("Confirmar cambio");
    expect(element.querySelector('[role="alert"]')).not.toBeNull();
    expect(field()).toBeNull();
    click("Actualizar roles");
    expect(field().getAttribute("aria-checked")).toBe("true");
    expect(api.updateRoleTool).toHaveBeenCalledTimes(1);
  });

  it("does not present unconfirmed or ambiguous role settings as saved", () => {
    const { element, field, api, click } = setup();
    api.updateRoleTool.mockReturnValueOnce(of({ body: initial }));
    click(field());
    click("Confirmar cambio");
    expect(element.textContent).toContain("No pudimos confirmar");
    api.getRoleToolSettings.mockReturnValueOnce(of({ version: 8, tools: [catalog, catalog] }));
    click("Actualizar roles");
    expect(field()).toBeNull();
  });

  it("ignores a late response after the active context changes", () => {
    const { field, click, lease, api, fixture, update, element } = setup();
    click(field());
    click("Confirmar cambio");
    api.getRoleToolSettings.mockReturnValueOnce(of({ version: 0, tools: [warehouse] }));
    lease.set({ epoch: 2 });
    fixture.detectChanges();
    update.next({ body: { version: 8, tools: [{ ...catalog, enabled: false }] } });
    fixture.detectChanges();
    expect(field()).toBeNull();
    expect(field(warehouse)).not.toBeNull();
    expect(element.textContent).not.toContain("Acceso del rol actualizado.");
  });
});
