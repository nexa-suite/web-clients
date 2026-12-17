import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { NexaTenantAccessGovernanceApi, type RoleDefinitionResponse } from "@nexa/api";
import { of, Subject } from "rxjs";
import { PlatformSessionStore } from "../../application/public-api";
import { PlatformTenantSetupComponent } from "./platform-tenant-setup.component";

describe("PlatformTenantSetupComponent", () => {
  it("previews scoped role navigation and discards results after switching tenant", () => {
    const scope = { tenantId: "tenant-a", workspaceId: "workspace-a", userId: "user-a", membershipId: "admin-a", surface: "PLATFORM" };
    const current = signal({ epoch: 1, scope });
    const catalogue = new Subject<{ enabled: boolean; version: number }>();
    const role = (id: string, overrides: Partial<RoleDefinitionResponse> = {}): RoleDefinitionResponse => ({
      id, code: id, name: id, description: "", permissions: [],
      tenantId: null, workspaceId: null, type: "SYSTEM_TEMPLATE", status: "ACTIVE",
      createdBy: null, createdAt: "", updatedAt: "", version: 0, ...overrides,
    });
    const api = {
      getRoleToolSettings: vi.fn(() => of({
        version: 3, tools: [
          { role: "SALES", permission: "catalog.read", enabled: false },
          { role: "COMPANY_OWNER", permission: "order_export.read", enabled: false },
        ],
      })),
      getBuyerCatalogSetting: vi.fn()
        .mockReturnValueOnce(catalogue)
        .mockReturnValueOnce(of({ enabled: false, version: 0 })),
      listMemberships: vi.fn(() => of([{ status: "ACTIVE", membershipType: "INTERNAL" }])),
      listRoles: vi.fn(() => of([
        role("SALES", { permissions: ["client.read", "sales.order.read", "catalog.read"] }),
        role("WAREHOUSE", { permissions: ["inventory.read", "catalog.read"] }),
        role("COMPANY_OWNER", { type: "SYSTEM_RESERVED", permissions: ["order_export.read", "sales.order.read"] }),
        role("OUTSIDE", { type: "CUSTOM", tenantId: "other", workspaceId: "other" }),
      ])),
    };
    TestBed.configureTestingModule({
      imports: [PlatformTenantSetupComponent],
      providers: [
        provideRouter([]),
        { provide: NexaTenantAccessGovernanceApi, useValue: api },
        {
          provide: PlatformSessionStore,
          useValue: {
            captureSessionLease: current,
            isSessionLeaseCurrent: (lease: unknown) => lease === current(),
            state: () => {
              const { scope: active } = current();
              return {
                status: "authenticated",
                session: {
                  surface: active.surface, user: { userId: active.userId },
                  tenant: { tenantId: active.tenantId },
                  workspace: { workspaceId: active.workspaceId },
                  membership: {
                    membershipId: active.membershipId, roles: ["TENANT_ADMIN"],
                    permissions: [
                      "tenant.workspace.manage", "tenant.role.read", "tenant.member.read",
                      ...(active.tenantId === "tenant-a" ? ["tenant.security.manage"] : []),
                    ],
                  },
                },
              };
            },
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(PlatformTenantSetupComponent);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Consultando configuración");
    expect(fixture.nativeElement.querySelector('a[href="/organization/security"]')).not.toBeNull();
    current.set({ epoch: 2, scope: { ...scope, tenantId: "tenant-b", workspaceId: "workspace-b" } });
    fixture.detectChanges();
    catalogue.next({ enabled: true, version: 1 });
    catalogue.complete();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("Catálogo retirado");
    expect(fixture.nativeElement.querySelector('a[href="/organization/security"]')).toBeNull();
    const rolePicker: HTMLSelectElement = fixture.nativeElement.querySelector("select");
    expect([...rolePicker.options].map(option => option.value)).toEqual(["SALES", "WAREHOUSE", "COMPANY_OWNER"]);
    expect(fixture.nativeElement.querySelector(".preview-list").textContent).toContain("Cartera de clientes");
    expect(fixture.nativeElement.querySelector(".preview-list").textContent).not.toContain("Catálogo");
    expect(fixture.nativeElement.querySelector("details").textContent).toContain("Consultar catálogo");
    rolePicker.value = "WAREHOUSE";
    rolePicker.dispatchEvent(new Event("change"));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector(".preview-list").textContent).toContain("Inventario");
    expect(fixture.nativeElement.querySelector(".preview-list").textContent).toContain("Catálogo");
    expect(fixture.nativeElement.querySelector(".preview-list").textContent).not.toContain("Cartera de clientes");
    expect(fixture.nativeElement.querySelector("details")).toBeNull();
    rolePicker.value = "COMPANY_OWNER";
    rolePicker.dispatchEvent(new Event("change"));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector("details").textContent).toContain("Exportar pedidos");
    expect(fixture.nativeElement.querySelector(".preview-list").textContent).toContain("Pedidos de venta");
  });
});
