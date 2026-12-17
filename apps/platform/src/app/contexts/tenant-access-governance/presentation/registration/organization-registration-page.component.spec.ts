import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { OrganizationRegistrationDraft, RegistrationSnapshot } from '@nexa/api';
import { of } from 'rxjs';
import {
  OrganizationRegistrationPort,
  REGISTRATION_TERMS_PUBLICATION,
  type RegistrationTermsPublication,
} from '../../application/organization-registration.port';
import { OrganizationRegistrationStore } from '../../application/organization-registration.store';
import { OrganizationRegistrationPageComponent } from './organization-registration-page.component';

function draftSnapshot(overrides: Partial<OrganizationRegistrationDraft> = {}, etag = '"0"'): RegistrationSnapshot {
  return {
    draft: {
      registrationId: 'reg-abc-123',
      status: 'DRAFT',
      lastCompletedStep: 0,
      completedSteps: [],
      data: {},
      version: 0,
      createdAt: '2026-11-27T14:00:00Z',
      updatedAt: '2026-11-27T14:00:00Z',
      resumeToken: 'memory-token',
      ...overrides,
    },
    etag,
  };
}

describe('OrganizationRegistrationPageComponent', () => {
  async function createFixture(terms: RegistrationTermsPublication | null = null) {
    const port: OrganizationRegistrationPort = {
      create: vi.fn(),
      read: vi.fn(),
      save: vi.fn(),
      submit: vi.fn(),
    };

    await TestBed.configureTestingModule({
      imports: [OrganizationRegistrationPageComponent],
      providers: [
        provideRouter([]),
        OrganizationRegistrationStore,
        { provide: OrganizationRegistrationPort, useValue: port },
        { provide: REGISTRATION_TERMS_PUBLICATION, useValue: terms },
      ],
    }).compileComponents();

    const fixture = TestBed.createComponent(OrganizationRegistrationPageComponent);
    fixture.detectChanges();
    return {
      fixture,
      component: fixture.componentInstance,
      store: TestBed.inject(OrganizationRegistrationStore),
      port,
    };
  }

  it('renders the start panel and return links to Operations sign-in', async () => {
    const { fixture } = await createFixture();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('[data-testid="registration-start-panel"]')).not.toBeNull();
    expect(element.querySelector('[data-testid="create-registration-draft"]')).not.toBeNull();
    expect(element.querySelector('label[for="resume-file"]')).not.toBeNull();
    expect(element.querySelector('[data-testid="registration-return-sign-in"]')?.getAttribute('href')).toBe('/sign-in');
  });

  it('resumes a saved registration using an explicitly selected access file', async () => {
    const { fixture, component, store, port } = await createFixture();
    const registrationId = 'dd59ee1e-e48c-45f0-be5e-6a1a2b03df67';
    const resumeToken = 'a'.repeat(43);
    vi.mocked(port.read).mockReturnValue(of(draftSnapshot({
      registrationId, resumeToken: undefined, lastCompletedStep: 1, completedSteps: [1],
      data: { step1: { legalName: 'Andina S.A.C.', displayName: 'Andina' } },
    }, '"1"')));
    const file = new File([], 'acceso.json');
    Object.defineProperty(file, 'text', {
      value: async () => JSON.stringify({ registrationId, resumeToken }),
    });
    const input = document.createElement('input');
    input.type = 'file';
    Object.defineProperty(input, 'files', { value: { item: () => file } });

    await component.openResumeFile(input);
    fixture.detectChanges();

    expect(port.read).toHaveBeenCalledWith(registrationId, resumeToken);
    expect(store.step()).toBe(2);
    expect(fixture.nativeElement.textContent).not.toContain(resumeToken);
  });

  it('validates required fields and workspace slug format before saving', async () => {
    const { fixture, component, store, port } = await createFixture();
    vi.mocked(port.create).mockReturnValue(of(draftSnapshot()));
    await store.create();
    fixture.detectChanges();

    component.save(new Event('submit'));
    fixture.detectChanges();

    expect(port.save).not.toHaveBeenCalled();
    expect(component.fieldErrors()['legalName']).toBeTruthy();
    expect(component.fieldErrors()['displayName']).toBeTruthy();

    vi.mocked(port.save).mockReturnValue(
      of(draftSnapshot({
        lastCompletedStep: 1,
        completedSteps: [1],
        version: 1,
        data: { step1: { legalName: 'Andina S.A.C.', displayName: 'Andina', businessIdentifier: '20123456789' } },
      }, '"1"')),
    );
    component.setValue('legalName', 'Andina S.A.C.');
    component.setValue('displayName', 'Andina');
    component.setValue('businessIdentifier', '20123456789');
    component.save(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(store.step()).toBe(2);

    component.setValue('workspaceName', 'Operaciones Lima');
    component.setValue('workspaceSlug', 'ab');
    component.setValue('storageSiteName', 'Almacén Norte');
    component.setValue('storageSiteAddress', 'Av. Industrial 120');
    component.save(new Event('submit'));
    fixture.detectChanges();

    expect(component.fieldErrors()['workspaceSlug']).toContain('3 y 80');
  });

  it('shows unpublished terms notice on step 6 and keeps submission disabled', async () => {
    const { fixture, store, port } = await createFixture(null);
    vi.mocked(port.create).mockReturnValue(
      of(draftSnapshot({
        lastCompletedStep: 5,
        completedSteps: [1, 2, 3, 4, 5],
        version: 5,
        data: {
          step1: { legalName: 'Andina S.A.C.', displayName: 'Andina' },
          step2: {
            workspaceName: 'Operaciones Lima',
            workspaceSlug: 'andina-ops',
            storageSiteName: 'Centro Norte',
            storageSiteAddress: 'Av. Industrial 120',
          },
          step3: { operationCategory: 'b2bColdChainDistributor' },
          step4: { founderDisplayName: 'Camila Paredes', founderEmail: 'camila@andina.test' },
          step5: { referencePlan: 'Professional' },
        },
      }, '"5"')),
    );

    await store.create();
    store.navigate(6);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('[data-testid="registration-review"]')).not.toBeNull();
    expect(element.querySelector('[data-testid="registration-terms-unpublished"]')).not.toBeNull();
    expect(element.querySelector('[data-testid="registration-non-auth-notice"]')).not.toBeNull();
    expect(fixture.componentInstance.canSubmit()).toBe(false);
  });

  it('allows accepting published terms, submitting, and viewing PENDING_ACTIVATION state', async () => {
    const terms: RegistrationTermsPublication = {
      version: '2026-11',
      title: 'Términos de registro de Nexa',
      text: 'Condiciones publicadas para el alta de empresa.',
    };
    const { fixture, component, store, port } = await createFixture(terms);
    const fullData = {
      step1: { legalName: 'Andina S.A.C.', displayName: 'Andina', businessIdentifier: '20123456789' },
      step2: {
        workspaceName: 'Operaciones Lima',
        workspaceSlug: 'andina-ops',
        storageSiteName: 'Centro Norte',
        storageSiteAddress: 'Av. Industrial 120',
      },
      step3: { operationCategory: 'b2bColdChainDistributor' },
      step4: { founderDisplayName: 'Camila Paredes', founderEmail: 'camila@andina.test' },
      step5: { referencePlan: 'Standard' },
    };

    vi.mocked(port.create).mockReturnValue(
      of(draftSnapshot({ lastCompletedStep: 5, completedSteps: [1, 2, 3, 4, 5], version: 5, data: fullData }, '"5"')),
    );
    vi.mocked(port.save).mockReturnValue(
      of(draftSnapshot({
        lastCompletedStep: 6,
        completedSteps: [1, 2, 3, 4, 5, 6],
        version: 6,
        data: { ...fullData, step6: { termsVersion: '2026-11', termsAccepted: true } },
      }, '"6"')),
    );
    vi.mocked(port.submit).mockReturnValue(
      of(draftSnapshot({
        status: 'PENDING_ACTIVATION',
        lastCompletedStep: 6,
        completedSteps: [1, 2, 3, 4, 5, 6],
        version: 7,
        data: { ...fullData, step6: { termsVersion: '2026-11', termsAccepted: true } },
      }, '"7"')),
    );

    await store.create();
    store.navigate(6);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="registration-terms-published"]')).not.toBeNull();
    component.termsAccepted.set(true);
    component.saveTerms();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(component.canSubmit()).toBe(true);

    component.termsAccepted.set(false);
    component.submit();
    fixture.detectChanges();
    expect(component.canSubmit()).toBe(false);
    expect(port.submit).not.toHaveBeenCalled();

    component.termsAccepted.set(true);
    component.submit();
    await fixture.whenStable();
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    const activationPanel = element.querySelector('[data-testid="registration-activation-state"]');
    expect(activationPanel).not.toBeNull();
    expect(activationPanel?.textContent).toContain('Pendiente de activación');
    expect(activationPanel?.textContent).toContain('reg-abc-123');
    expect(activationPanel?.textContent).toContain('El envío no autoriza el acceso todavía');
  });

  it('locks step navigation and surfaces a prominent refresh action when draft is stale', async () => {
    const { fixture, component, store, port } = await createFixture();
    vi.mocked(port.create).mockReturnValue(
      of(draftSnapshot({ lastCompletedStep: 2, completedSteps: [1, 2], version: 2 }, '"2"')),
    );
    await store.create();
    store.stale.set(true);
    store.error.set('El borrador cambió. Actualiza el estado antes de volver a guardar.');
    fixture.detectChanges();

    expect(component.canNavigateTo(1)).toBe(false);
    expect(component.canNavigateTo(2)).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="refresh-stale-draft"]')).not.toBeNull();
  });
});
