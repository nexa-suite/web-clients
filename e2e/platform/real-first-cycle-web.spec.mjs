import { expect, test } from '@playwright/test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { disposableFixture } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse, fillBuyerSignIn, signIn } from '../../tooling/playwright/disposable-session.mjs';
import {
  getPlatformAccountCredentials,
  getPlatformWorkspaceSlug,
  getPortalBuyerCredentials,
  platformAccountDefinitions,
} from '../../tooling/playwright/local-environment.mjs';

const portalOrigin = process.env.NEXA_PORTAL_E2E_BASE_URL ?? 'http://localhost:4300';

test.afterEach(async ({ page }) => {
  for (const label of ['Password', 'Email', 'Work email or user ID', 'Workspace address', 'Workspace slug']) {
    const field = page.getByLabel(label);
    if (await field.count()) await field.fill('').catch(() => {});
  }
});

function jsonResponse(page, path, method = 'GET', expectedStatus = 200) {
  return apiResponse(page, path, method).then(async (response) => {
    expect(response.status()).toBe(expectedStatus);
    return response.json();
  });
}

function futureDeliveryDate(daysAhead = 14) {
  const date = new Date();
  date.setDate(date.getDate() + daysAhead);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

test('shares the sign-in limit across Platform and Buyer without retaining the password', async ({ browser }) => {
  const workspace = getPlatformWorkspaceSlug();
  const identifier = 'login-limit-' + randomUUID() + '@example.test';
  const password = 'invalid-disposable-password';
  const platform = await browser.newContext();
  const portal = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const operations = await platform.newPage();
    await operations.goto('http://localhost:4200/sign-in');
    const workspaceField = operations.getByLabel('Workspace slug');
    const identifierField = operations.getByLabel('Work email or user ID');
    const passwordField = operations.getByLabel('Password');
    await workspaceField.fill(workspace);
    await operations.getByTestId('workspace-preview-submit').getByRole('button').click();
    await identifierField.fill(identifier);
    for (let attempt = 0; attempt < 4; attempt++) {
      await passwordField.fill(password);
      const [response] = await Promise.all([
        apiResponse(operations, '/authentication/sign-in', 'POST'),
        operations.getByTestId('sign-in-submit').getByRole('button').click(),
      ]);
      expect(response.status()).toBe(401);
      await expect(passwordField).toHaveValue('');
    }
    await expect(operations.getByRole('alert')).toContainText('We could not verify your sign-in details.');
    await expect(identifierField).toHaveValue(identifier);
    await expect(workspaceField).toHaveValue(workspace);

    const buyer = await portal.newPage();
    await buyer.goto(portalOrigin + '/access');
    await fillBuyerSignIn(buyer, { workspace, identifier, password });
    const [limited] = await Promise.all([
      apiResponse(buyer, '/authentication/sign-in', 'POST'),
      buyer.getByRole('button', { name: 'Iniciar sesión', exact: true }).click(),
    ]);
    expect(limited.status()).toBe(429);
    await expect(buyer.getByRole('alert')).toContainText('Demasiados intentos de inicio de sesión.');
    await expect(buyer.getByLabel('Correo electrónico')).toHaveValue(identifier);
    await expect(buyer.getByLabel('Contraseña')).toHaveValue('');
    expect(await buyer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    await Promise.all([platform.close(), portal.close()]);
  }
});

function fixtureCommand(origin, path, { method = 'POST', surface = 'PLATFORM', token, headers, body }) {
  return fetch(origin + '/api/v1' + path, {
    method, redirect: 'error',
    headers: {
      'Content-Type': 'application/json', 'X-Nexa-Client': 'NATIVE', 'X-Nexa-Surface': surface,
      ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function fixtureSignIn(origin, workspaceSlug, credentials, surface = 'PLATFORM') {
  const response = await fixtureCommand(origin, '/authentication/sign-in', {
    surface, body: { workspaceSlug, surface, ...credentials },
  });
  expect(response.status).toBe(200);
  return (await response.json()).accessToken;
}

test('shows the exact Buyer Flutter conversation to its assigned Sales user', async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = disposableFixture();
  const fixturePath = process.env.NEXA_WEB_DISPOSABLE_FIXTURE;
  expect(fixturePath).toBeTruthy();
  const workspace = getPlatformWorkspaceSlug();
  const sales = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'salesRepresentative'));
  const buyer = getPortalBuyerCredentials();
  const marker = randomUUID();
  const mobileDir = fileURLToPath(new URL('../../../mobile-clients/', import.meta.url));
  await promisify(execFile)('python3', [
    'scripts/run-buyer-local-api-tests.py', '--disposable-fixture', fixturePath, '--chat',
  ], {
    cwd: mobileDir,
    env: { ...process.env, NEXA_DISPOSABLE_CHAT_MARKER: marker },
    timeout: 90_000,
  });

  const token = await fixtureSignIn(fixture.origin, workspace, buyer, 'PORTAL');
  let account;
  try {
    const response = await fixtureCommand(fixture.origin, '/client-accounts/me', {
      method: 'GET', surface: 'PORTAL', token,
    });
    expect(response.status).toBe(200);
    account = await response.json();
  } finally {
    await fixtureCommand(fixture.origin, '/authentication/sign-out', { surface: 'PORTAL', token });
  }

  await page.goto('/sign-in');
  await signIn(page, { workspace, ...sales });
  await page.waitForURL((url) => url.pathname !== '/sign-in');
  await page.goto(`/clients?clientId=${encodeURIComponent(account.id)}`);
  const conversation = page.getByRole('region', { name: 'Conversación con Buyer' });
  await expect(conversation.getByText(`Consulta Buyer Mobile de prueba ${marker}`, { exact: true })).toBeVisible();
  await expect(conversation.getByText(`Respuesta de Ventas de prueba ${marker}`, { exact: true })).toBeVisible();
});

test('edits real own profiles in Platform and Buyer Portal on a narrow screen', async ({ browser }) => {
  test.setTimeout(120_000);
  const workspace = getPlatformWorkspaceSlug();
  const owner = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'companyOwner'));
  const buyer = getPortalBuyerCredentials();
  const surfaces = [
    { url: 'http://localhost:4200/sign-in', credentials: owner, portal: false, name: 'Nexa Profile Owner' },
    { url: portalOrigin + '/catalog', credentials: buyer, portal: true, name: 'Nexa Profile Buyer' },
  ];
  for (const surface of surfaces) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const page = await context.newPage();
      await page.goto(surface.url);
      await signIn(page, { workspace, ...surface.credentials, portal: surface.portal });
      await page.getByRole('link', { name: 'My profile' }).click();
      await expect(page.getByRole('heading', { name: 'My profile' })).toBeVisible();
      const name = page.getByRole('textbox', { name: 'Display name' });
      await expect(name).not.toHaveValue('');
      const previous = await name.inputValue();
      expect(previous).not.toBe(surface.name);
      await expect(page.getByText(surface.credentials.identifier, { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const save = async (value) => {
        await name.fill(value);
        const [response] = await Promise.all([
          apiResponse(page, '/me/profile', 'PATCH'),
          page.getByRole('button', { name: 'Save changes' }).click(),
        ]);
        expect(response.status()).toBe(200);
        expect(response.request().headers()['if-match']).toMatch(/^"\d+"$/);
        await expect(page.getByRole('heading', { name: value })).toBeVisible();
        await expect(page.getByRole('status').filter({ hasText: 'Your profile was updated.' })).toBeVisible();
      };
      await save(surface.name);
      await page.reload();
      await expect(name).toHaveValue(surface.name);
      await save(previous);
    } finally {
      await context.close();
    }
  }
});

test('saves regional settings for the selected tenant and leaves the other tenant intact', async ({ browser }) => {
  test.setTimeout(120_000);
  const fixture = disposableFixture();
  const owner = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'companyOwner'));
  const contexts = await Promise.all([390, 1440].map(width => browser.newContext({ viewport: { width, height: 900 } })));
  try {
    const [pageA, pageB] = await Promise.all(contexts.map(context => context.newPage()));
    const secondary = fixture?.secondaryWorkspaceSlug;
    expect(secondary).toBeTruthy();
    const openRegional = async (page, workspace) => {
      await page.goto('/sign-in');
      await signIn(page, { workspace, ...owner });
      await expect(page.getByRole('heading', { name: 'Active business context' })).toBeVisible();
      const [settings] = await Promise.all([
        jsonResponse(page, '/settings/regional'),
        page.goto('/organization/regional'),
      ]);
      await expect(page.getByRole('heading', { name: 'Configuración regional' })).toBeVisible();
      await expect(page.getByLabel('Zona horaria')).toHaveValue(settings.timezone);
      return settings;
    };
    const beforeA = await openRegional(pageA, getPlatformWorkspaceSlug());
    const beforeB = await openRegional(pageB, secondary);
    const save = async (timezone, version) => {
      await pageA.getByLabel('Zona horaria').fill(timezone);
      const [response] = await Promise.all([
        apiResponse(pageA, '/settings/regional', 'PATCH'),
        pageA.getByRole('button', { name: 'Guardar cambios' }).click(),
      ]);
      expect(response.status()).toBe(200);
      expect(response.request().headers()['if-match']).toBe(`"${version}"`);
      const saved = await response.json();
      expect(saved).toMatchObject({ timezone, currency: beforeA.currency });
      await expect(pageA.getByRole('status').filter({ hasText: 'Configuración regional guardada.' })).toBeVisible();
      return saved;
    };
    const zone = beforeA.timezone === 'America/Lima' ? 'America/Bogota' : 'America/Lima';
    const changedA = await save(zone, beforeA.version);
    try {
      const reload = async (page, expected) => {
        const [response] = await Promise.all([apiResponse(page, '/settings/regional'), page.reload()]);
        expect(response.status()).toBe(200);
        expect(response.headers()['etag']).toBe(`"${expected.version}"`);
        await expect(page.getByLabel('Zona horaria')).toHaveValue(expected.timezone);
      };
      await Promise.all([reload(pageB, beforeB), reload(pageA, changedA)]);
      await expect(pageA.getByLabel('Zona horaria')).toHaveValue(zone);
      expect(await pageA.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally {
      await save(beforeA.timezone, changedA.version);
    }
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});

test('keeps technical administration separate and updates the BOM portfolio after an owner assignment', async ({ browser }) => {
  test.setTimeout(120_000);
  const workspace = getPlatformWorkspaceSlug();
  const { clientAccountId, salesMembershipId, origin } = disposableFixture();
  expect(clientAccountId && salesMembershipId).toBeTruthy();
  const account = key => getPlatformAccountCredentials(platformAccountDefinitions.find(definition => definition.key === key));
  const contexts = await Promise.all([1440, 390, 390].map(width => browser.newContext({ viewport: { width, height: 900 } })));
  try {
    const [owner, admin, bom] = await Promise.all(contexts.map(context => context.newPage()));
    await Promise.all([[owner, 'companyOwner'], [admin, 'tenantAdministrator'], [bom, 'businessOperationsManager']]
      .map(async ([page, key]) => {
        const credentials = account(key);
        expect(credentials, `Disposable identity required for ${key}`).toBeTruthy();
        await page.goto('/sign-in');
        await signIn(page, { workspace, ...credentials });
      }));

    await admin.goto('/organization/setup');
    await expect(admin.getByRole('heading', { name: 'Prepara tu espacio' })).toBeVisible();
    for (const path of ['/organization/profile', '/organization/regional', '/organization/sales-team', '/catalog', '/clients', '/sales/orders', '/sales/purchase-requests']) {
      await admin.goto(path);
      await expect(admin).toHaveURL(/\/access-denied$/);
    }
    await bom.goto('/clients');
    await expect(bom.getByRole('heading', { name: 'Cartera del equipo' })).toBeVisible();
    await expect(bom.getByText('0 client accounts')).toBeVisible();
    await bom.goto('/sales/orders');
    await expect(bom.getByText('No orders match these filters.')).toBeVisible();
    await bom.goto('/sales/purchase-requests');
    await expect(bom.getByRole('heading', { name: 'No purchase requests yet' })).toBeVisible();

    await owner.goto(`/clients?clientId=${encodeURIComponent(clientAccountId)}`);
    const clientSeller = owner.getByRole('combobox', { name: 'Vendedor del cliente' });
    await expect(clientSeller.locator(`option[value="${salesMembershipId}"]`)).toBeAttached();
    if (await clientSeller.inputValue() !== salesMembershipId) {
      await clientSeller.selectOption(salesMembershipId);
      const [clientAssignment] = await Promise.all([
        apiResponse(owner, `/client-accounts/${clientAccountId}/sales-owner`, 'PUT'),
        owner.getByRole('button', { name: 'Guardar vendedor' }).click(),
      ]);
      expect(clientAssignment.status()).toBe(200);
      await expect(owner.getByText('Vendedor asignado al cliente.')).toBeVisible();
    }

    const salesToken = await fixtureSignIn(origin, workspace, account('salesRepresentative'));
    const orderResponse = await fixtureCommand(origin, '/direct-orders', {
      token: salesToken, headers: { 'Idempotency-Key': randomUUID() },
      body: {
        clientAccountId, priority: 'NORMAL', requestedDeliveryDate: futureDeliveryDate(),
        paymentOption: 'IMMEDIATE', deliveryProfileSnapshot: 'Disposable supervised order',
        lines: [{ catalogItemId: 'CAT-0002', quantity: 1, unit: 'UNIT' }],
      },
    });
    expect(orderResponse.status).toBe(201);
    const order = await orderResponse.json();
    expect(order.status).toBe('CONFIRMED');
    const cancelPath = '/sales-orders/' + order.id + '/cancellations';
    const bomToken = await fixtureSignIn(origin, workspace, account('businessOperationsManager'));
    const cancellation = (token, key = randomUUID()) => fixtureCommand(origin, cancelPath, {
      token, headers: { 'If-Match': orderResponse.headers.get('etag'), 'Idempotency-Key': key },
    });
    expect((await cancellation(salesToken)).status).toBe(403);
    expect((await cancellation(bomToken)).status).toBe(404);
    let cancellationKey;
    const buyerToken = await fixtureSignIn(origin, workspace, getPortalBuyerCredentials(), 'PORTAL');
    const draftResponse = await fixtureCommand(origin, '/purchase-requests', {
      surface: 'PORTAL', token: buyerToken,
      body: { requestedDeliveryDate: futureDeliveryDate(), lines: [{ catalogItemId: 'CAT-0002', quantity: 1, unit: 'UNIT' }] },
    });
    expect(draftResponse.status).toBe(201);
    const draft = await draftResponse.json();
    const requestPath = '/purchase-requests/' + draft.id;
    const submitted = await fixtureCommand(origin, requestPath + '/submissions', {
      surface: 'PORTAL', token: buyerToken,
      headers: { 'If-Match': draftResponse.headers.get('etag'), 'Idempotency-Key': randomUUID() },
    });
    expect(submitted.status).toBe(200);
    const purchaseRequest = await submitted.json();
    await bom.goto('/sales/orders/' + order.id);
    await expect(bom.getByRole('alert')).toHaveText('This order is unavailable in your current workspace.');
    await bom.goto('/sales' + requestPath);
    await expect(bom.getByText('This purchase request is unavailable in your current workspace.')).toBeVisible();

    await owner.goto('/organization/sales-team');
    await expect(owner.getByRole('heading', { name: 'Equipo comercial' })).toBeVisible();
    const seller = owner.locator('.seller-card').filter({ has: owner.locator('select option', { hasText: 'Responsable comercial' }) });
    await expect(seller).toHaveCount(1);
    const supervisor = seller.getByRole('combobox');
    await supervisor.selectOption({ label: 'Responsable comercial' });
    const [assigned] = await Promise.all([
      owner.waitForResponse(response => /\/workspace-sales-supervision\/[0-9a-f-]+$/u.test(new URL(response.url()).pathname)
        && response.request().method() === 'PUT'),
      seller.getByRole('button', { name: 'Guardar asignación' }).click(),
    ]);
    expect(assigned.status()).toBe(204);
    expect(new URL(assigned.url()).pathname.endsWith(`/${salesMembershipId}`)).toBe(true);
    try {
      await expect(owner.getByText('Asignación guardada.')).toBeVisible();
      await bom.goto('/clients');
      await expect(bom.getByRole('combobox', { name: 'Vendedor' }).locator('option')).toHaveCount(2);
      const filter = bom.getByRole('combobox', { name: 'Vendedor' });
      await filter.selectOption(salesMembershipId);
      const filtered = apiResponse(bom, '/client-accounts');
      await bom.getByRole('button', { name: 'Search', exact: true }).click();
      const response = await filtered;
      expect(response.status()).toBe(200);
      expect(new URL(response.url()).searchParams.get('salesOwnerMembershipId')).toBe(salesMembershipId);
      expect((await response.json()).items.map(client => client.id)).toContain(clientAccountId);

      await bom.goto('/sales/orders');
      await expect(bom.getByText('Orders for clients assigned to your Sales team.')).toBeVisible();
      const row = bom.getByRole('row').filter({ hasText: order.number });
      const [events] = await Promise.all([
        apiResponse(bom, '/sales-orders/' + order.id + '/events'),
        row.getByRole('link', { name: 'Details' }).click(),
      ]);
      expect(events.status()).toBe(200);
      expect((await events.json()).length).toBeGreaterThan(0);
      await expect(bom.getByRole('heading', { name: 'Order history' })).toBeVisible();
      expect(await bom.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      await bom.goto('/sales/purchase-requests');
      await expect(bom.getByText('Requests from clients assigned to your Sales team.')).toBeVisible();
      const requestRow = bom.getByRole('row').filter({ hasText: purchaseRequest.code });
      await requestRow.getByRole('link', { name: 'View request' }).click();
      await expect(bom.getByRole('heading', { name: purchaseRequest.code, exact: true })).toBeVisible();
      await expect(bom.getByRole('button', { name: 'Convert to order' })).toHaveCount(0);
      await expect(bom.getByRole('button', { name: 'Reject request' })).toHaveCount(0);
      await bom.getByRole('link', { name: 'View proposal history' }).click();
      await expect(bom.getByRole('heading', { name: 'Material-change history' })).toBeVisible();
      await expect(bom.getByRole('button', { name: 'Propose material changes' })).toHaveCount(0);
      expect(await bom.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await bom.goto('/sales/orders/' + order.id);
      await expect(bom.getByRole('heading', { name: 'Order history' })).toBeVisible();
      const cancel = bom.getByRole('button', { name: 'Cancel order', exact: true });
      await cancel.click();
      const [request] = await Promise.all([
        bom.waitForRequest(req => req.method() === 'POST' && new URL(req.url()).pathname.endsWith(cancelPath)),
        loseAcknowledgement(bom, cancelPath, bom.getByRole('button', { name: 'Confirm cancellation' }), 200),
      ]);
      cancellationKey = await request.headerValue('idempotency-key');
      await expect(bom.getByText('Order cancelled.', { exact: true })).toBeVisible();
      await expect(cancel).toHaveCount(0);
      const replay = await cancellation(bomToken, cancellationKey);
      expect(replay.status).toBe(200);
      expect((await replay.json()).status).toBe('CANCELLED');
    } finally {
      await supervisor.selectOption('');
      const [revoked] = await Promise.all([
        owner.waitForResponse(response => /\/workspace-sales-supervision\/[0-9a-f-]+$/u.test(new URL(response.url()).pathname)
          && response.request().method() === 'DELETE'),
        seller.getByRole('button', { name: 'Retirar asignación' }).click(),
      ]);
      expect(revoked.status()).toBe(204);
    }
    // Revocation must also deny replays of an already committed command.
    expect((await cancellation(bomToken, cancellationKey)).status).toBe(404);
    await bom.getByRole('button', { name: 'Refresh' }).click();
    await expect(bom.getByRole('alert')).toHaveText('This order is unavailable in your current workspace.');
    await expect(bom.getByRole('heading', { name: 'Order history' })).toHaveCount(0);
    await bom.goto('/sales' + requestPath);
    await expect(bom.getByText('This purchase request is unavailable in your current workspace.')).toBeVisible();
    await bom.goto('/sales/orders');
    await expect(bom.getByText('No orders match these filters.')).toBeVisible();
    await bom.goto('/clients');
    await expect(bom.getByText('0 client accounts')).toBeVisible();
  } finally {
    await Promise.all(contexts.map(context => context.close()));
  }
});

test('applies technical invitation settings to new invitations', async ({ browser }) => {
  const { origin } = disposableFixture();
  const workspace = getPlatformWorkspaceSlug();
  const account = key => getPlatformAccountCredentials(platformAccountDefinitions.find(definition => definition.key === key));
  const adminCredentials = account('tenantAdministrator');
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const securityPath = '/settings/security';
  try {
    const page = await context.newPage();
    await page.goto('/sign-in');
    await signIn(page, { workspace, ...adminCredentials });
    await page.goto('/organization/setup');
    const [loaded] = await Promise.all([
      apiResponse(page, securityPath),
      page.getByRole('link', { name: 'Abrir Seguridad de acceso' }).click(),
    ]);
    expect(loaded.status()).toBe(200);
    const before = await loaded.json();
    await expect(page.getByRole('heading', { name: 'Seguridad de acceso' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const { version: previousVersion, ...originalSettings } = before;
    const domain = page.getByLabel('Dominio de correo (opcional)');
    const expiry = page.getByLabel('Vigencia de la invitación en horas');
    const minimum = page.getByLabel('Longitud mínima de contraseña');
    const save = page.getByRole('button', { name: 'Guardar cambios' });
    const adminToken = await fixtureSignIn(origin, workspace, adminCredentials);
    const duration = before.invitationExpirationHours === 24 ? 48 : 24;
    await domain.fill('workspace.example.test');
    await expiry.fill(String(duration));
    await minimum.fill('73');
    await expect(save).toBeDisabled();
    await minimum.fill(String(before.passwordMinLength));
    const [{ saved, after }] = await Promise.all([
      apiResponse(page, securityPath, 'PATCH').then(async saved => {
        expect(saved.status()).toBe(200);
        return { saved, after: await saved.json() };
      }),
      save.click(),
    ]);
    try {
      expect(saved.request().headers()['if-match']).toBe('"' + previousVersion + '"');
      expect(after).toMatchObject({
        requiredEmailDomain: 'workspace.example.test', invitationExpirationHours: duration,
        sessionDurationMinutes: before.sessionDurationMinutes,
      });
      await expect(page.getByRole('status').filter({ hasText: 'Configuración de invitaciones guardada.' })).toBeVisible();
      const [persisted] = await Promise.all([jsonResponse(page, securityPath), page.reload()]);
      expect(persisted).toMatchObject(after);
      await expect(domain).toHaveValue('workspace.example.test');
      await expect(expiry).toHaveValue(String(duration));
      const invite = emailDomain => fixtureCommand(origin, '/organization-invitations', {
        token: adminToken, headers: { 'Idempotency-Key': randomUUID() },
        body: { email: randomUUID() + '@' + emailDomain, displayName: 'Disposable warehouse operator', roles: ['WAREHOUSE'] },
      });
      expect((await invite('other.example.test')).status).toBe(409);
      const created = await invite('workspace.example.test');
      expect(created.status).toBe(201);
      const invitation = await created.json();
      expect(Date.parse(invitation.expiresAt) - Date.parse(invitation.createdAt)).toBe(duration * 3_600_000);
      const salesToken = await fixtureSignIn(origin, workspace, account('salesRepresentative'));
      expect((await fixtureCommand(origin, securityPath, {
        method: 'PATCH', token: salesToken, headers: { 'If-Match': '"' + after.version + '"' }, body: originalSettings,
      })).status).toBe(403);
    } finally {
      const restored = await fixtureCommand(origin, securityPath, {
        method: 'PATCH', token: adminToken, headers: { 'If-Match': '"' + after.version + '"' }, body: originalSettings,
      });
      expect(restored.status).toBe(200);
    }
  } finally {
    await context.close();
  }
});

async function signOutPlatform(page) {
  const [response] = await Promise.all([
    apiResponse(page, '/authentication/sign-out', 'POST'),
    page.getByRole('button', { name: 'Sign out', exact: true }).click(),
  ]);
  expect(response.status()).toBe(204);
  await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
}

test('verifies Platform identity, multi-tenant context switch, role navigation, access-denied, keyboard, and narrow viewports', async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = disposableFixture();
  const workspace = getPlatformWorkspaceSlug();
  const owner = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'companyOwner'));
  const sales = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'salesRepresentative'));
  const warehouse = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'warehouseOperator'));
  expect(owner && sales && warehouse).toBeTruthy();

  await page.goto('/sign-in');
  const skipLink = page.getByRole('link', { name: 'Skip to main content' });
  await skipLink.focus();
  await expect(skipLink).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();

  await signIn(page, { workspace, ...owner });
  await expect(page.getByRole('heading', { name: 'Active business context' })).toBeVisible();
  await expect(page.getByTestId('platform-welcome-greeting')).toBeVisible();
  await expect(page.getByTestId('authorized-workspace-areas')).toBeVisible();
  await expect(page.getByTestId('platform-sidebar')).toBeVisible();

  // Verify responsive zero-overflow and mobile dialog drawer keyboard accessibility.
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole('heading', { name: 'Active business context' })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(overflow, `Horizontal overflow at ${width}px`).toBe(false);
  }
  await page.setViewportSize({ width: 390, height: 900 });
  const mobileTrigger = page.getByTestId('platform-mobile-nav-trigger');
  await expect(mobileTrigger).toBeVisible();
  await mobileTrigger.click();
  const mobileDialog = page.locator('#platform-mobile-nav-dialog');
  await expect(mobileDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(mobileDialog).toHaveCount(0);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  const zoomOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(zoomOverflow, 'Horizontal overflow at 200% text size').toBe(false);
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });

  // Switch from Tenant A to Generic empty Tenant B and verify zero cross-tenant data leakage.
  const contextSelect = page.getByTestId('eligible-context-select');
  await expect(contextSelect).toBeVisible();
  const options = await contextSelect.locator('option:not([disabled])').evaluateAll((nodes) =>
    nodes.map((node) => ({ value: node.value, label: node.textContent ?? '' })),
  );
  if (fixture?.secondaryWorkspaceSlug) {
    const secondary = options.find((opt) => opt.label.includes(fixture.secondaryWorkspaceSlug));
    expect(secondary, 'Owner should have access to the isolated secondary workspace').toBeTruthy();
    await contextSelect.selectOption(secondary.value);
    const [selectionRes, sessionRes] = await Promise.all([
      apiResponse(page, '/me/access-context-selections', 'POST'),
      apiResponse(page, '/session', 'GET'),
      page.getByRole('button', { name: 'Use this context' }).click(),
    ]);
    expect(selectionRes.status()).toBe(200);
    expect(sessionRes.status()).toBe(200);
    const updatedSession = await sessionRes.json();
    expect(updatedSession.workspace?.workspaceSlug).toBe(fixture.secondaryWorkspaceSlug);

    // Check empty client accounts state in the generic secondary tenant.
    const [clientsRes] = await Promise.all([
      apiResponse(page, '/client-accounts', 'GET'),
      page.goto('/clients'),
    ]);
    expect(clientsRes.status()).toBe(200);
    const clientsBody = await clientsRes.json();
    expect(clientsBody.total).toBe(0);
    await expect(page.getByText('0 client accounts')).toBeVisible();
  }

  await signOutPlatform(page);

  // Verify Sales role navigation & explicit /access-denied boundary on unauthorized routes.
  await signIn(page, { workspace, ...sales });
  await expect(page.getByRole('heading', { name: 'Active business context' })).toBeVisible();
  const salesNav = page.getByRole('navigation', { name: 'Platform navigation' });
  await expect(salesNav.getByRole('link', { name: 'Purchase requests' })).toBeVisible();
  await expect(salesNav.getByRole('link', { name: 'Client accounts' })).toBeVisible();
  await expect(salesNav.getByRole('link', { name: 'Inventory' })).toHaveCount(0);
  await expect(salesNav.getByRole('link', { name: 'Workforce access' })).toHaveCount(0);

  await page.goto('/inventory');
  await expect(page).toHaveURL(/\/access-denied$/);
  await expect(page.getByTestId('platform-access-denied')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Access unavailable for this context' })).toBeVisible();
  await page.getByRole('link', { name: 'Return to active context' }).click();
  await expect(page.getByRole('heading', { name: 'Active business context' })).toBeVisible();
  await signOutPlatform(page);

  // Verify Warehouse role navigation & explicit /access-denied boundary on Sales routes.
  await signIn(page, { workspace, ...warehouse });
  await expect(page.getByRole('heading', { name: 'Active business context' })).toBeVisible();
  const warehouseNav = page.getByRole('navigation', { name: 'Platform navigation' });
  await expect(warehouseNav.getByRole('link', { name: 'Inventory' })).toBeVisible();
  await expect(warehouseNav.getByRole('link', { name: 'Fulfillment' })).toBeVisible();
  await expect(warehouseNav.getByRole('link', { name: 'Purchase requests' })).toHaveCount(0);

  await page.goto('/sales/purchase-requests');
  await expect(page).toHaveURL(/\/access-denied$/);
  await expect(page.getByTestId('platform-access-denied')).toBeVisible();
  await signOutPlatform(page);
});

