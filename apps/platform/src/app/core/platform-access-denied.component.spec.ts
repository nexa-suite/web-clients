import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Router, provideRouter } from "@angular/router";
import { of, throwError } from "rxjs";
import {
  PlatformSessionStore,
  type PlatformSessionState,
} from "../contexts/tenant-access-governance/application/public-api";
import { PlatformAccessDeniedComponent } from "./platform-access-denied.component";

describe("PlatformAccessDeniedComponent", () => {
  it("explains the access boundary and lets the user return to active context or switch account", async () => {
    const state = signal<PlatformSessionState>({
      status: "authenticated",
      session: {
        surface: "PLATFORM",
        user: { userId: "user-1", displayName: "Sales Rep" },
        tenant: {
          tenantId: "tenant-1",
          tenantName: "North Distribution",
          tenantSlug: "north-distribution",
        },
        workspace: {
          workspaceId: "workspace-1",
          workspaceName: "Main Workspace",
          workspaceSlug: "main",
        },
        membership: {
          membershipId: "membership-1",
          roles: ["SALES"],
          permissions: ["sales.purchase_request.read"],
        },
      },
    });
    const sessionStore = {
      state,
      signOut: vi.fn(() => of(undefined)),
    };

    await TestBed.configureTestingModule({
      imports: [PlatformAccessDeniedComponent],
      providers: [
        provideRouter([]),
        { provide: PlatformSessionStore, useValue: sessionStore },
      ],
    }).compileComponents();

    const router = TestBed.inject(Router);
    const navigateByUrl = vi.spyOn(router, "navigateByUrl").mockResolvedValue(true);
    const fixture = TestBed.createComponent(PlatformAccessDeniedComponent);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain("Access unavailable for this context");
    expect(text).toContain("North Distribution · Main Workspace");
    expect(
      fixture.nativeElement.querySelector('a[href="/"]')?.textContent,
    ).toContain("Return to active context");

    const switchButton = Array.from(
      fixture.nativeElement.querySelectorAll("button") as NodeListOf<HTMLButtonElement>,
    ).find((button) => button.textContent?.includes("Sign out and switch account"));
    switchButton?.click();
    fixture.detectChanges();

    expect(sessionStore.signOut).toHaveBeenCalledOnce();
    expect(navigateByUrl).toHaveBeenCalledWith("/sign-in");
  });

  it("shows a recoverable alert if sign-out fails when switching account", async () => {
    const state = signal<PlatformSessionState>({ status: "unauthenticated" });
    const sessionStore = {
      state,
      signOut: vi.fn(() => throwError(() => new Error("Network failure"))),
    };

    await TestBed.configureTestingModule({
      imports: [PlatformAccessDeniedComponent],
      providers: [
        provideRouter([]),
        { provide: PlatformSessionStore, useValue: sessionStore },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(PlatformAccessDeniedComponent);
    fixture.detectChanges();

    const switchButton = fixture.nativeElement.querySelector(
      "button",
    ) as HTMLButtonElement;
    switchButton.click();
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[role="alert"]')?.textContent?.trim(),
    ).toBeTruthy();
  });
});
