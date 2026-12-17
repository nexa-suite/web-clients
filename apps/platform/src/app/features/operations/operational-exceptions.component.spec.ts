import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { NexaApiError, NexaOperationalExceptionsApi } from "@nexa/api";
import { of, throwError } from "rxjs";
import {
  PlatformSessionStore,
  type PlatformSessionState,
} from "../../contexts/tenant-access-governance/application/public-api";
import { PlatformOperationalExceptionsComponent } from "./operational-exceptions.component";

describe("PlatformOperationalExceptionsComponent", () => {
  const commandKey = "123e4567-e89b-42d3-a456-426614174000";
  const lease = {
    epoch: 1,
    scope: {
      userId: "bom-1",
      tenantId: "tenant-1",
      workspaceId: "workspace-1",
      membershipId: "membership-bom-1",
      surface: "PLATFORM" as const,
    },
  };

  beforeEach(() => {
    vi.stubGlobal("crypto", {
      randomUUID: () => commandKey,
      subtle: { digest: async () => new Uint8Array(32).buffer },
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  function setup(permissions: readonly string[], exceptions: readonly Record<string, unknown>[] = []) {
    const list = vi.fn(() => of({ asOf: "2026-10-20T12:00:00Z", exceptions }));
    const listAssignees = vi.fn(() =>
      of([
        {
          membershipId: "membership-bom-2",
          displayName: "Operations Coordinator",
          coordinator: true,
          driverReporter: false,
        },
      ]),
    );
    const claim = vi.fn(() =>
      of({
        body: {
          deliveryId: "delivery-1",
          deliveryVersion: 4,
          exception: exceptions[0],
          replayed: false,
        },
        etag: '"4"',
      }),
    );

    const sessionState = signal<PlatformSessionState>({
      status: "authenticated",
      session: {
        surface: "PLATFORM",
        user: { userId: "bom-1" },
        tenant: { tenantId: "tenant-1" },
        workspace: { workspaceId: "workspace-1" },
        membership: {
          membershipId: "membership-bom-1",
          permissions,
        },
      },
    });

    TestBed.configureTestingModule({
      imports: [PlatformOperationalExceptionsComponent],
      providers: [
        provideZonelessChangeDetection(),
        provideRouter([]),
        {
          provide: NexaOperationalExceptionsApi,
          useValue: { list, listAssignees, claim },
        },
        {
          provide: PlatformSessionStore,
          useValue: {
            state: sessionState,
            captureSessionLease: vi.fn(() => lease),
            isSessionLeaseCurrent: vi.fn(() => true),
            expireSessionIfCurrent: vi.fn(),
            invalidateContextIfCurrent: vi.fn(),
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(PlatformOperationalExceptionsComponent);
    fixture.detectChanges();
    return { fixture, list, listAssignees, claim };
  }

  it("shows a clean empty state when no operational exceptions are returned", () => {
    const { fixture } = setup(["delivery.exception.read"]);
    expect(fixture.nativeElement.textContent).toContain("No operational exceptions recorded");
  });

  it("retries an uncertain coordination update with its original version, key, and reason", async () => {
    const exception = {
      id: "exc-1",
      deliveryId: "delivery-1",
      deliveryVersion: 3,
      sourceKind: "DRIVER_INCIDENT",
      sourceIncidentId: null,
      affectedObjectType: "DELIVERY",
      affectedObjectId: "delivery-1",
      type: "TEMPERATURE_WARNING",
      severity: "WARNING",
      status: "OPEN",
      reason: "Door open delay",
      description: "Cold box rose briefly during handoff",
      place: "Lima Depot",
      resolution: null,
      outcome: null,
      reportedByMembershipId: "driver-1",
      occurredAt: "2026-10-20T11:30:00Z",
      reportedAt: "2026-10-20T11:35:00Z",
      responsibleMembershipId: null,
      claimedAt: null,
      underReviewByMembershipId: null,
      underReviewAt: null,
      coordinationOwnerMembershipId: null,
      coordinationClaimedAt: null,
      evidenceObjectIds: [],
    };
    const { fixture, claim } = setup(
      ["delivery.exception.read", "delivery.exception.coordinate"],
      [exception],
    );
    claim.mockReturnValueOnce(throwError(() => new NexaApiError("network", 0, null)));

    expect(fixture.nativeElement.textContent).toContain("TEMPERATURE WARNING");

    const inspectBtn = Array.from(
      fixture.nativeElement.querySelectorAll("nexa-button") as NodeListOf<HTMLElement>,
    ).find((button) => button.textContent?.includes("Inspect coordination")) as HTMLElement;
    inspectBtn.click();
    fixture.detectChanges();

    const reasonInput = fixture.nativeElement.querySelector("textarea") as HTMLTextAreaElement;
    reasonInput.value = "Following up with cold-chain team";
    reasonInput.dispatchEvent(new Event("input"));
    fixture.detectChanges();

    const submitBtn = Array.from(
      fixture.nativeElement.querySelectorAll("nexa-button") as NodeListOf<HTMLElement>,
    ).find((button) => button.textContent?.includes("Submit coordination update")) as HTMLElement;
    submitBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(claim).toHaveBeenCalledOnce();
    expect(claim).toHaveBeenCalledWith(
      "exc-1",
      '"3"',
      commandKey,
      { reason: "Following up with cold-chain team" },
    );
    expect(reasonInput.disabled).toBe(true);
    const retryBtn = Array.from(
      fixture.nativeElement.querySelectorAll("nexa-button") as NodeListOf<HTMLElement>,
    ).find((button) => button.textContent?.includes("Retry same update")) as HTMLElement;
    retryBtn.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(claim.mock.calls).toHaveLength(2);
    expect(claim.mock.calls[1]).toEqual(claim.mock.calls[0]);
    expect(fixture.nativeElement.textContent).toContain("Recorded claim coordination update.");
  });
});
