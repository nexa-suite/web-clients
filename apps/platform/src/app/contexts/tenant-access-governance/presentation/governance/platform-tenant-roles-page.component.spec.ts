import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { PlatformTenantAccessGovernanceStore } from "../../application/platform-tenant-access-governance.store";
import { PlatformTenantRolesPageComponent } from "./platform-tenant-roles-page.component";

describe("PlatformTenantRolesPageComponent", () => {
  it("keeps selected permissions across searches and saves their original codes", async () => {
    const state = signal({
      status: "ready",
      lease: { epoch: 1, scope: { tenantId: "tenant-a", workspaceId: "workspace-a", membershipId: "admin-a" } },
      roles: [],
      permissionCatalog: [
        { group: "CATALOG", code: "catalog.read", legacyCodes: [] },
        { group: "INVENTORY", code: "inventory.receive", legacyCodes: [] },
      ],
    });
    const store = {
      state,
      load: vi.fn(),
      busy: () => false,
      canReadRoles: () => true,
      canManageRoleDefinitions: () => true,
      isCompanyOwner: () => false,
      createRoleDefinition: vi.fn(async () => true),
    };
    TestBed.configureTestingModule({
      imports: [PlatformTenantRolesPageComponent],
      providers: [{ provide: PlatformTenantAccessGovernanceStore, useValue: store }],
    });
    const fixture = TestBed.createComponent(PlatformTenantRolesPageComponent);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const button = (name: string) =>
      [...element.querySelectorAll("button")].find((item) => item.textContent?.trim() === name)!;
    const fill = (selector: string, value: string) => {
      const input = element.querySelector<HTMLInputElement>(selector)!;
      input.value = value;
      input.dispatchEvent(new Event("input"));
      fixture.detectChanges();
    };

    button("Crear rol").click();
    fixture.detectChanges();
    fill("input[required]", "Recepción local");
    fill("input[type=search]", "catalogo");
    expect(element.querySelector(".permission-groups")?.textContent).toContain("Consultar catálogo");
    element.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();
    fixture.detectChanges();
    fill("input[type=search]", "recepciones");
    expect(element.querySelector(".permission-groups")?.textContent).toContain("Registrar recepciones de inventario");
    element.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();
    fixture.detectChanges();
    expect(element.querySelector(".permission-count")?.textContent).toContain("2 permisos seleccionados");
    button("Crear rol").click();
    await fixture.whenStable();

    expect(store.createRoleDefinition).toHaveBeenCalledWith({
      code: "RECEPCION_LOCAL",
      name: "Recepción local",
      description: "",
      permissions: ["catalog.read", "inventory.receive"],
    });
  });
});
