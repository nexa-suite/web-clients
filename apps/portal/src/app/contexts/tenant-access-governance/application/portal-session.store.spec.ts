import { TestBed } from "@angular/core/testing";
import {
  NexaAccessTokenStore,
  NexaApiError,
  NexaAuthenticationApi,
} from "@nexa/api";
import type {
  AccessContextResponse,
  AccessContextsResponse,
  AuthenticationResponse,
  SessionResponse,
} from "@nexa/api";
import { firstValueFrom, of, Subject, throwError } from "rxjs";
import { PortalSessionStore } from "./portal-session.store";

describe("PortalSessionStore", () => {
  let api: {
    previewWorkspace: ReturnType<typeof vi.fn>;
    signIn: ReturnType<typeof vi.fn>;
    refresh: ReturnType<typeof vi.fn>;
    getCurrentSession: ReturnType<typeof vi.fn>;
    listAccessContexts: ReturnType<typeof vi.fn>;
    selectAccessContext: ReturnType<typeof vi.fn>;
    signOut: ReturnType<typeof vi.fn>;
  };
  let tokens: NexaAccessTokenStore;
  let store: PortalSessionStore;

  const session: SessionResponse = {
    user: { userId: "user-1", displayName: "Buyer User" },
    tenant: { tenantId: "tenant-1", tenantSlug: "supplier" },
    workspace: { workspaceId: "workspace-1", workspaceSlug: "buyer-workspace" },
    membership: {
      membershipId: "membership-1",
      roles: ["WORKSPACE_ADMIN"],
      permissions: [],
    },
    surface: "PORTAL",
  };

  const nextContext: AccessContextResponse = {
    membershipId: "membership-2",
    tenantId: "tenant-2",
    tenantName: "Second Supplier",
    tenantSlug: "second-supplier",
    workspaceId: "workspace-2",
    workspaceName: "Second Workspace",
    workspaceSlug: "second-workspace",
  };
  const nextSession: SessionResponse = {
    ...session,
    tenant: {
      tenantId: nextContext.tenantId,
      tenantSlug: nextContext.tenantSlug,
    },
    workspace: {
      workspaceId: nextContext.workspaceId,
      workspaceSlug: nextContext.workspaceSlug,
    },
    membership: {
      membershipId: nextContext.membershipId,
      roles: [],
      permissions: [],
    },
  };

  async function restorePortalSession() {
    api.refresh.mockReturnValue(of({ accessToken: "restored-token" }));
    api.getCurrentSession.mockReturnValue(of(session));
    await firstValueFrom(store.restoreSession());
    return store.captureSessionLease()!;
  }

  beforeEach(() => {
    api = {
      previewWorkspace: vi.fn(),
      signIn: vi.fn(),
      refresh: vi.fn(),
      getCurrentSession: vi.fn(),
      listAccessContexts: vi.fn(),
      selectAccessContext: vi.fn(),
      signOut: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [
        PortalSessionStore,
        { provide: NexaAuthenticationApi, useValue: api },
      ],
    });
    store = TestBed.inject(PortalSessionStore);
    tokens = TestBed.inject(NexaAccessTokenStore);
  });

  it("restores the cookie session and publishes a usable lease with the authenticated state", async () => {
    api.refresh.mockReturnValue(of({ accessToken: "restored-token" }));
    api.getCurrentSession.mockReturnValue(of(session));
    let leaseAtEmission: ReturnType<PortalSessionStore["captureSessionLease"]> =
      null;
    const request = store.restoreSession();
    request.subscribe((state) => {
      if (state.status === "authenticated")
        leaseAtEmission = store.captureSessionLease();
    });

    const result = await firstValueFrom(request);

    expect(result).toEqual({ status: "authenticated", session });
    expect(api.refresh).toHaveBeenCalledOnce();
    expect(api.getCurrentSession).toHaveBeenCalledOnce();
    expect(tokens.read()).toBe("restored-token");
    expect(leaseAtEmission).toEqual({
      epoch: expect.any(Number),
      scope: {
        userId: "user-1",
        tenantId: "tenant-1",
        workspaceId: "workspace-1",
        membershipId: "membership-1",
        surface: "PORTAL",
      },
    });
  });

  it("serializes sign-in behind an in-flight refresh cookie mutation", async () => {
    const refresh = new Subject<{ accessToken: string }>();
    api.refresh.mockReturnValue(refresh);
    api.getCurrentSession.mockReturnValue(of(session));
    const restoration = firstValueFrom(store.restoreSession());

    await expect(
      firstValueFrom(
        store.signIn({
          identifier: "buyer@example.test",
          password: "unit-test-only",
          workspaceSlug: "buyer-workspace",
        }),
      ),
    ).rejects.toThrow("already in progress");

    expect(api.signIn).not.toHaveBeenCalled();
    expect(api.refresh).toHaveBeenCalledOnce();
    expect(store.state().status).toBe("loading");

    refresh.next({ accessToken: "restored-token" });
    refresh.complete();
    await restoration;
    expect(tokens.read()).toBe("restored-token");
  });

  it("forces the Portal surface and rejects an incomplete server session", async () => {
    api.signIn.mockReturnValue(of({ accessToken: "signed-in-token" }));
    api.getCurrentSession.mockReturnValue(of({ surface: "PORTAL" }));

    await expect(
      firstValueFrom(
        store.signIn({
          identifier: "buyer@example.test",
          password: "unit-test-only",
          workspaceSlug: "buyer-workspace",
        }),
      ),
    ).rejects.toThrow("complete Portal access context");

    expect(api.signIn).toHaveBeenCalledWith({
      identifier: "buyer@example.test",
      password: "unit-test-only",
      workspaceSlug: "buyer-workspace",
      surface: "PORTAL",
    });
    expect(store.state().status).toBe("error");
    expect(store.captureSessionLease()).toBeNull();
    expect(tokens.read()).toBeNull();
  });

  it("invalidates only the matching current session lease", async () => {
    api.signIn.mockReturnValue(of({ accessToken: "signed-in-token" }));
    api.getCurrentSession.mockReturnValue(of(session));
    await firstValueFrom(
      store.signIn({
        identifier: "buyer@example.test",
        password: "unit-test-only",
        workspaceSlug: "buyer-workspace",
      }),
    );
    const lease = store.captureSessionLease()!;

    expect(store.invalidateContextIfCurrent(lease)).toBe(true);
    expect(store.state()).toEqual({ status: "invalidated" });
    expect(store.captureSessionLease()).toBeNull();
    expect(tokens.read()).toBeNull();
  });

  it("lists server-issued access contexts only for an authenticated lease", async () => {
    await expect(firstValueFrom(store.listAccessContexts())).rejects.toThrow(
      "A Portal session is required.",
    );
    expect(api.listAccessContexts).not.toHaveBeenCalled();

    const lease = await restorePortalSession();
    api.listAccessContexts.mockReturnValue(
      of({ accessContexts: [nextContext] }),
    );

    await expect(firstValueFrom(store.listAccessContexts())).resolves.toEqual([
      nextContext,
    ]);
    expect(api.listAccessContexts).toHaveBeenCalledOnce();
    expect(store.isSessionLeaseCurrent(lease)).toBe(true);
  });

  it.each(
    [
      { accessContexts: [{ ...nextContext, workspaceSlug: " " }] },
      { accessContexts: [nextContext, nextContext] },
    ].map((response) => [response] as const),
  )(
    "rejects malformed or ambiguous access-context responses",
    async (response) => {
      const lease = await restorePortalSession();
      api.listAccessContexts.mockReturnValue(of(response));

      await expect(firstValueFrom(store.listAccessContexts())).rejects.toThrow(
        "The Portal access-context list is incomplete or no longer current.",
      );
      expect(store.isSessionLeaseCurrent(lease)).toBe(true);
    },
  );

  it("discards a valid access-context list that arrives after the session lease changes", async () => {
    const oldLease = await restorePortalSession();
    const list = new Subject<AccessContextsResponse>();
    api.listAccessContexts.mockReturnValue(list);
    const result = firstValueFrom(store.listAccessContexts());

    expect(store.invalidateContextIfCurrent(oldLease)).toBe(true);
    const newLease = await restorePortalSession();
    list.next({ accessContexts: [nextContext] });
    list.complete();

    await expect(result).rejects.toThrow(
      "The Portal access-context list is incomplete or no longer current.",
    );
    expect(store.isSessionLeaseCurrent(newLease)).toBe(true);
    expect(store.isSessionLeaseCurrent(oldLease)).toBe(false);
  });

  it("rotates the token and lease after the server establishes the selected Portal scope", async () => {
    const oldLease = await restorePortalSession();
    const issued = new Subject<AuthenticationResponse>();
    const currentSession = new Subject<SessionResponse>();
    api.selectAccessContext.mockReturnValue(issued);
    api.getCurrentSession.mockReturnValue(currentSession);
    const result = firstValueFrom(store.selectAccessContext(nextContext));

    expect(api.selectAccessContext).toHaveBeenCalledWith({
      membershipId: nextContext.membershipId,
    });
    expect(api.getCurrentSession).toHaveBeenCalledOnce();
    expect(store.isSessionLeaseCurrent(oldLease)).toBe(false);
    expect(store.captureSessionLease()).toBeNull();

    issued.next({ accessToken: "rotated-token" });
    issued.complete();

    expect(api.getCurrentSession).toHaveBeenCalledTimes(2);
    expect(tokens.read()).toBe("rotated-token");
    expect(store.captureSessionLease()).toBeNull();

    currentSession.next(nextSession);
    currentSession.complete();

    await expect(result).resolves.toEqual(nextSession);
    expect(store.state()).toEqual({
      status: "authenticated",
      session: nextSession,
    });
    expect(store.captureSessionLease()?.scope).toEqual({
      userId: "user-1",
      tenantId: nextContext.tenantId,
      workspaceId: nextContext.workspaceId,
      membershipId: nextContext.membershipId,
      surface: "PORTAL",
    });
    expect(store.isSessionLeaseCurrent(oldLease)).toBe(false);
  });

  it.each([
    ["user", { ...nextSession, user: { userId: "other-user" } }],
    ["tenant", { ...nextSession, tenant: { tenantId: "other-tenant" } }],
    [
      "workspace",
      { ...nextSession, workspace: { workspaceId: "other-workspace" } },
    ],
    [
      "membership",
      { ...nextSession, membership: { membershipId: "other-membership" } },
    ],
  ] satisfies [string, SessionResponse][])(
    "rejects a selected session returned for a different %s",
    async (_scope, returnedSession) => {
      const oldLease = await restorePortalSession();
      api.selectAccessContext.mockReturnValue(
        of({ accessToken: "rotated-token" }),
      );
      api.getCurrentSession.mockReturnValue(of(returnedSession));

      await expect(
        firstValueFrom(store.selectAccessContext(nextContext)),
      ).rejects.toThrow(
        "The API did not establish the selected Portal access context.",
      );

      expect(store.state().status).toBe("error");
      expect(store.captureSessionLease()).toBeNull();
      expect(store.isSessionLeaseCurrent(oldLease)).toBe(false);
      expect(tokens.read()).toBeNull();
    },
  );

  it("clears the session when sign-out reports an invalid server context", async () => {
    api.signIn.mockReturnValue(of({ accessToken: "signed-in-token" }));
    api.getCurrentSession.mockReturnValue(of(session));
    await firstValueFrom(
      store.signIn({
        identifier: "buyer@example.test",
        password: "unit-test-only",
        workspaceSlug: "buyer-workspace",
      }),
    );
    api.signOut.mockReturnValue(
      throwError(
        () =>
          new NexaApiError("forbidden", 403, {
            code: "ACCESS_CONTEXT_INVALID",
          }),
      ),
    );

    await expect(firstValueFrom(store.signOut())).resolves.toBeUndefined();

    expect(store.state()).toEqual({ status: "invalidated" });
    expect(store.captureSessionLease()).toBeNull();
    expect(tokens.read()).toBeNull();
  });

  it("preserves the valid session and token when sign-out cannot be confirmed", async () => {
    api.signIn.mockReturnValue(of({ accessToken: "signed-in-token" }));
    api.getCurrentSession.mockReturnValue(of(session));
    await firstValueFrom(
      store.signIn({
        identifier: "buyer@example.test",
        password: "unit-test-only",
        workspaceSlug: "buyer-workspace",
      }),
    );
    const oldLease = store.captureSessionLease()!;
    api.signOut.mockReturnValue(
      throwError(() => new NexaApiError("network", 0, null)),
    );

    await expect(firstValueFrom(store.signOut())).rejects.toMatchObject({
      kind: "network",
    });

    expect(store.state()).toEqual({ status: "authenticated", session });
    expect(store.captureSessionLease()).not.toEqual(oldLease);
    expect(tokens.read()).toBe("signed-in-token");
    expect(store.signOutError()).toContain("could not be confirmed");
  });
});
