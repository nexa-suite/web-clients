import { TestBed } from '@angular/core/testing';
import { NexaApiError, type OrganizationRegistrationDraft, type RegistrationSnapshot } from '@nexa/api';
import { of, throwError } from 'rxjs';
import {
  OrganizationRegistrationPort,
  REGISTRATION_TERMS_PUBLICATION,
  type RegistrationTermsPublication,
} from './organization-registration.port';
import { OrganizationRegistrationStore } from './organization-registration.store';

function makeDraft(overrides: Partial<OrganizationRegistrationDraft> = {}): OrganizationRegistrationDraft {
  return {
    registrationId: 'reg-1111-2222',
    status: 'DRAFT',
    lastCompletedStep: 0,
    completedSteps: [],
    data: {},
    version: 0,
    createdAt: '2026-11-27T14:00:00Z',
    updatedAt: '2026-11-27T14:00:00Z',
    ...overrides,
  };
}

describe('OrganizationRegistrationStore', () => {
  function setup(terms: RegistrationTermsPublication | null = null) {
    const port: OrganizationRegistrationPort = {
      create: vi.fn(),
      read: vi.fn(),
      save: vi.fn(),
      submit: vi.fn(),
    };
    TestBed.configureTestingModule({
      providers: [
        OrganizationRegistrationStore,
        { provide: OrganizationRegistrationPort, useValue: port },
        { provide: REGISTRATION_TERMS_PUBLICATION, useValue: terms },
      ],
    });
    return {
      store: TestBed.inject(OrganizationRegistrationStore),
      port,
    };
  }

  it('creates a draft, keeps resumeToken out of the signal, and advances steps on save', async () => {
    const { store, port } = setup();
    vi.mocked(port.create).mockReturnValue(
      of<RegistrationSnapshot>({
        draft: makeDraft({ resumeToken: 'secret-resume-token' }),
        etag: '"0"',
      }),
    );
    vi.mocked(port.save).mockReturnValue(
      of<RegistrationSnapshot>({
        draft: makeDraft({
          lastCompletedStep: 1,
          completedSteps: [1],
          version: 1,
          data: { step1: { legalName: 'Andina S.A.C.', displayName: 'Andina' } },
        }),
        etag: '"1"',
      }),
    );

    await store.create();

    expect(store.draft()?.registrationId).toBe('reg-1111-2222');
    expect(store.draft()?.resumeToken).toBeUndefined();
    expect(store.step()).toBe(1);

    await store.save(1, { legalName: 'Andina S.A.C.', displayName: 'Andina' });

    expect(port.save).toHaveBeenCalledWith(
      'reg-1111-2222',
      'secret-resume-token',
      1,
      { legalName: 'Andina S.A.C.', displayName: 'Andina' },
      '"0"',
      expect.any(String),
    );
    expect(store.step()).toBe(2);
    expect(store.draft()?.completedSteps).toEqual([1]);
  });

  it('blocks saving terms or submitting when terms are not published', async () => {
    const { store, port } = setup(null);
    vi.mocked(port.create).mockReturnValue(
      of<RegistrationSnapshot>({
        draft: makeDraft({ resumeToken: 'secret-token', lastCompletedStep: 5, completedSteps: [1, 2, 3, 4, 5], version: 5 }),
        etag: '"5"',
      }),
    );

    await store.create();
    await store.save(6, { termsVersion: '1.0', termsAccepted: true });
    await store.submit();

    expect(port.save).not.toHaveBeenCalled();
    expect(port.submit).not.toHaveBeenCalled();
  });

  it('submits into PENDING_ACTIVATION with published terms and locks editing', async () => {
    const terms: RegistrationTermsPublication = {
      version: '2026-11',
      title: 'Términos de Nexa Operations',
      text: 'Texto publicado de términos.',
    };
    const { store, port } = setup(terms);
    vi.mocked(port.create).mockReturnValue(
      of<RegistrationSnapshot>({
        draft: makeDraft({
          resumeToken: 'secret-token',
          lastCompletedStep: 5,
          completedSteps: [1, 2, 3, 4, 5],
          version: 5,
        }),
        etag: '"5"',
      }),
    );
    vi.mocked(port.save).mockReturnValue(
      of<RegistrationSnapshot>({
        draft: makeDraft({
          lastCompletedStep: 6,
          completedSteps: [1, 2, 3, 4, 5, 6],
          version: 6,
          data: { step6: { termsVersion: '2026-11', termsAccepted: true } },
        }),
        etag: '"6"',
      }),
    );
    vi.mocked(port.submit).mockReturnValue(
      of<RegistrationSnapshot>({
        draft: makeDraft({
          status: 'PENDING_ACTIVATION',
          lastCompletedStep: 6,
          completedSteps: [1, 2, 3, 4, 5, 6],
          version: 7,
        }),
        etag: '"7"',
      }),
    );

    await store.create();
    await store.save(6, { termsVersion: '2026-11', termsAccepted: true });
    await store.submit();

    expect(port.submit).toHaveBeenCalledWith('reg-1111-2222', 'secret-token', '"6"', expect.any(String));
    expect(store.draft()?.status).toBe('PENDING_ACTIVATION');
    expect(store.editable()).toBe(false);
    expect(store.message()).toContain('no otorga acceso inmediato');
  });

  it('preserves exact retry key and etag when a step outcome is uncertain', async () => {
    const { store, port } = setup();
    vi.mocked(port.create).mockReturnValue(
      of<RegistrationSnapshot>({
        draft: makeDraft({ resumeToken: 'secret-token' }),
        etag: '"0"',
      }),
    );
    vi.mocked(port.save)
      .mockReturnValueOnce(throwError(() => new NexaApiError('network', null, { title: 'Network timeout' })))
      .mockReturnValueOnce(
        of<RegistrationSnapshot>({
          draft: makeDraft({ lastCompletedStep: 1, completedSteps: [1], version: 1 }),
          etag: '"1"',
        }),
      );

    await store.create();
    await store.save(1, { legalName: 'Andina', displayName: 'Andina' });

    expect(store.unknownOutcome()).toBe(true);
    expect(store.editable()).toBe(false);

    await store.retry();

    const [firstCall, secondCall] = vi.mocked(port.save).mock.calls;
    expect(secondCall).toEqual(firstCall);
    expect(store.unknownOutcome()).toBe(false);
    expect(store.step()).toBe(2);
  });

  it('preserves the submit command after an unreadable success response', async () => {
    const terms = { version: '2026-11', title: 'Términos', text: 'Texto publicado.' };
    const { store, port } = setup(terms);
    const draft = makeDraft({
      lastCompletedStep: 6,
      completedSteps: [1, 2, 3, 4, 5, 6],
      data: { step6: { termsVersion: terms.version, termsAccepted: true } },
      version: 6,
    });
    vi.mocked(port.create).mockReturnValue(of({ draft: { ...draft, resumeToken: 'secret-token' }, etag: '"6"' }));
    vi.mocked(port.read).mockReturnValue(of({ draft, etag: '"6"' }));
    vi.mocked(port.submit)
      .mockReturnValueOnce(throwError(() => new NexaApiError('http', 200, null)))
      .mockReturnValueOnce(of({ draft: { ...draft, status: 'PENDING_ACTIVATION', version: 7 }, etag: '"7"' }));

    await store.create();
    await store.submit();
    expect(store.unknownOutcome()).toBe(true);

    await store.refresh();
    expect(store.unknownOutcome()).toBe(true);
    expect(store.editable()).toBe(false);
    await store.retry();

    const [firstCall, secondCall] = vi.mocked(port.submit).mock.calls;
    expect(secondCall).toEqual(firstCall);
    expect(secondCall[2]).toBe('"6"');
    expect(store.unknownOutcome()).toBe(false);
    expect(store.draft()?.status).toBe('PENDING_ACTIVATION');
  });

  it('blocks duplicate creation after an unreadable created response', async () => {
    const { store, port } = setup();
    vi.mocked(port.create).mockReturnValue(throwError(() => new NexaApiError('http', 201, null)));

    await store.create();
    await store.create();

    expect(port.create).toHaveBeenCalledOnce();
    expect(store.creationUnknown()).toBe(true);
    expect(store.createResumeFile()).toBeNull();
  });

  it('keeps a slug conflict editable and accepts a corrected slug with the current etag', async () => {
    const { store, port } = setup();
    vi.mocked(port.create).mockReturnValue(of({
      draft: makeDraft({ resumeToken: 'secret-token', lastCompletedStep: 1, completedSteps: [1], version: 1 }),
      etag: '"1"',
    }));
    vi.mocked(port.save)
      .mockReturnValueOnce(throwError(() => new NexaApiError('conflict', 409, { code: 'REGISTRATION_SLUG_CONFLICT' })))
      .mockReturnValueOnce(of({ draft: makeDraft({ lastCompletedStep: 2, completedSteps: [1, 2], version: 2 }), etag: '"2"' }));

    await store.create();
    store.navigate(2);
    const currentDraft = store.draft();
    await store.save(2, { workspaceSlug: 'ocupado' });

    expect(store.workspaceSlugError()).toContain('ya está registrado');
    expect(store.stale()).toBe(false);
    expect(store.editable()).toBe(true);
    expect(store.step()).toBe(2);
    expect(store.draft()).toBe(currentDraft);

    store.clearWorkspaceSlugError();
    expect(store.workspaceSlugError()).toBe('');
    await store.save(2, { workspaceSlug: 'corregido' });

    const [firstCall, secondCall] = vi.mocked(port.save).mock.calls;
    expect(secondCall[3]).toEqual({ workspaceSlug: 'corregido' });
    expect(secondCall[4]).toBe(firstCall[4]);
    expect(secondCall[5]).not.toBe(firstCall[5]);
    expect(store.step()).toBe(3);
  });

  it('keeps the same draft reference when refreshing an unchanged etag', async () => {
    const { store, port } = setup();
    vi.mocked(port.create).mockReturnValue(of({ draft: makeDraft({ resumeToken: 'secret-token' }), etag: '"0"' }));
    vi.mocked(port.read).mockReturnValue(of({ draft: makeDraft(), etag: '"0"' }));

    await store.create();
    const currentDraft = store.draft();
    await store.refresh();

    expect(port.read).toHaveBeenCalledWith('reg-1111-2222', 'secret-token');
    expect(store.draft()).toBe(currentDraft);
  });

  it('marks draft stale on version conflict and recovers after refresh', async () => {
    const { store, port } = setup();
    vi.mocked(port.create).mockReturnValue(
      of<RegistrationSnapshot>({
        draft: makeDraft({ resumeToken: 'secret-token' }),
        etag: '"0"',
      }),
    );
    vi.mocked(port.save).mockReturnValue(
      throwError(() => new NexaApiError('precondition', 412, { title: 'Version conflict', code: 'DRAFT_VERSION_CONFLICT' })),
    );
    vi.mocked(port.read)
      .mockReturnValueOnce(of({ draft: makeDraft(), etag: '"0"' }))
      .mockReturnValueOnce(of({ draft: makeDraft({ version: 2 }), etag: '"2"' }));

    await store.create();
    await store.save(1, { legalName: 'Andina', displayName: 'Andina' });

    expect(store.stale()).toBe(true);
    expect(store.editable()).toBe(false);
    const conflictError = store.error();
    store.navigate(1);
    expect(store.error()).toBe(conflictError);

    await store.refresh();
    expect(store.stale()).toBe(true);
    expect(store.editable()).toBe(false);

    await store.refresh();

    expect(store.stale()).toBe(false);
    expect(store.editable()).toBe(true);
    expect(store.draft()?.version).toBe(2);
    await store.save(1, { legalName: 'Andina', displayName: 'Andina' });
    expect(port.save).toHaveBeenLastCalledWith('reg-1111-2222', 'secret-token', 1,
      { legalName: 'Andina', displayName: 'Andina' }, '"2"', expect.any(String));
  });

  it('exports only the authority needed to resume and uses the recovered etag for new edits', async () => {
    const { store, port } = setup();
    const draft = makeDraft({
      lastCompletedStep: 2,
      completedSteps: [1, 2],
      data: { step1: { legalName: 'Andina', displayName: 'Andina' } },
      version: 2,
    });
    vi.mocked(port.read).mockReturnValue(of({ draft, etag: '"2"' }));
    vi.mocked(port.save).mockReturnValue(of({ draft: { ...draft, lastCompletedStep: 3, version: 3 }, etag: '"3"' }));

    expect(store.createResumeFile()).toBeNull();
    expect(await store.resume(draft.registrationId, 'saved-token')).toBe(true);
    expect(store.draft()?.resumeToken).toBeUndefined();
    expect(store.step()).toBe(3);
    expect(JSON.parse(store.createResumeFile()!)).toEqual({ registrationId: draft.registrationId, resumeToken: 'saved-token' });
    expect(await store.resume('another-registration', 'another-token')).toBe(false);
    expect(port.read).toHaveBeenCalledOnce();

    await store.save(3, { operationCategory: 'foodServiceSupplier' });
    expect(port.save).toHaveBeenCalledWith(draft.registrationId, 'saved-token', 3,
      { operationCategory: 'foodServiceSupplier' }, '"2"', expect.any(String));
  });

  it('recovers a submitted draft after denied or mismatched reads', async () => {
    const { store, port } = setup();
    const draft = makeDraft({ status: 'PENDING_ACTIVATION', lastCompletedStep: 6, version: 7 });
    vi.mocked(port.create).mockReturnValue(throwError(() => new NexaApiError('network', 0, null)));
    vi.mocked(port.read)
      .mockReturnValueOnce(throwError(() => new NexaApiError('not-found', 404, null)))
      .mockReturnValueOnce(of({ draft: { ...draft, registrationId: 'another-registration' }, etag: '"7"' }))
      .mockReturnValueOnce(of({ draft, etag: '"7"' }));

    await store.create();
    expect(store.creationUnknown()).toBe(true);

    expect(await store.resume(draft.registrationId, 'invalid-token')).toBe(false);
    expect(await store.resume(draft.registrationId, 'saved-token')).toBe(false);
    expect(store.draft()).toBeNull();
    expect(store.createResumeFile()).toBeNull();

    expect(await store.resume(draft.registrationId, 'saved-token')).toBe(true);
    expect(store.creationUnknown()).toBe(false);
    expect(store.accessUnavailable()).toBe(false);
    expect(store.draft()?.status).toBe('PENDING_ACTIVATION');
    expect(store.editable()).toBe(false);
    expect(store.step()).toBe(6);
  });
});