// Forward the real write, then drop only its acknowledgement at the browser boundary.
async function loseAcknowledgement(page, path, action, status) {
  let key;
  let committed;
  await page.route('**/api/v1' + path, async route => {
    key = await route.request().headerValue('idempotency-key');
    const response = await route.fetch({ maxRetries: 0 });
    try {
      if (response.status() === status) committed = await response.json();
    } finally {
      await response.dispose();
      await route.abort('failed');
    }
  }, { times: 1 });
  await action.click();
  await expect.poll(() => Boolean(key && committed)).toBe(true);
  return async replay => {
    expect(await replay.request().headerValue('idempotency-key') === key).toBe(true);
    expect((await replay.json()).id === committed.id).toBe(true);
  };
}

test('closes Buyer Portal -> Platform Sales -> Buyer Portal purchase request & conversion flow on the disposable API', async ({ browser }) => {
  await purchaseCycle(browser, false);
});

test('recovers purchase request & conversion after both acknowledgements are lost', async ({ browser }) => {
  await purchaseCycle(browser, true);
});

async function purchaseCycle(browser, loseResponses) {
  test.setTimeout(120_000);
  const workspace = getPlatformWorkspaceSlug();
  const buyerCredentials = getPortalBuyerCredentials();
  const salesCredentials = getPlatformAccountCredentials(
    platformAccountDefinitions.find(({ key }) => key === 'salesRepresentative'),
  );
  expect(salesCredentials).toBeTruthy();

  const buyerContext = await browser.newContext();
  const salesContext = await browser.newContext();
  const buyerPage = await buyerContext.newPage();
  const salesPage = await salesContext.newPage();

  try {
    // 1. Buyer signs in on Portal and submits a Purchase Request from the live catalog.
    await buyerPage.goto(`${portalOrigin}/home`);
    const [buyerSessionRes, account, catalog] = await Promise.all([
      apiResponse(buyerPage, '/session'),
      jsonResponse(buyerPage, '/client-accounts/me'),
      jsonResponse(buyerPage, '/catalog-items'),
      signIn(buyerPage, { workspace, ...buyerCredentials, portal: true }),
    ]);
    expect(buyerSessionRes.status()).toBe(200);
    const candidateIndex = catalog.items.findIndex(
      (item) =>
        typeof item.sellableSkuId === 'string' &&
        item.sellableSkuId.length > 0 &&
        Number(item.sellableAvailability) >= 1 &&
        item.availabilityStatus !== 'OUT_OF_STOCK',
    );
    expect(candidateIndex, 'Disposable catalog needs an active sellable SKU').toBeGreaterThanOrEqual(0);
    const catalogItem = catalog.items[candidateIndex];

    const home = buyerPage.locator('portal-buyer-home');
    await expect(home.getByRole('heading', { name: 'Purchasing workspace' })).toBeVisible();
    for (const width of [1440, 768, 390, 320]) {
      await buyerPage.setViewportSize({ width, height: 900 });
      expect(await buyerPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await buyerPage.setViewportSize({ width: 1440, height: 900 });
    const category = home.locator('.category').first();
    const categoryName = (await category.locator('strong').innerText()).trim();
    const [filtered] = await Promise.all([jsonResponse(buyerPage, '/catalog-items'), category.click()]);
    await expect(buyerPage.getByRole('combobox', { name: 'Category', exact: true })).toHaveValue(categoryName);
    expect(filtered.items.every(item => item.categoryName === categoryName)).toBe(true);
    await buyerPage.getByRole('link', { name: 'Buyer home' }).click();
    const product = home.locator('article.product').filter({
      has: buyerPage.locator(`a[href="/catalog/${catalogItem.catalogItemId}"]`),
    });
    await product.getByRole('button', { name: 'Add ' + catalogItem.itemName, exact: true }).click();
    await expect(home.getByRole('status').filter({ hasText: catalogItem.itemName + ' added to your request.' })).toBeVisible();
    await product.getByRole('link').click();
    await expect(buyerPage.getByRole('heading', { name: catalogItem.itemName })).toBeVisible();
    const reviewLink = buyerPage.getByRole('link', { name: 'Review selection, 1 product', exact: true });
    await expect(reviewLink).toBeVisible();
    const [addressesRes] = await Promise.all([
      apiResponse(buyerPage, `/client-accounts/${account.id}/addresses`),
      reviewLink.click(),
    ]);
    expect(addressesRes.status()).toBe(200);
    const addresses = (await addressesRes.json()).filter((a) => a.active);
    const address = addresses.find(
      (a) => typeof a.latitude === 'number' && Number.isFinite(a.latitude) && typeof a.longitude === 'number' && Number.isFinite(a.longitude),
    );
    expect(address, 'Buyer account needs an active address with coordinates').toBeTruthy();

    await buyerPage.getByLabel('Quantity', { exact: true }).first().fill('1');
    await buyerPage.getByLabel('Requested delivery date').first().fill(futureDeliveryDate(14));
    const draftLinesWait = buyerPage.waitForResponse((response) =>
      /^\/api\/v1\/buyer\/purchase-request-drafts\/[^/]+\/lines$/.test(new URL(response.url()).pathname)
      && response.request().method() === 'PUT');
    const [draftRes, linesRes] = await Promise.all([
      apiResponse(buyerPage, '/buyer/purchase-request-drafts', 'POST'),
      draftLinesWait,
      buyerPage.waitForURL(url => url.searchParams.has('draftId')),
      buyerPage.getByRole('button', { name: 'Start draft' }).click(),
    ]);
    expect(draftRes.status()).toBe(201);
    expect(linesRes.status()).toBe(200);
    const draft = { id: new URL(buyerPage.url()).searchParams.get('draftId') };
    expect(draft.id).toBeTruthy();
    const draftPath = `/api/v1/buyer/purchase-request-drafts/${draft.id}`;
    expect(draftRes.headers().location).toBe(draftPath);
    expect(new URL(linesRes.url()).pathname).toBe(draftPath + '/lines');
    await expect(buyerPage.getByText('Items complete', { exact: true }))
      .toHaveClass(/request-builder__check--complete/);

    const destinationSelect = buyerPage.getByLabel('Delivery destination');
    await expect(destinationSelect).toBeVisible();
    const [destRes] = await Promise.all([
      apiResponse(buyerPage, `/buyer/purchase-request-drafts/${draft.id}/destination`, 'PUT'),
      destinationSelect.selectOption(address.id),
    ]);
    expect(destRes.status()).toBe(200);
    await expect(buyerPage.getByText('Destination selected', { exact: true }))
      .toHaveClass(/request-builder__check--complete/);

    await buyerPage.getByRole('combobox', { name: 'Payment preference', exact: true }).selectOption('BANK_TRANSFER');
    const [prefRes] = await Promise.all([
      apiResponse(buyerPage, `/buyer/purchase-request-drafts/${draft.id}/preferences`, 'PUT'),
      buyerPage.getByRole('button', { name: 'Save details' }).click(),
    ]);
    expect(prefRes.status()).toBe(200);

    const [routeRes] = await Promise.all([
      apiResponse(buyerPage, `/buyer/purchase-request-drafts/${draft.id}/route-previews`, 'POST'),
      buyerPage.getByRole('button', { name: 'Preview route' }).click(),
    ]);
    expect(routeRes.status()).toBe(200);
    // Let the automatic review finish before requesting a second review on the same URL.
    const submit = buyerPage.getByRole('button', { name: 'Submit purchase request' });
    await expect(submit).toBeEnabled();

    const [reviewRes] = await Promise.all([
      apiResponse(buyerPage, `/buyer/purchase-request-drafts/${draft.id}/review`, 'GET'),
      buyerPage.getByRole('button', { name: 'Refresh checks' }).click(),
    ]);
    expect(reviewRes.status()).toBe(200);
    const reviewBody = await reviewRes.json();
    expect(reviewBody.readyToSubmit, `Draft not ready: ${(reviewBody.missing ?? []).join(', ')}`).toBe(true);

    const quantity = buyerPage.getByLabel('Quantity', { exact: true }).first();
    await expect(submit).toBeEnabled();
    await expect(quantity).toHaveValue('1');
    await quantity.fill('2');
    await expect(quantity).toHaveValue('2');
    await expect(submit).toBeDisabled();
    await quantity.fill('1');
    await expect(submit).toBeEnabled();

    const checkSubmission = loseResponses
      ? await loseAcknowledgement(buyerPage, `/buyer/purchase-request-drafts/${draft.id}/submissions`, submit, 200)
      : null;
    const [submitRes, submittedDetailRes] = await Promise.all([
      apiResponse(buyerPage, `/buyer/purchase-request-drafts/${draft.id}/submissions`, 'POST'),
      apiResponse(buyerPage, `/purchase-requests/${draft.id}`, 'GET'),
      (loseResponses ? buyerPage.getByRole('button', { name: 'Retry submission safely' }) : submit).click(),
    ]);
    expect(submitRes.status()).toBe(200);
    await checkSubmission?.(submitRes);
    expect(submittedDetailRes.status()).toBe(200);
    const submittedRequest = await submittedDetailRes.json();
    expect(submittedRequest).toMatchObject({ id: draft.id, status: 'SUBMITTED' });
    await expect(buyerPage.getByRole('heading', { name: submittedRequest.code, exact: true })).toBeVisible();

    // 2. Sales opens the exact submitted request in Platform, verifies server revision, and converts it to a Sales Order.
    await salesPage.goto('/sign-in');
    await signIn(salesPage, { workspace, ...salesCredentials });
    await expect(salesPage.getByRole('heading', { name: 'Active business context' })).toBeVisible();

    await salesPage.getByRole('navigation', { name: 'Platform navigation', exact: true }).getByRole('link', { name: 'Purchase requests' }).click();
    const inbox = salesPage.getByTestId('platform-purchase-request-inbox');
    const refreshBtn = inbox.getByRole('button', { name: 'Refresh', exact: true });
    await expect(refreshBtn).toBeEnabled();
    const [inboxRes] = await Promise.all([
      apiResponse(salesPage, '/purchase-requests', 'GET'),
      refreshBtn.click(),
    ]);
    expect(inboxRes.status()).toBe(200);

    const requestLink = inbox.locator(`a[href="/sales/purchase-requests/${submittedRequest.id}"]`);
    await expect(requestLink).toBeVisible();
    const [salesDetailRes] = await Promise.all([
      apiResponse(salesPage, `/purchase-requests/${submittedRequest.id}`, 'GET'),
      requestLink.click(),
    ]);
    expect(salesDetailRes.status()).toBe(200);
    const salesDetail = await salesDetailRes.json();
    expect(salesDetail).toMatchObject({
      id: submittedRequest.id,
      code: submittedRequest.code,
      status: 'SUBMITTED',
      version: submittedRequest.version,
    });
    const reviewSection = salesPage.getByTestId('platform-purchase-request-review');
    await expect(reviewSection).toContainText('SUBMITTED');
    await expect(reviewSection).toContainText(String(salesDetail.version));

    // Verify narrow viewport reflow on Platform Sales review page.
    await salesPage.setViewportSize({ width: 390, height: 900 });
    const reviewOverflow = await salesPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(reviewOverflow, 'Horizontal overflow on Sales review page at 390px').toBe(false);
    await salesPage.setViewportSize({ width: 1440, height: 900 });

    const convert = salesPage.getByRole('button', { name: 'Convert to order' });
    const checkConversion = loseResponses
      ? await loseAcknowledgement(salesPage, `/purchase-requests/${submittedRequest.id}/order-conversions`, convert, 201)
      : null;
    const retryConversion = salesPage.getByRole('button', { name: 'Retry conversion' });
    if (loseResponses) {
      await expect(retryConversion).toBeEnabled();
      await salesPage.reload();
      await expect(reviewSection).toContainText('CONVERTED');
      await expect(retryConversion).toBeEnabled();
    }
    const [conversionRes] = await Promise.all([
      apiResponse(salesPage, `/purchase-requests/${submittedRequest.id}/order-conversions`, 'POST'),
      (loseResponses ? retryConversion : convert).click(),
    ]);
    expect(conversionRes.status()).toBe(201);
    await checkConversion?.(conversionRes);
    const salesOrder = await conversionRes.json();
    expect(salesOrder.status).toBe('CONFIRMED');
    expect(salesOrder.sourcePurchaseRequestId).toBe(submittedRequest.id);
    await expect(salesPage.getByText('Sales order created')).toBeVisible();

    // 3. Buyer refreshes the same request in Portal and verifies CONVERTED state + CONFIRMED order in My orders.
    const [refreshedPortalReqRes] = await Promise.all([
      apiResponse(buyerPage, `/purchase-requests/${submittedRequest.id}`, 'GET'),
      buyerPage.getByRole('button', { name: 'Refresh', exact: true }).click(),
    ]);
    expect(refreshedPortalReqRes.status()).toBe(200);
    const refreshedPortalReq = await refreshedPortalReqRes.json();
    expect(refreshedPortalReq.status).toBe('CONVERTED');
    await expect(buyerPage.getByText('Current status: CONVERTED')).toBeVisible();

    const [ordersRes] = await Promise.all([
      apiResponse(buyerPage, '/sales-orders', 'GET'),
      buyerPage.getByRole('link', { name: 'View my orders' }).click(),
    ]);
    expect(ordersRes.status()).toBe(200);
    const ordersBody = await ordersRes.json();
    const linked = ordersBody.items.filter(order => order.sourcePurchaseRequestId === submittedRequest.id);
    expect(linked.length).toBe(1);
    expect(linked[0].id === salesOrder.id && linked[0].status === 'CONFIRMED').toBe(true);
    await expect(buyerPage.getByText(salesOrder.number)).toBeVisible();
    await buyerPage.locator(`a[href="/orders/${salesOrder.id}"]`).click();
    const original = buyerPage.getByRole('link', { name: 'View original request' });
    await expect(original).toHaveAttribute('href', '/requests/' + submittedRequest.id);
    await original.click();
    await expect(buyerPage.getByRole('heading', { name: submittedRequest.code, exact: true })).toBeVisible();
    await buyerPage.getByRole('link', { name: 'Buyer home' }).click();
    const recent = buyerPage.locator('.recent-request').filter({ hasText: submittedRequest.code });
    await expect(recent).toContainText('CONVERTED');

  } finally {
    await buyerContext.close();
    await salesContext.close();
  }
}
