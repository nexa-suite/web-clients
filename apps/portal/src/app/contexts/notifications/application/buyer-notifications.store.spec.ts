import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import {
  NexaApiError,
  NexaNotificationsApi,
  type NotificationPageResponse,
} from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import {
  PortalSessionStore,
  type PortalSessionLease,
  type PortalSessionState,
} from "../../tenant-access-governance/application/public-api";
import { BuyerNotificationsStore } from "./buyer-notifications.store";

const page: NotificationPageResponse = {
  items: [
    {
      id: "notice-1",
      category: "FULFILLMENT",
      title: "Delivery updated",
      message: "Your delivery was updated.",
      deepLink: null,
      subjectType: "DELIVERY",
      subjectId: "delivery-1",
      createdAt: "2026-11-28T09:00:00Z",
      readAt: null,
    },
  ],
  unreadCount: 1,
  limit: 25,
};

function lease(epoch: number): PortalSessionLease {
  return {
    epoch,
    scope: {
      userId: "user-1",
      tenantId: "tenant-1",
      workspaceId: `space-${epoch}`,
      membershipId: `member-${epoch}`,
      surface: "PORTAL",
    },
  };
}

function session(
  lease: PortalSessionLease,
  permissions = ["notification.read"],
): PortalSessionState {
  return {
    status: "authenticated",
    session: {
      surface: "PORTAL",
      user: { userId: lease.scope.userId },
      tenant: { tenantId: lease.scope.tenantId },
      workspace: { workspaceId: lease.scope.workspaceId },
      membership: {
        membershipId: lease.scope.membershipId,
        roles: ["BUYER"],
        permissions,
      },
    },
  };
}

function setup(permissions?: string[]) {
  const currentLease = signal(lease(1));
  const state = signal(session(currentLease(), permissions));
  const api = { list: vi.fn(), unreadCount: vi.fn(), markRead: vi.fn() };
  const sessions = {
    state,
    captureSessionLease: () => currentLease(),
    isSessionLeaseCurrent: (candidate: PortalSessionLease) =>
      candidate === currentLease(),
    expireSessionIfCurrent: vi.fn(),
    invalidateContextIfCurrent: vi.fn(),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PortalSessionStore, useValue: sessions },
      { provide: NexaNotificationsApi, useValue: api },
    ],
  });
  return {
    store: TestBed.inject(BuyerNotificationsStore),
    currentLease,
    state,
    api,
    sessions,
  };
}

describe("BuyerNotificationsStore", () => {
  it("requires the session notification permission before making any requests", async () => {
    const { store, api } = setup(["catalog.read"]);

    await store.load();
    await store.refreshCount();
    await store.markRead("notice-1");

    expect(store.canRead()).toBe(false);
    expect(api.list).not.toHaveBeenCalled();
    expect(api.unreadCount).not.toHaveBeenCalled();
    expect(api.markRead).not.toHaveBeenCalled();
  });

  it("uses server read state and count after marking a notification in the unread filter", async () => {
    const { store, api } = setup();
    const count = new Subject<{ unreadCount: number }>();
    api.unreadCount.mockReturnValue(count);
    api.list
      .mockReturnValueOnce(of(page))
      .mockReturnValueOnce(of({ ...page, items: [], unreadCount: 0 }));
    api.markRead.mockReturnValue(of(undefined));

    await store.load(true);
    expect(store.unreadCount()).toBe(1);

    const outstandingCount = store.refreshCount();
    await store.markRead("notice-1");
    count.next({ unreadCount: 1 });
    await outstandingCount;

    expect(api.markRead).toHaveBeenCalledWith("notice-1");
    expect(api.list.mock.calls).toEqual([[true], [true]]);
    expect(store.state()?.page?.items).toEqual([]);
    expect(store.unreadCount()).toBe(0);
  });

  it("discards a list response from the prior workspace", async () => {
    const { store, currentLease, state, api } = setup();
    const old = new Subject<NotificationPageResponse>();
    api.list
      .mockReturnValueOnce(old)
      .mockReturnValueOnce(of({ ...page, items: [], unreadCount: 0 }));
    const loading = store.load();

    currentLease.set(lease(2));
    state.set(session(currentLease()));
    expect(store.state()).toBeNull();

    await store.load();
    old.next(page);
    await loading;

    expect(store.state()?.page?.items).toEqual([]);
    expect(store.unreadCount()).toBe(0);
  });

  it("keeps the previous context from reloading or expiring the new one after a write", async () => {
    const { store, currentLease, state, api, sessions } = setup();
    api.list.mockReturnValue(of(page));
    const write = new Subject<void>();
    api.markRead.mockReturnValue(write);

    await store.load();
    const marking = store.markRead("notice-1");
    currentLease.set(lease(2));
    state.set(session(currentLease()));
    write.error(new NexaApiError("unauthenticated", 401, null));
    await marking;

    expect(store.state()).toBeNull();
    expect(store.unreadCount()).toBeNull();
    expect(sessions.expireSessionIfCurrent).not.toHaveBeenCalled();
    expect(api.list).toHaveBeenCalledOnce();
  });

  it("reports an unconfirmed mutation and only reruns the read on refresh", async () => {
    const { store, api } = setup();
    api.list.mockReturnValue(of(page));
    api.markRead.mockReturnValue(
      throwError(() => new NexaApiError("network", 0, null)),
    );

    await store.load();
    await store.markRead("notice-1");
    expect(store.state()?.error).toContain("could not confirm");
    expect(store.state()?.page).toBeNull();

    await store.load();
    expect(api.markRead).toHaveBeenCalledOnce();
    expect(store.state()?.page).toEqual(page);
  });
});
