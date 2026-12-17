import { provideHttpClient } from "@angular/common/http";
import {
  HttpTestingController,
  provideHttpClientTesting,
} from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";
import { NexaTenantAccessGovernanceApi } from "./tenant-access-governance-api";

describe("NexaTenantAccessGovernanceApi", () => {
  let api: NexaTenantAccessGovernanceApi;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: NEXA_API_HTTP_CONFIGURATION,
          useValue: {
            apiBaseUrl: "https://api.nexa.test/api/v1",
            surface: "PLATFORM",
            requestTimeoutMs: 30_000,
          },
        },
      ],
    });
    api = TestBed.inject(NexaTenantAccessGovernanceApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it("reads role tools in the current scope and patches a single versioned choice", () => {
    const url = "https://api.nexa.test/api/v1/settings/tools/roles";
    const tool = { role: "SALES", permission: "catalog.read", enabled: true };
    api.getRoleToolSettings().subscribe(settings => expect(settings.tools).toEqual([tool]));
    const read = http.expectOne({ method: "GET", url });
    read.flush({ tools: [tool], version: 8 });

    const proposal = { ...tool, enabled: false, tenantId: "never-forward-this" };
    api.updateRoleTool(proposal, 8).subscribe(response => expect(response.body?.version).toBe(9));
    const write = http.expectOne({ method: "PATCH", url });
    expect(write.request.headers.get("If-Match")).toBe('"8"');
    expect(write.request.body).toEqual({ ...tool, enabled: false });
    write.flush({ tools: [{ ...tool, enabled: false }], version: 9 });
  });

  it("updates the active tenant's Buyer catalog using the version it read", () => {
    const url = "https://api.nexa.test/api/v1/settings/tools/buyer-catalog";
    api.getBuyerCatalogSetting().subscribe();
    const read = http.expectOne(url);
    expect(read.request.method).toBe("GET");
    expect(read.request.params.keys()).toEqual([]);
    read.flush({ enabled: true, version: 0 });

    api.updateBuyerCatalogSetting(false, 0).subscribe();
    const write = http.expectOne(url);
    expect(write.request.method).toBe("PATCH");
    expect(write.request.headers.get("If-Match")).toBe('"0"');
    expect(write.request.body).toEqual({ enabled: false });
    write.flush({ enabled: false, version: 1 });
  });

  it("lists memberships from the active server context without tenant query parameters", () => {
    api.listMemberships().subscribe();
    const request = http.expectOne("https://api.nexa.test/api/v1/workspace-memberships");
    expect(request.request.method).toBe("GET");
    expect(request.request.params.keys()).toEqual([]);
    request.flush([]);
  });

  it("reads and writes invitation security settings with the active scope and If-Match", () => {
    const url = "https://api.nexa.test/api/v1/settings/security";
    const data = {
      passwordMinLength: 14,
      sessionDurationMinutes: 120,
      invitationExpirationHours: 36,
      requiredEmailDomain: null,
    };
    api.getSecuritySettings().subscribe((settings) => expect(settings.version).toBe(4));
    const read = http.expectOne(url);
    expect(read.request.method).toBe("GET");
    expect(read.request.params.keys()).toEqual([]);
    read.flush({ ...data, version: 4 });

    api.updateSecuritySettings(data, 4).subscribe(response => expect(response.body?.version).toBe(5));
    const write = http.expectOne(url);
    expect(write.request.method).toBe("PATCH");
    expect(write.request.headers.get("If-Match")).toBe('"4"');
    expect(write.request.body).toEqual(data);
    write.flush({ ...data, version: 5 });
  });

  it("creates an invitation with the required API idempotency key", () => {
    api.createInvitation(
      { email: "person@example.test", displayName: "A Person", roles: ["SALES"] },
      "invite-command-1",
    ).subscribe();
    const request = http.expectOne("https://api.nexa.test/api/v1/organization-invitations");
    expect(request.request.method).toBe("POST");
    expect(request.request.headers.get("Idempotency-Key")).toBe("invite-command-1");
    expect(request.request.urlWithParams).not.toContain("tenantId");
    expect(request.request.urlWithParams).not.toContain("workspaceId");
    request.flush({ id: "invite-1", version: 1 });
  });

  it("uses If-Match for role updates and quotes the server version", () => {
    api.updateMembershipRoles("member-1", 7, ["SALES", "LOGISTICS"]).subscribe();
    const request = http.expectOne("https://api.nexa.test/api/v1/workspace-memberships/member-1/roles");
    expect(request.request.method).toBe("PATCH");
    expect(request.request.headers.get("If-Match")).toBe('"7"');
    expect(request.request.body).toEqual({ roles: ["SALES", "LOGISTICS"] });
    request.flush({ id: "member-1", version: 8 });
  });

  it("uses the active Workspace identifier from the caller for role creation and exposes the permission catalog", () => {
    api.createRole({
      workspaceId: "workspace-1",
      code: "CUSTOM_REVIEW",
      name: "Custom review",
      description: "Review team",
      permissions: ["sales.purchase_request.read"],
    }).subscribe();
    const create = http.expectOne("https://api.nexa.test/api/v1/roles");
    expect(create.request.method).toBe("POST");
    expect(create.request.body.workspaceId).toBe("workspace-1");
    create.flush({ id: "role-1", version: 0 });

    api.listPermissionCatalog().subscribe();
    const catalog = http.expectOne("https://api.nexa.test/api/v1/permissions/catalog");
    expect(catalog.request.method).toBe("GET");
    catalog.flush([{ code: "sales.purchase_request.read", group: "SALES", legacyCodes: [] }]);
  });

  it("rejects unsafe versions, empty ids, and out-of-range invitation pages before HTTP", () => {
    expect(() => api.suspendMembership("member-1", -1)).toThrow();
    expect(() => api.getMembership(" ")).toThrow();
    expect(() => api.listInvitations(0, 101)).toThrow(RangeError);
    http.expectNone("https://api.nexa.test/api/v1/workspace-memberships/member-1/suspensions");
    http.expectNone("https://api.nexa.test/api/v1/organization-invitations");
  });
});
