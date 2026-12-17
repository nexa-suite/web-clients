import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { NexaApiError } from '@nexa/api';
import type { SessionResponse, WorkspacePreviewResponse } from '@nexa/api';
import { of, Subject } from 'rxjs';
import { PlatformSessionStore, type PlatformSessionState } from '../../application/platform-session.store';
import { SignInPageComponent } from './sign-in-page.component';

describe('SignInPageComponent', () => {
  const session: SessionResponse = {
    user: { userId: 'operator', displayName: 'Operator' },
    tenant: { tenantId: 'tenant', tenantSlug: 'company' },
    workspace: { workspaceId: 'workspace', workspaceSlug: 'icisa-ops' },
    membership: { membershipId: 'member', roles: [], permissions: [] },
    surface: 'PLATFORM',
  };
  const availableWorkspace: WorkspacePreviewResponse = { recognized: true, loginAvailable: true };
  let previewRequests: Subject<WorkspacePreviewResponse>[];
  let previewWorkspace: ReturnType<typeof vi.fn>;
  let signInMock: ReturnType<typeof vi.fn>;
  let returnUrlParam: string | null;
  const sessionState = signal<PlatformSessionState>({ status: 'unauthenticated' });

  beforeEach(async () => {
    previewRequests = [];
    returnUrlParam = null;
    sessionState.set({ status: 'unauthenticated' });
    previewWorkspace = vi.fn(() => {
      const request = new Subject<WorkspacePreviewResponse>();
      previewRequests.push(request);
      return request.asObservable();
    });
    signInMock = vi.fn(() => {
      sessionState.set({ status: 'authenticated', session });
      return of(session);
    });

    await TestBed.configureTestingModule({
      imports: [SignInPageComponent],
      providers: [
        provideRouter([]),
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              queryParamMap: {
                get: (key: string) => (key === 'returnUrl' ? returnUrlParam : null),
              },
            },
          },
        },
        {
          provide: PlatformSessionStore,
          useValue: {
            state: sessionState,
            previewWorkspace,
            signIn: signInMock,
          },
        },
      ],
    }).compileComponents();
  });

  it('ignores a stale workspace preview after a newer slug has been checked', () => {
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;

    component.setWorkspaceSlug('older-workspace');
    component.previewWorkspace();
    component.setWorkspaceSlug('current-workspace');
    component.previewWorkspace();

    const currentPreview: WorkspacePreviewResponse = {
      recognized: true,
      loginAvailable: true,
      displayName: 'Current Workspace',
    };
    previewRequests[1].next(currentPreview);
    previewRequests[0].next({
      recognized: true,
      loginAvailable: true,
      displayName: 'Older Workspace',
    });

    expect(previewWorkspace).toHaveBeenCalledTimes(2);
    expect(component.preview()).toEqual(currentPreview);
    expect(component.previewedSlug()).toBe('current-workspace');
    expect(component.canSignIn()).toBe(true);
    expect(component.previewing()).toBe(false);
  });

  it('renders the Operations canopy, recovery link, and separate Registrar empresa callout', () => {
    const fixture = TestBed.createComponent(SignInPageComponent);
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('.operations-brand__surface')?.textContent?.trim()).toBe('Operations');
    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Sign in to your workspace');

    const registerCallout = element.querySelector('[data-testid="register-company-callout"]');
    expect(registerCallout).not.toBeNull();
    expect(registerCallout?.textContent).toContain('Registrar empresa');

    const registerAction = element.querySelector('[data-testid="register-company-action"]');
    expect(registerAction?.tagName).toBe('A');
    expect(registerAction?.getAttribute('href')).toBe('/register');

    const forgotLink = element.querySelector('a[href="/forgot-password"]');
    expect(forgotLink).not.toBeNull();
  });

  it('shows unavailable state when the API rejects workspace sign-in availability', () => {
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;

    component.setWorkspaceSlug('unknown-space');
    component.previewWorkspace();
    previewRequests[0].next({ recognized: false, loginAvailable: false });
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(component.canSignIn()).toBe(false);
    expect(element.querySelector('[data-testid="workspace-preview-unavailable"]')).not.toBeNull();
    expect(element.querySelector('[data-testid="sign-in-submit"]')).toBeNull();
  });

  it('authenticates against the verified workspace and navigates to a safe internal returnUrl', () => {
    returnUrlParam = '/fulfillment-delivery';
    const router = TestBed.inject(Router);
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    component.setWorkspaceSlug('icisa-ops');
    component.previewWorkspace();
    previewRequests[0].next({
      recognized: true,
      loginAvailable: true,
      displayName: 'ICISA Ops',
      workspaceUrl: 'https://ops.nexa.local/icisa-ops',
    });
    fixture.detectChanges();

    component.identifier.set('operator@company.test');
    component.password.set('ValidPassword123!');
    component.signIn(new SubmitEvent('submit'));
    fixture.detectChanges();

    expect(signInMock).toHaveBeenCalledWith({
      identifier: 'operator@company.test',
      password: 'ValidPassword123!',
      workspaceSlug: 'icisa-ops',
    });
    expect(component.password()).toBe('');
    expect(navigateByUrl).toHaveBeenCalledOnce();
    expect(navigateByUrl).toHaveBeenCalledWith('/fulfillment-delivery');
  });

  it('redirects an already authenticated session once', () => {
    const router = TestBed.inject(Router);
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    sessionState.set({ status: 'authenticated', session });

    const fixture = TestBed.createComponent(SignInPageComponent);
    fixture.detectChanges();
    fixture.detectChanges();

    expect(navigateByUrl).toHaveBeenCalledOnce();
    expect(navigateByUrl).toHaveBeenCalledWith('/');
  });

  it.each([
    [
      new NexaApiError('rate-limited', 429, null),
      'Too many sign-in attempts. Wait a few minutes before trying again.',
    ],
    [
      new NexaApiError('unauthenticated', 401, { detail: 'Private provider diagnostics' }),
      'We could not verify your sign-in details. Check your workspace and credentials and try again.',
    ],
  ])('presents sign-in progress and a safe retry message for %s', async (error, expected) => {
    const pending = new Subject<SessionResponse>();
    signInMock.mockReturnValue(pending);
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    const element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();

    component.setWorkspaceSlug('icisa-ops');
    component.previewWorkspace();
    previewRequests[0].next(availableWorkspace);
    component.identifier.set('operator@company.test');
    component.password.set('synthetic password');
    component.signIn(new SubmitEvent('submit'));
    await fixture.whenStable();

    expect(element.querySelector('.form-status')?.textContent?.trim()).toBe('Signing in…');
    expect(element.querySelector<HTMLInputElement>('#password')?.disabled).toBe(true);

    pending.error(error);
    await fixture.whenStable();

    expect(element.querySelector('[role="alert"]')?.textContent?.trim()).toBe(expected);
    expect(element.querySelector<HTMLInputElement>('#identifier')?.value).toBe('operator@company.test');
    expect(element.querySelector<HTMLInputElement>('#password')?.value).toBe('');
    expect(component.canSignIn()).toBe(true);
  });

  it('ignores repeated preview and sign-in submissions and does not redirect after leaving', () => {
    const pendingSignIn = new Subject<SessionResponse>();
    signInMock.mockReturnValue(pendingSignIn);
    const router = TestBed.inject(Router);
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();

    component.setWorkspaceSlug('icisa-ops');
    component.signIn(new SubmitEvent('submit'));
    component.signIn(new SubmitEvent('submit'));
    expect(previewWorkspace).toHaveBeenCalledOnce();
    previewRequests[0].next(availableWorkspace);

    component.identifier.set('operator@company.test');
    component.password.set('ValidPassword123!');
    component.signIn(new SubmitEvent('submit'));
    component.signIn(new SubmitEvent('submit'));
    expect(signInMock).toHaveBeenCalledOnce();

    fixture.destroy();
    sessionState.set({ status: 'authenticated', session });
    pendingSignIn.next(session);
    pendingSignIn.complete();

    expect(navigateByUrl).not.toHaveBeenCalled();
  });

  it('moves focus to identity after preview and back to workspace when resetting', () => {
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    const element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();

    component.setWorkspaceSlug('icisa-ops');
    component.previewWorkspace();
    previewRequests[0].next(availableWorkspace);
    fixture.detectChanges();
    expect(element.querySelectorAll('#identifier')).toHaveLength(1);
    expect(document.activeElement).toBe(element.querySelector('input#identifier'));

    element.querySelector<HTMLButtonElement>('.workspace-preview__switch')?.click();
    fixture.detectChanges();
    expect(element.querySelectorAll('#workspace-slug')).toHaveLength(1);
    expect(document.activeElement).toBe(element.querySelector('input#workspace-slug'));
  });

  it('rejects external returnUrl redirects and falls back to root', () => {
    returnUrlParam = '//evil.example/phish';
    const router = TestBed.inject(Router);
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    component.setWorkspaceSlug('icisa-ops');
    component.previewWorkspace();
    previewRequests[0].next({ recognized: true, loginAvailable: true });
    component.identifier.set('operator@company.test');
    component.password.set('ValidPassword123!');
    component.signIn(new SubmitEvent('submit'));
    fixture.detectChanges();

    expect(navigateByUrl).toHaveBeenCalledWith('/');
  });

  it('clears preview and password when editing or switching workspace', () => {
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;

    component.setWorkspaceSlug('icisa-ops');
    component.previewWorkspace();
    previewRequests[0].next({ recognized: true, loginAvailable: true });
    component.password.set('temp-secret');

    component.setWorkspaceSlug('other-ops');
    expect(component.preview()).toBeNull();
    expect(component.password()).toBe('');

    component.previewWorkspace();
    previewRequests[1].next({ recognized: true, loginAvailable: true });
    component.password.set('temp-secret-2');

    component.resetWorkspacePreview();

    expect(component.preview()).toBeNull();
    expect(component.canSignIn()).toBe(false);
    expect(component.password()).toBe('');
  });

  it('rejects backslash-prefixed returnUrl redirects and falls back to root', () => {
    returnUrlParam = '/\\evil.example';
    const router = TestBed.inject(Router);
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    component.setWorkspaceSlug('icisa-ops');
    component.previewWorkspace();
    previewRequests[0].next({ recognized: true, loginAvailable: true });
    component.identifier.set('operator@company.test');
    component.password.set('ValidPassword123!');
    component.signIn(new SubmitEvent('submit'));
    fixture.detectChanges();

    expect(navigateByUrl).toHaveBeenCalledWith('/');
  });
});
