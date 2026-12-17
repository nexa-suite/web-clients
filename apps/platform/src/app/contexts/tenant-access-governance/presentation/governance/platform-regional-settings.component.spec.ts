import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { NexaApiError, NexaTenantAccessGovernanceApi, type RegionalSettings } from "@nexa/api";
import { of, Subject, throwError } from "rxjs";
import { PlatformSessionStore } from "../../application/public-api";
import { PlatformRegionalSettingsComponent } from "./platform-regional-settings.component";

describe("PlatformRegionalSettingsComponent", () => {
  const baseline: RegionalSettings = {
    timezone: "UTC", language: "en", countryRegion: "PE", currency: "PEN",
    dateTimePolicy: "ISO_8601", locale: "en-US", version: 3,
  };

  async function setup() {
    const lease = signal({ epoch: 1 });
    const api = {
      getRegionalSettings: vi.fn(() => of(baseline)),
      updateRegionalSettings: vi.fn(() => of({ body: baseline })),
    };
    TestBed.configureTestingModule({
      imports: [PlatformRegionalSettingsComponent],
      providers: [
        provideRouter([]),
        { provide: NexaTenantAccessGovernanceApi, useValue: api },
        {
          provide: PlatformSessionStore,
          useValue: {
            captureSessionLease: lease,
            isSessionLeaseCurrent: (candidate: unknown) => candidate === lease(),
            state: () => ({ status: "unauthenticated" }),
          },
        },
      ],
    });
    const fixture = TestBed.createComponent(PlatformRegionalSettingsComponent);
    const element: HTMLElement = fixture.nativeElement;
    const render = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const updateTimezone = async (value: string) => {
      const input = element.querySelector<HTMLInputElement>("input[name=timezone]")!;
      input.value = value;
      input.dispatchEvent(new Event("input"));
      await render();
    };
    await render();
    return { api, lease, element, render, updateTimezone };
  }

  it("previews the selected zone and requires a fresh read after a conflict", async () => {
    const { api, element, render, updateTimezone } = await setup();
    const submit = () => element.querySelector<HTMLButtonElement>("button[type=submit]")!;
    await updateTimezone("America/Lima");
    expect(element.querySelector("output")?.textContent).toContain("2026-12-01T13:30");
    api.updateRegionalSettings.mockImplementationOnce(() => throwError(() => new NexaApiError("precondition", 412, null)));
    submit().click();
    await render();
    expect(api.updateRegionalSettings).toHaveBeenCalledWith(expect.objectContaining({ timezone: "America/Lima", currency: "PEN" }), 3);
    expect(submit().disabled).toBe(true);
    expect(element.querySelector("[role=alert]")?.textContent).toContain("Otra persona");

    api.getRegionalSettings.mockReturnValueOnce(of({ ...baseline, timezone: "America/Bogota", version: 4 }));
    [...element.querySelectorAll("button")].find(button => button.textContent?.includes("Cargar valores actuales"))!.click();
    await render();
    expect(element.querySelector<HTMLInputElement>("input[name=timezone]")?.value).toBe("America/Bogota");
    expect(submit().disabled).toBe(true);
  });

  it("ignores a save from a previous active session", async () => {
    const { api, lease, element, render, updateTimezone } = await setup();
    const inFlight = new Subject<{ body: RegionalSettings }>();
    api.updateRegionalSettings.mockReturnValueOnce(inFlight);
    await updateTimezone("America/Lima");
    element.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
    api.getRegionalSettings.mockReturnValueOnce(of({ ...baseline, timezone: "America/Bogota" }));
    lease.set({ epoch: 2 });
    await render();
    inFlight.next({ body: { ...baseline, timezone: "America/Lima", version: 4 } });
    await render();
    expect(element.querySelector<HTMLInputElement>("input[name=timezone]")?.value).toBe("America/Bogota");
    expect(element.textContent).not.toContain("Configuración regional guardada.");
  });
});
