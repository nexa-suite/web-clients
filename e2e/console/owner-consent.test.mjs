import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { disposableFixture } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse, signIn } from '../../tooling/playwright/disposable-session.mjs';

const consoleOrigin = 'https://localhost:8443';
const platformOrigin = 'http://127.0.0.1:8000';
const onboardingSummary = '/internal/console/onboarding-summary';
const operationsSummary = '/internal/console/operations-summary';
const support = '/internal/console/support-requests';
const incidents = '/internal/console/service-incidents';

async function operatorPage(browser, directory, name) {
  const page = await browser.newPage({
    ignoreHTTPSErrors: true,
    clientCertificates: [{
      origin: consoleOrigin,
      certPath: join(directory, name + '.crt'),
      keyPath: join(directory, name + '.key'),
    }],
  });
  const [supportResponse] = await Promise.all([apiResponse(page, support), page.goto(consoleOrigin)]);
  assert.equal(supportResponse.status(), 200, 'The certified operator must be able to load support requests');
  await expect(page.getByLabel('ID de empresa')).toBeVisible({ timeout: 10000 });
  return page;
}

async function perform(page, path, button, method = 'POST') {
  const [body] = await Promise.all([
    apiResponse(page, path, method).then(response => {
      assert.ok(response.ok(), `${method} ${path} returned HTTP ${response.status()}`);
      return response.json();
    }),
    button.click(),
  ]);
  return body;
}

test('renders authenticated provisioning totals and recovers independently from an unavailable summary', { timeout: 45_000 }, async () => {
  const fixture = disposableFixture();
  const certificates = process.env.NEXA_CONSOLE_TEST_CERT_DIR;
  assert.ok(fixture && certificates, 'Supply a disposable fixture and operator certificates.');
  assert.equal((await fetch(fixture.origin + '/api/v1' + onboardingSummary)).status, 403);
  const browser = await chromium.launch();
  try {
    const page = await operatorPage(browser, certificates, 'requester');
    const section = page.getByRole('region', { name: 'Resumen de aprovisionamiento' });
    const refresh = page.getByRole('button', { name: 'Actualizar' });
    const [response] = await Promise.all([apiResponse(page, onboardingSummary), refresh.click()]);
    assert.equal(response.status(), 200);
    assert.match(response.headers()['cache-control'], /no-store/);
    const summary = await response.json();
    assert.deepEqual(Object.keys(summary).sort(), ['attention', 'observedAt', 'pending', 'processing', 'ready', 'total']);
    assert.equal(summary.total, summary.pending + summary.processing + summary.ready + summary.attention);
    const fields = {
      total: 'Total de tareas', pending: 'Pendientes', processing: 'En proceso',
      ready: 'Listas', attention: 'Requieren revisión',
    };
    for (const [field, label] of Object.entries(fields)) {
      assert.ok(Number.isSafeInteger(summary[field]) && summary[field] >= 0, `Invalid metric ${field}`);
      const metric = section.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) });
      await expect(metric.locator('dd')).toHaveText(summary[field].toLocaleString('es-PE'));
    }
    await expect(section.locator('time')).toHaveAttribute('datetime', summary.observedAt);
    await expect(page.getByText('Hasta 50 altas y tareas recientes de la plataforma.')).toBeVisible();

    const route = '**/onboarding-summary';
    await page.route(route, request => request.fulfill({ status: 503, body: '' }));
    await refresh.click();
    await expect(section.getByText('No se pudo consultar el resumen.', { exact: false })).toBeVisible();
    await expect(section.locator('dl')).toHaveCount(0);
    await expect(page.getByLabel('Buscar por ID (empresa, espacio o alta)')).toBeVisible();
    await expect(page.getByLabel('ID de empresa')).toBeVisible();
    await page.unroute(route);
    await refresh.click();
    await expect(section.getByText('Total de tareas', { exact: true })).toBeVisible();
    for (const width of [320, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
  } finally {
    await browser.close();
  }
});

