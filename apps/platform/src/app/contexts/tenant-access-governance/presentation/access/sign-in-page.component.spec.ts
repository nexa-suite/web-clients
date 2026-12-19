import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { NexaApiError } from '@nexa/api';
import type { SessionResponse, BrowserSignInResult, AccessContextResponse } from '@nexa/api';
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
  const option: AccessContextResponse = {
    membershipId: 'member', tenantId: 'tenant', tenantName: 'Company', tenantSlug: 'company',
    workspaceId: 'workspace', workspaceName: 'Operations', workspaceSlug: 'icisa-ops',
  };
  let selectInitialContext: ReturnType<typeof vi.fn>;
  let signInMock: ReturnType<typeof vi.fn>;
  let returnUrlParam: string | null;
  const sessionState = signal<PlatformSessionState>({ status: 'unauthenticated' });

  beforeEach(async () => {
    returnUrlParam = null;
    sessionState.set({ status: 'unauthenticated' });
    signInMock = vi.fn(() => {
      sessionState.set({ status: 'authenticated', session });
      return of({ outcome: 'SESSION_ESTABLISHED', session });
    });
    selectInitialContext = vi.fn(() => {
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
            identitySignIn: signInMock,
            selectInitialContext,
          },
        },
      ],
    }).compileComponents();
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

  it('signs in with credentials only and redirects to an internal return URL', () => {
    returnUrlParam = '/fulfillment-delivery';
    const navigateByUrl = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#workspace-slug')).toBeNull();
    component.identifier.set('operator@company.test');
    component.password.set('synthetic-password');
    component.signIn(new SubmitEvent('submit'));
    fixture.detectChanges();
    expect(signInMock).toHaveBeenCalledWith({ identifier: 'operator@company.test', password: 'synthetic-password' });
    expect(component.password()).toBe('');
    expect(navigateByUrl).toHaveBeenCalledWith('/fulfillment-delivery');
  });

  it('shows only server-returned contexts and waits for explicit selection', () => {
    signInMock.mockReturnValue(of({ outcome: 'CONTEXT_SELECTION_REQUIRED', accessContexts: [option] }));
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    component.identifier.set('operator@company.test');
    component.password.set('synthetic-password');
    component.signIn(new SubmitEvent('submit'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="platform-access-context"]')?.textContent).toContain('Company');
    expect(selectInitialContext).not.toHaveBeenCalled();
    component.selectContext({ ...option, membershipId: 'unlisted' });
    expect(selectInitialContext).not.toHaveBeenCalled();
    component.selectContext(option);
    expect(selectInitialContext).toHaveBeenCalledWith('member');
  });

  it('reports a missing active context without navigating', () => {
    signInMock.mockReturnValue(of({ outcome: 'NO_WORK_CONTEXT' }));
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    component.identifier.set('operator@company.test');
    component.password.set('synthetic-password');
    component.signIn(new SubmitEvent('submit'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('no active Operations workspace');
    expect(component.password()).toBe('');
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
      'We could not verify your sign-in details. Check your credentials and try again.',
    ],
  ])('presents sign-in progress and a safe retry message for %s', async (error, expected) => {
    const pending = new Subject<BrowserSignInResult>();
    signInMock.mockReturnValue(pending);
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    const element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();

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
  });

  it('ignores repeated submissions and does not redirect after leaving', () => {
    const pending = new Subject<BrowserSignInResult>();
    signInMock.mockReturnValue(pending);
    const navigateByUrl = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    fixture.detectChanges();
    component.identifier.set('operator@company.test');
    component.password.set('synthetic-password');
    component.signIn(new SubmitEvent('submit'));
    component.signIn(new SubmitEvent('submit'));
    expect(signInMock).toHaveBeenCalledOnce();
    fixture.destroy();
    sessionState.set({ status: 'authenticated', session });
    pending.next({ outcome: 'SESSION_ESTABLISHED', session });
    expect(navigateByUrl).not.toHaveBeenCalled();
  });

  it('rejects external returnUrl redirects and falls back to root', () => {
    returnUrlParam = '//evil.example/phish';
    const router = TestBed.inject(Router);
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    component.identifier.set('operator@company.test');
    component.password.set('ValidPassword123!');
    component.signIn(new SubmitEvent('submit'));
    fixture.detectChanges();

    expect(navigateByUrl).toHaveBeenCalledWith('/');
  });

  it('rejects backslash-prefixed returnUrl redirects and falls back to root', () => {
    returnUrlParam = '/\\evil.example';
    const router = TestBed.inject(Router);
    const navigateByUrl = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);

    const fixture = TestBed.createComponent(SignInPageComponent);
    const component = fixture.componentInstance;
    component.identifier.set('operator@company.test');
    component.password.set('ValidPassword123!');
    component.signIn(new SubmitEvent('submit'));
    fixture.detectChanges();

    expect(navigateByUrl).toHaveBeenCalledWith('/');
  });
});
