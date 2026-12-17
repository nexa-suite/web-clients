import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { NexaNotificationsApi } from "@nexa/api";
import type { WorkspaceNotificationSettingsResponse } from "@nexa/api";
import { of, Subject } from "rxjs";
import { PlatformSessionStore } from "../application/platform-session.store";
import type { PlatformSessionState } from "../application/platform-session.store";
import { PlatformWorkspaceNotificationSettings } from "./platform-workspace-notification-settings.component";

describe("PlatformWorkspaceNotificationSettings", () => {
  it("requires existing permissions and discards a save response from the previous workspace", async () => {
    const state = signal<PlatformSessionState>({
      status: "authenticated",
      session: { membership: { permissions: ["notification.read"] } },
    });
    let lease = {
      epoch: 1,
      scope: { workspaceId: "first-workspace" },
    };
    const preference = {
      eventCategory: "BUYER_SALES_MESSAGE",
      channel: "IN_APP",
      enabled: true,
      version: 2,
    };
    const save = new Subject<WorkspaceNotificationSettingsResponse>();
    const api = {
      workspaceSettings: vi.fn((workspaceId: string) => of({
        preferences: [{ ...preference, enabled: workspaceId === "first-workspace" }],
        version: 3,
      })),
      updateWorkspacePreference: vi.fn(() => save),
    };
    TestBed.configureTestingModule({
      imports: [PlatformWorkspaceNotificationSettings],
      providers: [
        provideRouter([]),
        { provide: NexaNotificationsApi, useValue: api },
        {
          provide: PlatformSessionStore,
          useValue: {
            state,
            captureSessionLease: () => lease,
            isSessionLeaseCurrent: (captured: typeof lease) => captured === lease,
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(PlatformWorkspaceNotificationSettings);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent.trim()).toBe("");
    expect(api.workspaceSettings).not.toHaveBeenCalled();

    const authorized = () => state.set({
      status: "authenticated",
      session: { membership: { permissions: ["notification.read", "notification.manage_preferences"] } },
    });
    authorized();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain("Alerts are on.");

    fixture.nativeElement.querySelector("button").click();
    expect(api.updateWorkspacePreference).toHaveBeenCalledWith(
      "first-workspace", { ...preference, enabled: false }, 3,
    );

    lease = { epoch: 2, scope: { workspaceId: "second-workspace" } };
    authorized();
    await fixture.whenStable();
    expect(api.workspaceSettings).toHaveBeenLastCalledWith("second-workspace");
    save.next({ preferences: [{ ...preference, version: 3 }], version: 4 });
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent).toContain("Alerts are off.");
  });
});