test('shows global operational metrics and recovers independently from an unavailable query', { timeout: 45_000 }, async () => {
  const fixture = disposableFixture();
  const certificates = process.env.NEXA_CONSOLE_TEST_CERT_DIR;
  assert.ok(fixture && certificates, 'Supply a disposable fixture and operator certificates.');
  assert.equal((await fetch(fixture.origin + '/api/v1' + operationsSummary)).status, 403);
  const browser = await chromium.launch();
  try {
    const page = await operatorPage(browser, certificates, 'requester');
    const section = page.getByRole('region', { name: 'Operación global' });
    const refresh = page.getByRole('button', { name: 'Actualizar' });
    const [response] = await Promise.all([apiResponse(page, operationsSummary), refresh.click()]);
    assert.equal(response.status(), 200);
    assert.match(response.headers()['cache-control'], /no-store/);
    const metrics = await response.json();
    assert.deepEqual(Object.keys(metrics).sort(), ['databases', 'incidentWindowStart', 'incidents', 'observedAt']);
    assert.equal(metrics.databases.total, metrics.databases.ready + metrics.databases.provisioning
      + metrics.databases.suspended + metrics.databases.failed);
    assert.ok(metrics.databases.total >= 2);
    assert.equal(Date.parse(metrics.observedAt) - Date.parse(metrics.incidentWindowStart), 30 * 24 * 60 * 60 * 1000);
    for (const [label, count] of [
      ['Bases vinculadas', metrics.databases.total], ['Listas', metrics.databases.ready],
      ['En aprovisionamiento', metrics.databases.provisioning], ['Suspendidas', metrics.databases.suspended],
      ['Fallidas', metrics.databases.failed], ['Abiertas ahora', metrics.incidents.open],
      ['Aperturas en 30 días', metrics.incidents.openedInWindow], ['Resoluciones en 30 días', metrics.incidents.resolvedInWindow],
    ]) {
      assert.ok(Number.isSafeInteger(count) && count >= 0);
      const metric = section.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) });
      await expect(metric.locator('dd')).toHaveText(count.toLocaleString('es-PE'));
    }

    const route = '**/operations-summary';
    await page.route(route, request => request.fulfill({ status: 503, body: '' }));
    await refresh.click();
    await expect(section.getByText('No se pudieron consultar las métricas operativas.', { exact: false })).toBeVisible();
    await expect(section.locator('dl')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Resumen de aprovisionamiento' }).getByText('Total de tareas')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Estado del servicio' }).getByText('Respuestas HTTP')).toBeVisible();
    await page.unroute(route);
    await refresh.click();
    await expect(section.getByText('Bases vinculadas', { exact: true })).toBeVisible();
    for (const width of [320, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
  } finally {
    await browser.close();
  }
});

