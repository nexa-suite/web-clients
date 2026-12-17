import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InternalConsole } from './internal-console';

describe('InternalConsole', () => {
  let fixture: ComponentFixture<InternalConsole>;
  let root: HTMLElement;
  const observedAt = '2026-12-12T12:00:00Z';
  const request = {
    id: 'request', tenantId: 'company', workspaceId: 'workspace', resourceId: 'order',
    requestedByOperatorId: 'operator', approvedByOperatorId: 'reviewer', status: 'APPROVED',
    expiresAt: '2026-12-12T12:00:30Z',
  };
  let replies: Record<string, unknown>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date(observedAt));
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    replies = {
      operator: { operatorId: 'operator' },
      onboarding: [],
      'onboarding-summary': { observedAt, total: 15, ready: 11, pending: 2, processing: 1, attention: 1 },
      'operations-summary': {
        observedAt, incidentWindowStart: '2026-11-12T12:00:00Z',
        databases: { total: 12, ready: 10, provisioning: 1, suspended: 1, failed: 0 },
        incidents: { open: 1, openedInWindow: 2, resolvedInWindow: 1 },
      },
      'runtime-health': { observedAt, api: 'UP', database: 'UP', traffic: { responses: 55, serverErrors: 2 } },
      'service-incidents': [],
      'support-requests': [request],
      'support-requests/request/sales-order': { status: 'CONFIRMED', total: 129, currency: 'PEN', version: 2 },
    };
    vi.stubGlobal('fetch', async (path: string) => {
      const key = path === '/operator' ? 'operator' : path.replace('/api/v1/internal/console/', '');
      const value = replies[key];
      const status = typeof value === 'number' ? value : 200;
      return { ok: status === 200, status, json: async () => value };
    });
    fixture = TestBed.createComponent(InternalConsole);
    root = fixture.nativeElement;
  });

  afterEach(() => {
    fixture.destroy();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function render(elapsed = 0) {
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(elapsed);
    fixture.detectChanges();
  }

  async function openOrder() {
    await render();
    root.querySelector<HTMLButtonElement>('.support-card button')!.click();
    await render();
    expect(root.textContent).toContain('129 PEN');
  }

  it('removes stale or inconsistent metrics without dropping a valid support list', async () => {
    await render();
    expect(root.querySelector('#operations-summary dd')?.textContent).toBe('12');
    expect(root.querySelector('#onboarding-summary dd')?.textContent).toBe('15');
    expect(root.textContent).toContain('Respuestas HTTP');
    replies['operations-summary'] = 503;
    replies['onboarding-summary'] = { observedAt, total: 15, ready: 21, pending: 2, processing: 1, attention: 1 };
    replies['runtime-health'] = { observedAt, api: 'UP', database: 'UP', traffic: { responses: 1, serverErrors: 2 } };
    root.querySelector<HTMLButtonElement>('.refresh')!.click();
    await render();
    expect(root.querySelector('#operations-summary dd')).toBeNull();
    expect(root.querySelector('#onboarding-summary dd')).toBeNull();
    expect(root.textContent).not.toContain('Respuestas HTTP');
    expect(root.textContent).toContain('Consultar pedido');
  });

  it.each([401, 403])('removes operator data on a %i grant refresh', async status => {
    await openOrder();
    replies['support-requests'] = status;
    await render(5000);
    expect(root.textContent).not.toContain('129 PEN');
    expect(root.querySelector('#support')).toBeNull();
    expect(root.querySelector('#operations-summary')).toBeNull();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('no tiene acceso');
  });

  it('closes support on a temporary failure and refreshes without reopening the order', async () => {
    await openOrder();
    replies['support-requests'] = 503;
    await render(5000);
    expect(root.querySelector('#support')).toBeNull();
    expect(root.querySelector('#operations-summary')).not.toBeNull();
    replies['support-requests'] = [request];
    root.querySelector<HTMLButtonElement>('.refresh')!.click();
    await render();
    expect(root.textContent).toContain('Consultar pedido');
    expect(root.textContent).not.toContain('129 PEN');
  });

  it('hides an expired order even between refreshes', async () => {
    replies['support-requests'] = [{ ...request, expiresAt: '2026-12-12T12:00:02Z' }];
    await openOrder();
    await render(2000);
    expect(root.textContent).not.toContain('129 PEN');
    expect(root.textContent).not.toContain('Consultar pedido');
  });
});