test('shows bounded runtime health only to an authenticated operator', { timeout: 45_000 }, async () => {
  const fixture = disposableFixture();
  const certificates = process.env.NEXA_CONSOLE_TEST_CERT_DIR;
  assert.ok(fixture && certificates, 'Supply a disposable fixture and operator certificates.');
  const path = '/api/v1/internal/console/runtime-health';
  assert.equal((await fetch(fixture.origin + path)).status, 403);
  const browser = await chromium.launch();
  try {
    const page = await operatorPage(browser, certificates, 'requester');
    const section = page.getByRole('region', { name: 'Estado del servicio' });
    await expect(section.getByText('API', { exact: true })).toBeVisible();
    await expect(section.getByText('Disponible', { exact: true })).toHaveCount(2);
    await expect(section.getByText('Respuestas HTTP')).toBeVisible();
    const response = await page.evaluate(async healthPath => {
      const get = await fetch(healthPath, { headers: { 'X-Nexa-Console': '1' } });
      return { status: get.status, cacheControl: get.headers.get('cache-control'), data: await get.json() };
    }, path);
    assert.equal(response.status, 200);
    assert.match(response.cacheControl, /no-store/);
    assert.deepEqual(Object.keys(response.data).sort(), ['api', 'database', 'observedAt', 'traffic']);
    assert.deepEqual(Object.keys(response.data.traffic).sort(), ['responses', 'serverErrors']);

    await page.route('**/runtime-health', route => route.fulfill({ status: 503, body: '' }));
    await page.getByRole('button', { name: 'Actualizar' }).click();
    await expect(section.getByText('No se pudo consultar el estado.', { exact: false })).toBeVisible();
    await expect(section.getByText('Disponible', { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('ID de empresa')).toBeVisible();
    await page.unroute('**/runtime-health');
    await page.getByRole('button', { name: 'Actualizar' }).click();
    await expect(section.getByText('Disponible', { exact: true })).toHaveCount(2);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally {
    await browser.close();
  }
});

test('opens and resolves a technical incident from two certified operator sessions', { timeout: 45_000 }, async () => {
  const fixture = disposableFixture();
  const certificates = process.env.NEXA_CONSOLE_TEST_CERT_DIR;
  assert.ok(fixture && certificates, 'Supply a disposable fixture and operator certificates.');
  assert.equal((await fetch(fixture.origin + '/api/v1' + incidents)).status, 403);
  const browser = await chromium.launch();
  try {
    const opener = await operatorPage(browser, certificates, 'requester');
    const incidentCount = (page, label) => page.getByRole('region', { name: 'Operación global' })
      .locator('dl > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd');
    const open = Number(await incidentCount(opener, 'Abiertas ahora').innerText());
    assert.ok(Number.isSafeInteger(open) && open >= 0);
    const section = opener.getByRole('region', { name: 'Incidencias del servicio' });
    await section.getByLabel('Componente afectado').selectOption('API');
    const created = await perform(opener, incidents, section.getByRole('button', { name: 'Abrir incidencia' }));
    assert.equal(created.state, 'OPEN');
    await expect(section.getByText('Incidencia abierta.')).toBeVisible();
    await expect(incidentCount(opener, 'Abiertas ahora')).toHaveText(String(open + 1));

    const resolver = await operatorPage(browser, certificates, 'approver');
    await resolver.setViewportSize({ width: 390, height: 844 });
    const resolverSection = resolver.getByRole('region', { name: 'Incidencias del servicio' });
    const incidentCard = resolverSection.getByRole('article').filter({
      has: resolver.getByText(created.id, { exact: true }),
    });
    await incidentCard.getByRole('button', { name: 'Marcar como resuelta' }).click();
    await incidentCard.getByRole('button', { name: 'Cancelar' }).click();
    await expect(incidentCard.getByText('Abierta', { exact: true })).toBeVisible();
    await incidentCard.getByRole('button', { name: 'Marcar como resuelta' }).click();
    const closed = await perform(resolver, incidents + '/' + created.id + '/resolution',
      incidentCard.getByRole('button', { name: 'Confirmar resolución' }));
    assert.equal(closed.state, 'RESOLVED');
    assert.notEqual(closed.resolvedByOperatorId, closed.openedByOperatorId);
    await expect(resolverSection.getByText('Incidencia resuelta.')).toBeVisible();
    await expect(incidentCount(resolver, 'Abiertas ahora')).toHaveText(String(open));
    await expect(incidentCard.getByText('Resuelta', { exact: true })).toBeVisible();
    assert.equal(await resolver.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally {
    await browser.close();
  }
});

test('a stalled support request requires an explicit refresh without resubmitting', { timeout: 30_000 }, async () => {
  const certificates = process.env.NEXA_CONSOLE_TEST_CERT_DIR;
  assert.ok(certificates, 'Supply the disposable operator certificates.');
  const browser = await chromium.launch();
  const release = Promise.withResolvers();
  try {
    const page = await operatorPage(browser, certificates, 'requester');
    const endpoint = '**/api/v1' + support;
    let submissions = 0;
    let refreshes = 0;
    const submitted = Promise.withResolvers();
    await page.route(endpoint, async route => {
      if (route.request().method() !== 'POST') {
        refreshes++;
        return route.continue();
      }
      submissions++;
      submitted.resolve();
      await release.promise;
      await route.abort().catch(() => {});
    });

    await page.getByLabel('ID de empresa').fill('10000000-0000-4000-8000-000000000001');
    await page.getByLabel('ID del espacio').fill('10000000-0000-4000-8000-000000000002');
    await page.getByLabel('ID del pedido').fill('10000000-0000-4000-8000-000000000003');
    const submit = page.getByRole('button', { name: 'Solicitar acceso' });
    const refresh = page.getByRole('button', { name: 'Actualizar' });
    await submit.click();
    await submitted.promise;
    await expect(refresh).toBeDisabled();
    await expect(page.getByRole('alert')).toContainText(
      'No se pudo confirmar la operación. Actualiza la lista antes de volver a intentarlo.',
      { timeout: 12_000 },
    );
    await expect(refresh).toBeEnabled();
    await expect(submit).toHaveCount(0);
    assert.equal(submissions, 1);
    assert.equal(refreshes, 0);

    await refresh.click();
    await expect(submit).toBeVisible();
    assert.equal(refreshes, 1);
    assert.equal(submissions, 1);
  } finally {
    release.resolve();
    await browser.close();
  }
});

test('Company Owner revocation withdraws a displayed order from a named operator', { timeout: 90000 }, async () => {
  const fixture = disposableFixture();
  const certificates = process.env.NEXA_CONSOLE_TEST_CERT_DIR;
  assert.ok(fixture?.dispatch && certificates, 'Supply a local dispatch fixture and its operator certificates.');
  const { credentials } = fixture;
  const browser = await chromium.launch();
  try {
    const headers = { 'X-Nexa-Client': 'NATIVE', 'X-Nexa-Surface': 'PLATFORM', 'Content-Type': 'application/json' };
    const base = fixture.origin + '/api/v1';
    const login = await fetch(base + '/authentication/sign-in', {
      method: 'POST', headers, redirect: 'error',
      body: JSON.stringify({
        workspaceSlug: credentials.NEXA_DEV_WORKSPACE_SLUG, surface: 'PLATFORM',
        identifier: credentials.NEXA_DEV_LOGISTICS_EMAIL, password: credentials.NEXA_DEV_LOGISTICS_PASSWORD,
      }),
    });
    assert.equal(login.status, 200);
    const { accessToken } = await login.json();
    const readOptions = { headers: { ...headers, Authorization: 'Bearer ' + accessToken }, redirect: 'error' };
    const [context, fulfillment] = await Promise.all([
      fetch(base + '/session', readOptions),
      fetch(base + '/fulfillments/' + fixture.dispatch.fulfillmentId, readOptions),
    ]);
    assert.equal(context.status, 200);
    const session = await context.json();
    assert.equal(fulfillment.status, 200);
    const { salesOrderId } = await fulfillment.json();
    assert.ok(salesOrderId);

    const requester = await operatorPage(browser, certificates, 'requester');
    const reviewer = await operatorPage(browser, certificates, 'approver');
    await requester.getByLabel('ID de empresa').fill(session.tenant.tenantId);
    await requester.getByLabel('ID del espacio').fill(session.workspace.workspaceId);
    await requester.getByLabel('ID del pedido').fill(salesOrderId);
    const grant = await perform(requester, support, requester.getByRole('button', { name: 'Solicitar acceso' }));
    assert.equal(grant.status, 'AWAITING_OWNER_CONSENT');
    const row = `article[data-request-id="${grant.id}"]`;

    const owner = await browser.newPage();
    await owner.goto(platformOrigin + '/sign-in');
    await signIn(owner, {
      workspace: credentials.NEXA_DEV_WORKSPACE_SLUG,
      identifier: credentials.NEXA_DEV_OWNER_EMAIL,
      password: credentials.NEXA_DEV_OWNER_PASSWORD,
    });
    await owner.waitForURL(url => url.pathname !== '/sign-in');
    await owner.goto(platformOrigin + '/organization/support-consents');
    const consent = '/tenant/support-consents/' + grant.id;
    const [consented] = await Promise.all([
      apiResponse(owner, consent, 'POST'),
      owner.locator(row).getByRole('button', { name: 'Consent to this exact scope' }).click(),
    ]);
    assert.equal(consented.status(), 200);
    await expect(owner.locator(row).getByRole('heading')).toHaveText('AWAITING INDEPENDENT APPROVAL');

    await reviewer.getByRole('button', { name: 'Actualizar' }).click();
    const approval = await perform(reviewer, support + '/' + grant.id + '/approval',
      reviewer.locator(row).getByRole('button', { name: 'Aprobar lectura' }));
    assert.equal(approval.status, 'APPROVED');
    assert.ok(approval.approvedByOperatorId);
    assert.notEqual(approval.approvedByOperatorId, approval.requestedByOperatorId);

    await requester.getByRole('button', { name: 'Actualizar' }).click();
    const readPath = support + '/' + grant.id + '/sales-order';
    const order = await perform(requester, readPath, requester.locator(row).getByRole('button', { name: 'Consultar pedido' }), 'GET');
    assert.deepEqual(Object.keys(order).sort(), ['currency', 'status', 'total', 'version']);
    const displayed = requester.locator(row).getByRole('status');
    await expect(displayed).toContainText('Versión ' + order.version);

    await owner.bringToFront();
    const [revocation] = await Promise.all([
      apiResponse(owner, consent + '/revocation', 'POST'),
      owner.locator(row).getByRole('button', { name: 'Revoke immediately' }).click(),
    ]);
    assert.equal(revocation.status(), 200);
    await expect(owner.locator(row)).toHaveCount(0);
    await requester.bringToFront();
    await expect(requester.locator(row)).toContainText('Revocado', { timeout: 15000 });
    await expect(displayed).toHaveCount(0);
    const revokedStatus = await requester.evaluate(async ({ support, id }) => {
      const response = await fetch('/api/v1' + support, { headers: { 'X-Nexa-Console': '1' } });
      return (await response.json()).find(request => request.id === id)?.status;
    }, { support, id: grant.id });
    assert.equal(revokedStatus, 'REVOKED');
    const status = await requester.evaluate(async path => {
      const response = await fetch('/api/v1' + path, { headers: { 'X-Nexa-Console': '1' } });
      return response.status;
    }, readPath);
    assert.equal(status, 403);
  } finally {
    await browser.close();
  }
});
