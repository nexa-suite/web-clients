import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { disposableFixture } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse, signIn } from '../../tooling/playwright/disposable-session.mjs';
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

async function jsonFromAction(page, path, action, method = 'GET', expectedStatus = 200) {
  const matches = (url) => url.pathname === `/api/v1${path}`;
  let capture;
  let reject;
  const observed = new Promise((resolve, onError) => {
    capture = resolve;
    reject = onError;
  });
  const handler = async (route) => {
    if (route.request().method() !== method) return route.fallback();
    try {
      const response = await route.fetch();
      await route.fulfill({ response });
      expect(response.status(), `${method} ${path}`).toBe(expectedStatus);
      capture(await response.json());
    } catch (error) {
      reject(error);
    }
  };
  await page.route(matches, handler);
  const deadline = setTimeout(() => reject(new Error(`No matching response for ${method} ${path}`)), 15_000);
  try {
    const [data] = await Promise.all([observed, action()]);
    return data;
  } finally {
    clearTimeout(deadline);
    await page.unroute(matches, handler);
  }
}

function futureDeliveryDate(daysAhead = 14) {
  const date = new Date();
  date.setDate(date.getDate() + daysAhead);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function futureLocalDateTime(daysAhead, hour) {
  const date = new Date();
  date.setDate(date.getDate() + daysAhead);
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}T${String(hour).padStart(2, '0')}:00`;
}

async function apiToken(origin, workspaceSlug, identifier, password, surface = 'PLATFORM') {
  const response = await fetch(`${origin}/api/v1/authentication/sign-in`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Nexa-Client': 'NATIVE',
      'X-Nexa-Surface': surface,
    },
    body: JSON.stringify({ workspaceSlug, identifier, password, surface }),
  });
  expect(response.status, `Sign-in failed for ${identifier} (${surface})`).toBe(200);
  const payload = await response.json();
  return payload.accessToken;
}

function javaNameUuidFromBytes(input) {
  const bytes = createHash('md5').update(input, 'utf8').digest();
  bytes[6] = (bytes[6] & 0x0f) | 0x30;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function ensureWarehouseGrantsForOperators(fixture, workspace, owner, operatorIdentifiers) {
  const token = await apiToken(fixture.origin, workspace, owner.identifier, owner.password, 'PLATFORM');
  const ownerHeaders = {
    Authorization: `Bearer ${token}`,
    'X-Nexa-Client': 'NATIVE',
    'X-Nexa-Surface': 'PLATFORM',
  };

  const sessionRes = await fetch(`${fixture.origin}/api/v1/session`, { headers: ownerHeaders });
  expect(sessionRes.status).toBe(200);
  const session = await sessionRes.json();
  const tenantId = session.tenant?.tenantId;
  expect(tenantId, 'Authenticated owner session must include tenantId').toBeTruthy();

  // Matches DisposableHttpTenantFixtureIT.prepareDispatchedDelivery():
  // LocalIdentityIds.forWarehouse(tenantId, "ICISA-COLD-01")
  const coldWarehouseId = javaNameUuidFromBytes(`warehouse:${tenantId.trim().toLowerCase()}:icisa-cold-01`);

  const membersRes = await fetch(`${fixture.origin}/api/v1/workspace-memberships`, { headers: ownerHeaders });
  expect(membersRes.status).toBe(200);
  const membersBody = await membersRes.json();
  const memberships = Array.isArray(membersBody) ? membersBody : membersBody.items ?? [];

  for (const identifier of operatorIdentifiers) {
    const member = memberships.find((m) => m.email === identifier);
    const membershipId = member?.id ?? member?.membershipId;
    expect(membershipId, `Expected workspace membership for ${identifier}`).toBeTruthy();
    const existingGrantsRes = await fetch(`${fixture.origin}/api/v1/warehouses/${coldWarehouseId}/access-grants`, {
      headers: ownerHeaders,
    });
    expect(existingGrantsRes.status).toBe(200);
    const existingGrants = await existingGrantsRes.json();
    const alreadyActive = (Array.isArray(existingGrants) ? existingGrants : []).some(
      (g) => g.membershipId === membershipId && g.status === 'ACTIVE',
    );
    if (alreadyActive) continue;
    const grantRes = await fetch(`${fixture.origin}/api/v1/warehouses/${coldWarehouseId}/access-grants`, {
      method: 'POST',
      headers: {
        ...ownerHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ membershipId }),
    });
    expect([200, 201, 409]).toContain(grantRes.status);
  }
  return token;
}

async function signOutPlatform(page) {
  const [response] = await Promise.all([
    apiResponse(page, '/authentication/sign-out', 'POST'),
    page.getByRole('button', { name: 'Sign out', exact: true }).click(),
  ]);
  expect(response.status()).toBe(204);
  await expect(page.getByRole('heading', { name: 'Sign in to your workspace' })).toBeVisible();
}

function runFlutterDriverBuyerProbe({ fixturePath, deliveryId, mode, resultPath }) {
  const buyerMobileDir = resolve(process.cwd(), '../mobile-clients/apps/buyer-mobile');
  if (existsSync(resultPath)) rmSync(resultPath, { force: true });
  try {
    execFileSync(
      'flutter',
      ['test', '--no-pub', 'test/driver_buyer_disposable_probe_test.dart'],
      {
        cwd: buyerMobileDir,
        env: {
          ...process.env,
          NEXA_DRIVER_BUYER_FIXTURE: fixturePath,
          NEXA_TARGET_DELIVERY_ID: deliveryId,
          NEXA_PROBE_MODE: mode,
          NEXA_PROBE_RESULT_FILE: resultPath,
        },
        stdio: 'pipe',
        timeout: 120_000,
      },
    );
  } catch (error) {
    const stdout = error?.stdout ? String(error.stdout) : '';
    const stderr = error?.stderr ? String(error.stderr) : '';
    throw new Error(
      `Flutter Driver-Buyer probe (${mode}) failed for delivery ${deliveryId}.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
    );
  }
  const summary = JSON.parse(readFileSync(resultPath, 'utf8'));
  rmSync(resultPath, { force: true });
  return summary;
}

async function apiJson(origin, path, {
  method = 'GET', token, surface = 'PLATFORM', etag, ifNoneMatch, idempotencyKey, body, expectedStatuses = [200],
}) {
  const headers = {
    Authorization: `Bearer ${token}`,
    'X-Nexa-Client': 'NATIVE',
    'X-Nexa-Surface': surface,
  };
  if (etag) headers['If-Match'] = etag;
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${origin}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!expectedStatuses.includes(res.status)) {
    const problem = await res.json().catch(() => null);
    const code = typeof problem?.code === 'string' && /^[A-Z0-9_]+$/.test(problem.code)
      ? ` (${problem.code})`
      : '';
    throw new Error(`${method} ${path} returned ${res.status}${code}; expected ${expectedStatuses.join(', ')}`);
  }
  return {
    status: res.status,
    etag: res.headers.get('etag'),
    body: await res.json(),
  };
}

async function ensureSalesAssignment({ fixture, ownerToken, salesToken, accountPath }) {
  const salesSession = await apiJson(fixture.origin, '/api/v1/session', { token: salesToken });
  const membershipId = salesSession.body.membership.membershipId;
  let account = await apiJson(fixture.origin, accountPath, { token: ownerToken });
  if (account.body.salesOwnerMembershipId !== membershipId) {
    account = await apiJson(fixture.origin, `${accountPath}/sales-owner`, {
      method: 'PUT', token: ownerToken, etag: account.etag, body: { membershipId },
    });
  }
  return account;
}

async function configureOrderCredit({ fixture, workspace, sales, ownerToken, accountId }) {
  const accountPath = `/api/v1/client-accounts/${accountId}`;
  const salesToken = await apiToken(fixture.origin, workspace, sales.identifier, sales.password);
  const account = await ensureSalesAssignment({ fixture, ownerToken, salesToken, accountPath });
  if (account.body.paymentCondition !== 'CREDIT_15') {
    await apiJson(fixture.origin, accountPath, {
      method: 'PATCH',
      token: ownerToken,
      etag: account.etag,
      body: { paymentCondition: 'CREDIT_15' },
    });
  }
  const creditPath = `${accountPath}/credit-account`;
  const credit = await apiJson(fixture.origin, `${creditPath}?currency=PEN`, { token: salesToken });
  await apiJson(fixture.origin, creditPath, {
    method: 'PUT',
    token: salesToken,
    etag: credit.etag,
    ifNoneMatch: credit.etag ? undefined : '*',
    idempotencyKey: `e2e-order-credit-${randomUUID()}`,
    body: {
      currency: 'PEN',
      creditLimit: Math.max(credit.body.used ?? 0, credit.body.creditLimit ?? 0, 50_000) + 5000,
      active: true,
    },
    expectedStatuses: [credit.etag ? 200 : 201],
  });
}

async function reconcileOrderTransfer({ browser, buyerPage, buyerToken, fixture, owner, workspace, receivable }) {
  const buyerScope = { token: buyerToken, surface: 'PORTAL' };
  const receivablePath = `/receivables/${receivable.id}`;
  const reference = `E2E-TRANSFER-${randomUUID()}`;

  await buyerPage.goto(`${portalOrigin}/wallet`);
  await buyerPage.getByRole('button', { name: `Report bank transfer for ${receivable.number}` }).click();
  await buyerPage.getByLabel('Transfer reference').fill(reference);
  const payment = await jsonFromAction(
    buyerPage,
    `${receivablePath}/bank-transfer-payments`,
    () => buyerPage.getByRole('button', { name: 'Report transfer', exact: true }).click(),
    'POST',
    201,
  );
  expect(payment).toMatchObject({ receivableId: receivable.id, method: 'BANK_TRANSFER', status: 'PROCESSING' });
  const pending = await apiJson(fixture.origin, `/api/v1${receivablePath}`, buyerScope);
  expect(pending.body.remaining).toBe(receivable.remaining);

  const finance = await browser.newContext();
  try {
    const financePage = await finance.newPage();
    await financePage.goto('/sign-in');
    await signIn(financePage, { workspace, ...owner });
    await financePage.waitForURL((url) => url.pathname !== '/sign-in');
    await financePage.goto('/bank-transfers');
    const transfer = financePage.getByRole('article').filter({ hasText: reference });
    await transfer.getByRole('button', { name: 'Review approval', exact: true }).click();
    const approved = await jsonFromAction(
      financePage,
      `/payments/${payment.id}/bank-transfer/approve`,
      () => transfer.getByRole('button', { name: 'Confirm transfer', exact: true }).click(),
      'POST',
    );
    expect(approved).toMatchObject({ id: payment.id, receivableId: receivable.id, status: 'SUCCEEDED' });
  } finally {
    await finance.close();
  }

  await buyerPage.bringToFront();
  await expect(buyerPage.getByRole('status').filter({ hasText: 'Transfer confirmed.' })).toBeVisible({ timeout: 20_000 });
  const settled = await apiJson(fixture.origin, `/api/v1${receivablePath}`, buyerScope);
  expect(settled.body).toMatchObject({
    subjectId: receivable.subjectId,
    status: 'PAID',
    remaining: 0,
    amountPaid: receivable.amount,
  });

  const filters = new URLSearchParams({
    subjectType: 'PAYMENT',
    subjectId: payment.id,
    documentType: 'PAYMENT_RECEIPT',
    status: 'GENERATED',
  });
  let receipt;
  await expect.poll(async () => {
    const result = await apiJson(fixture.origin, `/api/v1/business-documents?${filters}`, buyerScope);
    receipt = result.body.items.find((item) =>
      item.subjectId === payment.id && item.documentType === 'PAYMENT_RECEIPT' && item.status === 'GENERATED');
    return receipt?.id;
  }, { timeout: 30_000, message: 'Wait for the confirmed payment receipt' }).toBeTruthy();
  expect(receipt).toMatchObject({ clientAccountId: receivable.clientAccountId, subjectType: 'PAYMENT', format: 'PDF' });

  const history = buyerPage.getByRole('region', { name: 'Payment history' });
  const receiptLink = history.getByRole('link', { name: 'View payment receipt', exact: true })
    .and(history.locator(`a[href="/documents/payment-receipts/${payment.id}"]`));
  await receiptLink.click();
  const receipts = buyerPage.getByTestId('portal-business-documents-page');
  await expect(receipts.getByRole('heading', { name: 'Payment receipt', exact: true })).toBeVisible();
  const documentLink = receipts.getByRole('link', { name: /Payment receipt/ })
    .and(receipts.locator(`a[href="/documents/${receipt.id}"]`));
  await documentLink.click();
  const [download, response] = await Promise.all([
    buyerPage.waitForEvent('download'),
    apiResponse(buyerPage, `/business-documents/${receipt.id}/downloads`),
    buyerPage.getByRole('button', { name: 'Download document', exact: true }).click(),
  ]);
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('application/pdf');
  expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
  const pdf = readFileSync(await download.path());
  expect(pdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  expect(createHash('sha256').update(pdf).digest('hex')).toBe(receipt.checksumSha256);
}

async function prepareTwoUnitDispatchedOrder({ fixture, workspace, sales, warehouse, dispatch, receivableOwnerToken }) {
  const salesToken = await apiToken(fixture.origin, workspace, sales.identifier, sales.password, 'PLATFORM');
  const warehouseToken = await apiToken(fixture.origin, workspace, warehouse.identifier, warehouse.password, 'PLATFORM');
  const dispatchToken = await apiToken(fixture.origin, workspace, dispatch.identifier, dispatch.password, 'PLATFORM');
  const driverToken = await apiToken(
    fixture.origin,
    workspace,
    fixture.credentials.NEXA_DEV_DRIVER_EMAIL,
    fixture.credentials.NEXA_DEV_DRIVER_PASSWORD,
    'PLATFORM',
  );
  const driverSession = await apiJson(fixture.origin, '/api/v1/session', { token: driverToken });
  const driverMembershipId = driverSession.body.membership.membershipId;
  const key = `e2e-partial-${randomUUID()}`;

  const order = await apiJson(fixture.origin, '/api/v1/direct-orders', {
    method: 'POST',
    token: salesToken,
    idempotencyKey: `${key}-order`,
    expectedStatuses: [201],
    body: {
      clientAccountId: fixture.clientAccountId,
      priority: 'NORMAL',
      requestedDeliveryDate: futureDeliveryDate(14),
      deliveryProfileSnapshot: 'E2E partial delivery operational branch',
      paymentOption: 'IMMEDIATE',
      lines: [{ catalogItemId: 'CAT-0002', quantity: 2, unit: 'UNIT' }],
    },
  });
  const orderId = order.body.id;
  const orderNumber = order.body.number;
  if (receivableOwnerToken) {
    await apiJson(fixture.origin, '/api/v1/receivables', {
      token: receivableOwnerToken, method: 'POST', idempotencyKey: randomUUID(), expectedStatuses: [201],
      body: { subjectType: 'SALES_ORDER', subjectId: orderId },
    });
  }

  const fulfillment = await apiJson(fixture.origin, `/api/v1/sales-orders/${orderId}/fulfillments`, {
    method: 'POST',
    token: warehouseToken,
    etag: order.etag,
    idempotencyKey: `${key}-allocate`,
    expectedStatuses: [201],
  });
  const fulfillmentId = fulfillment.body.id;
  const fulfillmentLineId = fulfillment.body.lines[0].id;
  const fPath = `/api/v1/fulfillments/${fulfillmentId}`;

  const picking = await apiJson(fixture.origin, `${fPath}/picking-starts`, {
    method: 'POST',
    token: warehouseToken,
    etag: fulfillment.etag,
    idempotencyKey: `${key}-picking`,
  });
  const allocation = await apiJson(fixture.origin, `${fPath}/physical-allocation`, { token: warehouseToken });
  const allocLine = allocation.body.lines[0];

  const picked = await apiJson(fixture.origin, `${fPath}/picking-confirmations`, {
    method: 'POST',
    token: warehouseToken,
    etag: picking.etag,
    idempotencyKey: `${key}-pick`,
    body: {
      allocationVersion: allocation.body.version,
      lines: [
        {
          fulfillmentLineId,
          skuId: allocLine.skuId,
          quantity: 2,
          unit: 'UNIT',
          physicalAllocationLineId: allocLine.physicalAllocationLineId,
          lotId: allocLine.lotId,
          warehouseId: allocLine.warehouseId,
        },
      ],
    },
  });
  const packed = await apiJson(fixture.origin, `${fPath}/packing`, {
    method: 'POST',
    token: warehouseToken,
    etag: picked.etag,
    idempotencyKey: `${key}-pack`,
  });
  const staged = await apiJson(fixture.origin, `${fPath}/staging`, {
    method: 'POST',
    token: warehouseToken,
    etag: packed.etag,
    idempotencyKey: `${key}-stage`,
  });
  const ready = await apiJson(fixture.origin, `${fPath}/ready-for-dispatch`, {
    method: 'POST',
    token: warehouseToken,
    etag: staged.etag,
    idempotencyKey: `${key}-ready`,
  });
  const latestAlloc = await apiJson(fixture.origin, `${fPath}/physical-allocation`, { token: warehouseToken });
  const latestAllocLine = latestAlloc.body.lines[0];

  const assignment = await apiJson(fixture.origin, `${fPath}/driver-assignments`, {
    method: 'POST',
    token: dispatchToken,
    etag: ready.etag,
    idempotencyKey: `${key}-assign`,
    expectedStatuses: [200, 201],
    body: {
      responsibleMembershipId: driverMembershipId,
      physicalAllocationId: latestAlloc.body.allocationId,
      physicalAllocationVersion: latestAlloc.body.version,
    },
  });
  const currentAfterAssign = await apiJson(fixture.origin, fPath, { token: warehouseToken });
  const outgoing = await apiJson(fixture.origin, `${fPath}/outgoing-checks`, {
    method: 'POST',
    token: warehouseToken,
    etag: currentAfterAssign.etag,
    idempotencyKey: `${key}-check`,
    expectedStatuses: [200, 201],
    body: {
      physicalAllocationId: latestAlloc.body.allocationId,
      physicalAllocationVersion: latestAlloc.body.version,
      observations: [
        {
          physicalAllocationLineId: latestAllocLine.physicalAllocationLineId,
          observedLotId: latestAllocLine.lotId,
          observedQuantity: 2,
        },
      ],
    },
  });
  const currentBeforeDispatch = await apiJson(fixture.origin, fPath, { token: dispatchToken });
  const dispatched = await apiJson(fixture.origin, `${fPath}/dispatches`, {
    method: 'POST',
    token: dispatchToken,
    etag: currentBeforeDispatch.etag,
    idempotencyKey: `${key}-dispatch`,
    body: {
      physicalAllocationId: latestAlloc.body.allocationId,
      physicalAllocationVersion: latestAlloc.body.version,
      driverAssignmentId: assignment.body.id,
      driverAssignmentVersion: assignment.body.fulfillmentVersion,
      outgoingGoodsCheckId: outgoing.body.id,
    },
  });
  return {
    orderId,
    orderNumber,
    fulfillmentId,
    deliveryId: dispatched.body.deliveryId,
  };
}

test('completes shared order end-to-end through sealed delivery and a reconciled payment receipt', async ({ browser }) => {
  test.setTimeout(300_000);
  const fixture = disposableFixture();
  const fixturePath = process.env.NEXA_WEB_DISPOSABLE_FIXTURE;
  expect(fixturePath).toBeTruthy();
  const workspace = getPlatformWorkspaceSlug();
  const owner = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'companyOwner'));
  const sales = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'salesRepresentative'));
  const warehouse = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'warehouseOperator'));
  const dispatch = { identifier: fixture.credentials.NEXA_DEV_DISPATCH_EMAIL, password: fixture.credentials.NEXA_DEV_DISPATCH_PASSWORD };
  const buyer = getPortalBuyerCredentials();
  expect(owner && sales && warehouse && dispatch.identifier && buyer).toBeTruthy();

  // Ensure Warehouse and Dispatch operators hold explicit ICISA-COLD-01 grants from Tenant Admin.
  const ownerToken = await ensureWarehouseGrantsForOperators(fixture, workspace, owner, [
    warehouse.identifier,
    dispatch.identifier,
  ]);

  const buyerContext = await browser.newContext();
  const salesContext = await browser.newContext();
  const warehouseContext = await browser.newContext();
  const dispatchContext = await browser.newContext();
  const buyerPage = await buyerContext.newPage();
  const salesPage = await salesContext.newPage();
  const warehousePage = await warehouseContext.newPage();
  const warehouseDispatchRequests = [];
  warehousePage.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/v1/dispatch-readiness')) {
      warehouseDispatchRequests.push(request.method());
    }
  });
  const dispatchPage = await dispatchContext.newPage();

  try {
    // 1. Buyer submits a Purchase Request in Portal.
    const buyerToken = await apiToken(fixture.origin, workspace, buyer.identifier, buyer.password, 'PORTAL');
    const buyerHeaders = {
      Authorization: `Bearer ${buyerToken}`,
      'X-Nexa-Client': 'NATIVE',
      'X-Nexa-Surface': 'PORTAL',
    };
    const accountRes = await fetch(`${fixture.origin}/api/v1/client-accounts/me`, { headers: buyerHeaders });
    expect(accountRes.status).toBe(200);
    const account = await accountRes.json();
    await configureOrderCredit({ fixture, workspace, sales, ownerToken, accountId: account.id });
    const catalogRes = await fetch(`${fixture.origin}/api/v1/catalog-items?page=0&size=25`, { headers: buyerHeaders });
    expect(catalogRes.status).toBe(200);
    const catalog = await catalogRes.json();
    const addressesRes = await fetch(`${fixture.origin}/api/v1/client-accounts/${account.id}/addresses`, {
      headers: buyerHeaders,
    });
    expect(addressesRes.status).toBe(200);
    const addresses = await addressesRes.json();
    const address = addresses.find(
      (a) => a.active && typeof a.latitude === 'number' && typeof a.longitude === 'number',
    );
    expect(address).toBeTruthy();

    await buyerPage.goto(`${portalOrigin}/catalog`);
    await signIn(buyerPage, { workspace, ...buyer, portal: true });
    await expect(buyerPage.getByTestId('catalog-item-link').first()).toBeVisible();
    const catalogItem = catalog.items.find(
      (item) =>
        typeof item.sellableSkuId === 'string' &&
        item.sellableSkuId.length > 0 &&
        Number(item.sellableAvailability) >= 1 &&
        item.availabilityStatus !== 'OUT_OF_STOCK',
    );
    expect(catalogItem).toBeTruthy();
    const catalogLink = buyerPage.getByTestId('catalog-item-link').and(
      buyerPage.locator(`a[href="/catalog/${catalogItem.catalogItemId}"]`),
    );

    const [detailRes] = await Promise.all([
      apiResponse(buyerPage, `/catalog-items/${catalogItem.catalogItemId}`),
      catalogLink.click(),
    ]);
    expect(detailRes.status()).toBe(200);
    await buyerPage.getByRole('button', { name: 'Add to request', exact: true }).click();
    const reviewLink = buyerPage.getByRole('link', { name: 'Review request · 1', exact: true });
    await expect(reviewLink).toBeVisible();
    await reviewLink.click();

    await buyerPage.getByLabel('Quantity', { exact: true }).first().fill('1');
    await buyerPage.getByLabel('Requested delivery date').first().fill(futureDeliveryDate(14));
    const draftLinesWait = buyerPage.waitForResponse((response) =>
      /^\/api\/v1\/buyer\/purchase-request-drafts\/[^/]+\/lines$/.test(new URL(response.url()).pathname)
      && response.request().method() === 'PUT');
    const [draftResponse, linesRes] = await Promise.all([
      apiResponse(buyerPage, '/buyer/purchase-request-drafts', 'POST'),
      draftLinesWait,
      buyerPage.waitForURL((url) => url.searchParams.has('draftId')),
      buyerPage.getByRole('button', { name: 'Start draft' }).click(),
    ]);
    expect(draftResponse.status()).toBe(201);
    expect(linesRes.status()).toBe(200);
    const draftId = new URL(buyerPage.url()).searchParams.get('draftId');
    expect(new URL(linesRes.url()).pathname).toBe(`/api/v1/buyer/purchase-request-drafts/${draftId}/lines`);
    await expect(buyerPage.getByText('Items complete', { exact: true }))
      .toHaveClass(/request-builder__check--complete/);

    const destination = buyerPage.getByLabel('Delivery destination');
    await expect(destination).toBeEnabled();
    const [destRes] = await Promise.all([
      apiResponse(buyerPage, `/buyer/purchase-request-drafts/${draftId}/destination`, 'PUT'),
      destination.selectOption(address.id),
    ]);
    expect(destRes.status()).toBe(200);
    await expect(buyerPage.getByText('Destination selected', { exact: true }))
      .toHaveClass(/request-builder__check--complete/);

    await buyerPage.getByRole('combobox', { name: 'Payment preference', exact: true }).selectOption('CREDIT_LINE');
    const [prefRes] = await Promise.all([
      apiResponse(buyerPage, `/buyer/purchase-request-drafts/${draftId}/preferences`, 'PUT'),
      buyerPage.getByRole('button', { name: 'Save details' }).click(),
    ]);
    expect(prefRes.status()).toBe(200);

    const [routeRes] = await Promise.all([
      apiResponse(buyerPage, `/buyer/purchase-request-drafts/${draftId}/route-previews`, 'POST'),
      buyerPage.getByRole('button', { name: 'Preview route' }).click(),
    ]);
    expect(routeRes.status()).toBe(200);
    await expect(buyerPage.getByText('Route validated', { exact: true }))
      .toHaveClass(/request-builder__check--complete/);

    const review = await jsonFromAction(buyerPage, `/buyer/purchase-request-drafts/${draftId}/review`,
      () => buyerPage.getByRole('button', { name: 'Refresh checks' }).click());
    expect(review.readyToSubmit).toBe(true);
    const submitButton = buyerPage.getByRole('button', { name: 'Submit purchase request' });
    const paymentPreference = buyerPage.getByRole('combobox', { name: 'Payment preference', exact: true });
    await expect(submitButton).toBeEnabled();
    await paymentPreference.selectOption('BANK_TRANSFER');
    await expect(submitButton).toBeDisabled();
    await paymentPreference.selectOption('CREDIT_LINE');
    await expect(submitButton).toBeEnabled();

    const submittedRequest = await jsonFromAction(buyerPage, `/purchase-requests/${draftId}`, async () => {
      const [submit] = await Promise.all([
        apiResponse(buyerPage, `/buyer/purchase-request-drafts/${draftId}/submissions`, 'POST'),
        submitButton.click(),
      ]);
      expect(submit.status()).toBe(200);
    });
    expect(submittedRequest.status).toBe('SUBMITTED');

    // 2. Sales converts the submitted Purchase Request into a Confirmed Sales Order.
    await salesPage.goto('/sign-in');
    await signIn(salesPage, { workspace, ...sales });
    await salesPage.goto(`/sales/purchase-requests/${submittedRequest.id}`);
    await expect(salesPage.getByTestId('platform-purchase-request-review')).toContainText('SUBMITTED');

    const salesOrder = await jsonFromAction(salesPage, `/purchase-requests/${submittedRequest.id}/order-conversions`,
      () => salesPage.getByRole('button', { name: 'Convert to order' }).click(), 'POST', 201);
    expect(salesOrder.status).toBe('CONFIRMED');
    expect(fixture.secondaryWorkspaceSlug).toBeTruthy();
    const otherTenantToken = await apiToken(fixture.origin, fixture.secondaryWorkspaceSlug, owner.identifier, owner.password);
    await apiJson(fixture.origin, `/api/v1/sales-orders/${salesOrder.id}`, {
      token: otherTenantToken,
      expectedStatuses: [403, 404],
    });
    const receivables = await apiJson(fixture.origin, '/api/v1/receivables', {
      token: buyerToken,
      surface: 'PORTAL',
    });
    const receivable = receivables.body.items.find((item) => item.subjectId === salesOrder.id);
    expect(receivable).toMatchObject({ clientAccountId: account.id, subjectType: 'SALES_ORDER' });
    expect(receivable.remaining).toBeGreaterThan(0);

    // Also request an ORDER_SUMMARY PDF document via Company Owner (holds document.generate) so Buyer Portal links it cleanly.
    const docReqRes = await fetch(`${fixture.origin}/api/v1/business-document-generation-requests`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'X-Nexa-Client': 'NATIVE',
        'X-Nexa-Surface': 'PLATFORM',
        'Content-Type': 'application/json',
        'Idempotency-Key': `e2e-order-summary-${salesOrder.id}`,
      },
      body: JSON.stringify({
        subjectType: 'SALES_ORDER',
        subjectId: salesOrder.id,
        documentType: 'ORDER_SUMMARY',
        format: 'PDF',
      }),
    });
    expect([200, 202]).toContain(docReqRes.status);

    // 3. Buyer opens /orders/:orderId BEFORE dispatch -> verifies explicit delivery-not-yet-visible state.
    await buyerPage.goto(`${portalOrigin}/orders/${salesOrder.id}`);
    await expect(buyerPage.getByRole('heading', { name: salesOrder.number })).toBeVisible();
    await expect(buyerPage.getByTestId('buyer-order-no-delivery')).toBeVisible();

    // 4. Warehouse Operator opens /fulfillment-delivery and drives the full warehouse lifecycle.
    await warehousePage.goto('/sign-in');
    await signIn(warehousePage, { workspace, ...warehouse });
    await warehousePage.goto('/fulfillment-delivery');

    const orderRow = warehousePage.locator('.fulfillment-list__row').filter({ hasText: salesOrder.number });
    await expect(orderRow).toBeVisible();
    await orderRow.click();

    const startBtn = warehousePage.getByRole('button', { name: 'Start fulfillment', exact: true });
    await expect(startBtn).toBeEnabled();
    const startedFulfillment = await jsonFromAction(warehousePage, `/sales-orders/${salesOrder.id}/fulfillments`,
      () => startBtn.click(), 'POST', 201);
    const fulfillmentId = startedFulfillment.id;
    expect(startedFulfillment.status).toBe('ALLOCATED');
    await expect(warehousePage.locator('.fulfillment-message--success').first()).toBeVisible();

    const workItem = warehousePage.locator('.fulfillment-list__item').filter({ hasText: `Order ${salesOrder.number}` });
    await expect(workItem).toBeVisible();
    const allocation = await jsonFromAction(warehousePage, `/fulfillments/${fulfillmentId}/physical-allocation`,
      () => workItem.getByRole('button', { name: 'Inspect', exact: true }).click());
    const inspection = warehousePage.locator('.fulfillment-inspection');
    await expect(inspection.getByRole('heading', { name: `Order ${salesOrder.number}`, exact: true })).toBeVisible();
    const preparationReference = inspection.getByText(fulfillmentId, { exact: false }).first();
    await expect(preparationReference).toBeHidden();
    await expect(inspection).toContainText('Allocated lines & lots');
    expect(allocation.lines.length).toBeGreaterThan(0);
    const firstAllocLine = allocation.lines[0];
    await expect(inspection).toContainText(firstAllocLine.lotId);
    await expect(inspection).toContainText(firstAllocLine.warehouseId);

    // Start picking
    const [pickingRes] = await Promise.all([
      apiResponse(warehousePage, `/fulfillments/${fulfillmentId}/picking-starts`, 'POST'),
      inspection.getByRole('button', { name: 'Start picking', exact: true }).click(),
    ]);
    expect(pickingRes.status()).toBe(200);
    await expect(inspection).toContainText('PICKING');

    // Fill actual picked quantities, observed lot IDs, and warehouse IDs for each physical allocation line.
    const observations = inspection.locator('fieldset.fulfillment-observation');
    await expect(observations).toHaveCount(allocation.lines.length);
    for (let i = 0; i < allocation.lines.length; i += 1) {
      const line = allocation.lines[i];
      const fieldset = observations.nth(i);
      await fieldset.getByLabel(/Actual picked quantity/i).fill(String(line.remainingQuantity));
      await fieldset.getByLabel('Observed lot ID').fill(line.lotId);
      await fieldset.getByLabel('Observed warehouse ID').fill(line.warehouseId);
    }

    const [pickedRes] = await Promise.all([
      apiResponse(warehousePage, `/fulfillments/${fulfillmentId}/picking-confirmations`, 'POST'),
      inspection.getByRole('button', { name: 'Confirm picking', exact: true }).click(),
    ]);
    expect(pickedRes.status()).toBe(200);
    await expect(inspection).toContainText('PICKED');

    const [packedRes] = await Promise.all([
      apiResponse(warehousePage, `/fulfillments/${fulfillmentId}/packing`, 'POST'),
      inspection.getByRole('button', { name: 'Pack fulfillment', exact: true }).click(),
    ]);
    expect(packedRes.status()).toBe(200);
    await expect(inspection).toContainText('PACKED');

    const [stagedRes] = await Promise.all([
      apiResponse(warehousePage, `/fulfillments/${fulfillmentId}/staging`, 'POST'),
      inspection.getByRole('button', { name: 'Stage fulfillment', exact: true }).click(),
    ]);
    expect(stagedRes.status()).toBe(200);
    await expect(inspection).toContainText('STAGED');

    const [readyRes] = await Promise.all([
      apiResponse(warehousePage, `/fulfillments/${fulfillmentId}/ready-for-dispatch`, 'POST'),
      inspection.getByRole('button', { name: 'Mark ready for dispatch', exact: true }).click(),
    ]);
    expect(readyRes.status()).toBe(200);
    await expect(inspection).toContainText('READY FOR DISPATCH');
    const warehouseHandoffBanner = inspection.getByTestId('warehouse-handoff-banner');
    await expect(warehouseHandoffBanner).toBeVisible();
    await expect(warehouseHandoffBanner).toContainText('Warehouse');
    await expect(warehouseHandoffBanner).toContainText('Dispatch');

    // 5. Dispatch opens /fulfillment-delivery, inspects handoff guidance, plans delivery window, and assigns driver.
    await dispatchPage.goto('/sign-in');
    await signIn(dispatchPage, { workspace, ...dispatch });
    await dispatchPage.goto('/fulfillment-delivery');

    const dispatchCard = dispatchPage.locator('.dispatch-readiness').filter({ hasText: `Order ${salesOrder.number}` });
    await expect(dispatchCard).toBeVisible();
    await dispatchCard.getByRole('button', { name: 'Inspect dispatch', exact: true }).click();
    const dispatchDetail = dispatchPage.locator('.dispatch-detail').filter({ has: dispatchPage.getByRole('heading', { name: `Order ${salesOrder.number}`, exact: true }) });
    await expect(dispatchDetail).toBeVisible();
    const dispatchHandoffBanner = dispatchDetail.getByTestId('dispatch-handoff-banner');
    await expect(dispatchHandoffBanner).toBeVisible();
    await expect(dispatchHandoffBanner).toContainText('Plan delivery window');
    await expect(dispatchHandoffBanner).toContainText('Assign driver');
    await expect(dispatchHandoffBanner).toContainText('Record outgoing goods check');
    const calendar = dispatchDetail.locator('platform-dispatch-window-calendar');
    const [chosenDay, startTime] = futureLocalDateTime(14, 9).split('T');
    const [, endTime] = futureLocalDateTime(14, 13).split('T');
    const dayLabel = new Date(chosenDay + 'T12:00').toLocaleDateString('en-US', { dateStyle: 'full' });
    await calendar.getByRole('button', { name: 'Next seven days' }).click();
    await calendar.getByRole('button', { name: 'Next seven days' }).click();
    await calendar.getByRole('button', { name: dayLabel, exact: true }).click();
    await expect(calendar.getByLabel('Start date', { exact: true })).toHaveValue(chosenDay);
    await expect(calendar.getByLabel('End date', { exact: true })).toHaveValue(chosenDay);
    await calendar.getByLabel('Start time', { exact: true }).fill(startTime);
    await dispatchDetail.getByLabel('Planning reason').fill('E2E cold-chain morning dispatch window');
    await calendar.getByLabel('End time', { exact: true }).fill('08:00');
    await expect(calendar.getByRole('status')).toHaveText('The end must be later than the start.');
    await expect(dispatchDetail.getByRole('button', { name: 'Plan dispatch window', exact: true })).toBeDisabled();
    await calendar.getByLabel('End time', { exact: true }).fill(endTime);
    const [windowRes] = await Promise.all([
      apiResponse(dispatchPage, `/fulfillments/${fulfillmentId}/dispatch-window-plans`, 'POST'),
      dispatchDetail.getByRole('button', { name: 'Plan dispatch window', exact: true }).click(),
    ]);
    expect([200, 201]).toContain(windowRes.status());

    // Use the mobile driver's actual membership from this workspace.
    const driverToken = await apiToken(fixture.origin, workspace,
      fixture.credentials.NEXA_DEV_DRIVER_EMAIL, fixture.credentials.NEXA_DEV_DRIVER_PASSWORD, 'PLATFORM');
    const driverSession = await fetch(fixture.origin + '/api/v1/session', {
      headers: { Authorization: `Bearer ${driverToken}`, 'X-Nexa-Client': 'NATIVE', 'X-Nexa-Surface': 'PLATFORM' },
    });
    expect(driverSession.status).toBe(200);
    const { membership } = await driverSession.json();
    const driverOption = dispatchDetail.getByRole('radio').and(
      dispatchDetail.locator(`input[value="${membership.membershipId}"]`),
    );
    await driverOption.check();
    await expect(driverOption).toBeChecked();
    const [assignRes] = await Promise.all([
      apiResponse(dispatchPage, `/fulfillments/${fulfillmentId}/driver-assignments`, 'POST'),
      dispatchDetail.getByRole('button', { name: 'Assign driver', exact: true }).click(),
    ]);
    expect([200, 201]).toContain(assignRes.status());
    await expect(dispatchHandoffBanner).toContainText('Warehouse');
    await expect(dispatchHandoffBanner).toContainText('Record outgoing goods check');

    // 6. Real stale-version conflict (412) in Warehouse UI:
    // Warehouse still holds the pre-window/pre-assignment ETag, fills in the outgoing check draft,
    // submits, gets 412 -> auto-refreshes latest server state WHILE PRESERVING the user's draft ->
    // operator deliberately clicks submit again and succeeds.
    const outgoingObservations = warehousePage.locator('.fulfillment-inspection fieldset.fulfillment-observation');
    await expect(outgoingObservations).toHaveCount(allocation.lines.length);
    for (let i = 0; i < allocation.lines.length; i += 1) {
      const line = allocation.lines[i];
      const fieldset = outgoingObservations.nth(i);
      await fieldset.getByLabel(/Observed quantity/i).fill(String(line.remainingQuantity));
      await fieldset.getByLabel('Observed lot ID').fill(line.lotId);
    }
    const [staleOutgoingRes, autoReloadFulfillmentRes] = await Promise.all([
      apiResponse(warehousePage, `/fulfillments/${fulfillmentId}/outgoing-checks`, 'POST'),
      apiResponse(warehousePage, `/fulfillments/${fulfillmentId}`, 'GET'),
      warehousePage.locator('.fulfillment-inspection').getByRole('button', { name: 'Record outgoing goods check', exact: true }).click(),
    ]);
    expect([409, 412]).toContain(staleOutgoingRes.status());
    expect(autoReloadFulfillmentRes.status()).toBe(200);
    await expect(warehousePage.locator('.fulfillment-inspection .fulfillment-message--warning')).toContainText(
      /Another update changed this fulfillment version/i,
    );
    // Permitted draft values must be preserved after automatic conflict refresh.
    for (let i = 0; i < allocation.lines.length; i += 1) {
      const line = allocation.lines[i];
      const fieldset = outgoingObservations.nth(i);
      await expect(fieldset.getByLabel(/Observed quantity/i)).toHaveValue(String(line.remainingQuantity));
      await expect(fieldset.getByLabel('Observed lot ID')).toHaveValue(line.lotId);
    }
    const [outgoingRes] = await Promise.all([
      apiResponse(warehousePage, `/fulfillments/${fulfillmentId}/outgoing-checks`, 'POST'),
      warehousePage.locator('.fulfillment-inspection').getByRole('button', { name: 'Record outgoing goods check', exact: true }).click(),
    ]);
    expect([200, 201]).toContain(outgoingRes.status());
    await expect(warehousePage.locator('.fulfillment-inspection').getByTestId('warehouse-handoff-banner')).toContainText(
      'Record dispatch handoff to driver',
    );

    // 7. Dispatch records handoff and the assigned driver receives the delivery.
    expect(warehouseDispatchRequests).toEqual([]);
    await expect(warehousePage.getByRole('heading', { name: 'Dispatch readiness' })).toHaveCount(0);
    const [refreshedReadinessRes] = await Promise.all([
      apiResponse(dispatchPage, `/dispatch-readiness/${fulfillmentId}`),
      dispatchDetail.getByRole('button', { name: 'Refresh dispatch details', exact: true }).click(),
    ]);
    expect(refreshedReadinessRes.status()).toBe(200);
    const handoffBtn = dispatchDetail.getByRole('button', { name: 'Record dispatch handoff', exact: true });
    await expect(handoffBtn).toBeEnabled();
    const [dispatchRes] = await Promise.all([
      apiResponse(dispatchPage, `/fulfillments/${fulfillmentId}/dispatches`, 'POST'),
      handoffBtn.click(),
    ]);
    expect(dispatchRes.status()).toBe(200);
    const checklist = dispatchDetail.locator('.dispatch-checklist');
    await expect(checklist).toContainText('Handed over');
    await expect(checklist).toContainText('Assigned');
    await expect(checklist).toContainText('Verified');
    await expect(dispatchDetail.getByRole('region', { name: 'Proof of delivery' })).toContainText('Dispatched');

    // Read the server-created deliveryId authoritatively via Logistics API for exact cross-surface assertions.
    const dispatchToken = await apiToken(fixture.origin, workspace, dispatch.identifier, dispatch.password, 'PLATFORM');
    const finalReadinessRes = await fetch(`${fixture.origin}/api/v1/dispatch-readiness/${fulfillmentId}`, {
      headers: {
        Authorization: `Bearer ${dispatchToken}`,
        'X-Nexa-Client': 'NATIVE',
        'X-Nexa-Surface': 'PLATFORM',
      },
    });
    expect(finalReadinessRes.status).toBe(200);
    const finalReadiness = await finalReadinessRes.json();
    const deliveryId = finalReadiness.deliveryId;
    expect(deliveryId).toBeTruthy();
    const deliveryReference = dispatchDetail.getByText(deliveryId, { exact: true });
    await expect(deliveryReference).toBeHidden();
    await dispatchDetail.getByText('Delivery reference', { exact: true }).click();
    await expect(deliveryReference).toBeVisible();

    const assignedDelivery = await fetch(`${fixture.origin}/api/v1/driver/deliveries/${deliveryId}`, {
      headers: {
        Authorization: `Bearer ${driverToken}`,
        'X-Nexa-Client': 'NATIVE',
        'X-Nexa-Surface': 'PLATFORM',
      },
    });
    expect(assignedDelivery.status).toBe(200);
    expect(await assignedDelivery.json()).toMatchObject({ id: deliveryId, status: 'DISPATCHED' });

    // 8. Buyer refreshes /orders/:orderId in Portal -> verifies linked DISPATCHED Delivery AND Order Summary document.
    const [buyerDeliveriesRes] = await Promise.all([
      apiResponse(buyerPage, '/buyer/deliveries'),
      buyerPage.getByRole('button', { name: 'Refresh', exact: true }).click(),
    ]);
    expect(buyerDeliveriesRes.status()).toBe(200);

    const deliveriesList = buyerPage.getByTestId('buyer-order-deliveries-list');
    await expect(deliveriesList).toBeVisible();
    await expect(deliveriesList).toContainText(salesOrder.number);
    await expect(deliveriesList).toContainText('DISPATCHED');

    const documentsList = buyerPage.getByTestId('buyer-order-documents-list');
    await expect(documentsList).toBeVisible();
    await expect(documentsList).toContainText('ORDER SUMMARY');

    // Navigate from Order Detail directly into Delivery Detail (/deliveries/:deliveryId).
    const [deliveryDetailRes, deliveryEventsRes] = await Promise.all([
      apiResponse(buyerPage, `/buyer/deliveries/${deliveryId}`),
      apiResponse(buyerPage, `/buyer/deliveries/${deliveryId}/events`),
      deliveriesList.getByRole('link', { name: /Track delivery/i }).first().click(),
    ]);
    expect(deliveryDetailRes.status()).toBe(200);
    expect(deliveryEventsRes.status()).toBe(200);
    await expect(buyerPage.getByRole('heading', { name: 'Delivery tracking' })).toBeVisible();
    await expect(buyerPage.getByTestId('delivery-map-hero').getByText(`Order ${salesOrder.number}`, { exact: true })).toBeVisible();
    await expect(buyerPage.getByRole('heading', { name: 'Delivery history' })).toBeVisible();

    // 9. Execute Operations Mobile (Driver Flutter) + Buyer Mobile (Buyer Flutter) on THIS EXACT deliveryId:
    // verifies out-of-scope 403/404 denials, transit start, GPS opt-in & Buyer live location parity,
    // pre-outcome QR rejection (400 DELIVERY_NOT_COMPLETED), mid-flight network drop + Idempotency-Key
    // recovery on both Driver outcome & Buyer QR receipt (zero duplication), sealed POD, and authorized POD_REPORT PDF.
    const probeSummary = runFlutterDriverBuyerProbe({
      fixturePath,
      deliveryId,
      mode: 'full',
      resultPath: join(dirname(fixturePath), `probe-full-${deliveryId}.json`),
    });
    expect(probeSummary).toMatchObject({
      deliveryId,
      deliveryStatus: 'DELIVERED',
      podStatus: 'SEALED',
      salesOrderStatus: 'COMPLETED',
      orderCompleted: true,
    });
    expect(probeSummary.podId).toBeTruthy();
    expect(probeSummary.podDocumentId).toBeTruthy();
    expect(probeSummary.receiptId).toBeTruthy();

    // 10. Buyer Portal Delivery Detail sees Delivered + Sealed + Buyer Receipt + Authorized POD_REPORT PDF link.
    const [finalBuyerDeliveryRes, finalBuyerReceiptsRes] = await Promise.all([
      apiResponse(buyerPage, `/buyer/deliveries/${deliveryId}`),
      apiResponse(buyerPage, `/buyer/deliveries/${deliveryId}/buyer-receipts`),
      buyerPage.getByRole('button', { name: 'Refresh delivery', exact: true }).click(),
    ]);
    expect(finalBuyerDeliveryRes.status()).toBe(200);
    expect(finalBuyerReceiptsRes.status()).toBe(200);
    await expect(buyerPage.locator('.buyer-deliveries-page')).toContainText('Delivered');
    await expect(buyerPage.locator('.buyer-deliveries-page')).toContainText('Sealed');
    const receiptsList = buyerPage.getByTestId('buyer-delivery-receipts-list');
    await expect(receiptsList).toBeVisible();
    await expect(receiptsList).toContainText('Confirmed receipt');
    await expect(receiptsList).toContainText('Accepted quantity: 1');

    const podDocSection = buyerPage.getByTestId('buyer-pod-document-section');
    await expect(podDocSection).toBeVisible();
    await expect(podDocSection).toContainText('Available');
    const openPodLink = podDocSection.getByRole('link', { name: 'Open proof of delivery', exact: true });
    await expect(openPodLink).toBeVisible();
    const [podDocDetailRes] = await Promise.all([
      apiResponse(buyerPage, `/business-documents/${probeSummary.podDocumentId}`),
      openPodLink.click(),
    ]);
    expect(podDocDetailRes.status()).toBe(200);
    await expect(buyerPage).toHaveURL(new RegExp(`/documents/${probeSummary.podDocumentId}$`));
    await expect(buyerPage.locator('main')).toContainText(/POD REPORT|Proof of delivery/i);

    // 11. Buyer Portal Order Detail reflects COMPLETED, POD SEALED, and linked POD_REPORT PDF.
    await buyerPage.goto(`${portalOrigin}/orders/${salesOrder.id}`);
    await expect(buyerPage.getByRole('heading', { name: salesOrder.number })).toBeVisible();
    await expect(buyerPage.locator('.sales-commitment-page__heading')).toContainText('COMPLETED');
    await expect(buyerPage.getByTestId('buyer-order-deliveries-list')).toContainText('DELIVERED');
    await expect(buyerPage.getByTestId('buyer-order-deliveries-list')).toContainText('POD: SEALED');
    await expect(buyerPage.getByTestId('buyer-order-documents-list')).toContainText('POD REPORT');
    await expect(buyerPage.getByTestId('buyer-order-documents-list')).toContainText('GENERATED');

    // 12. Platform Dispatch refreshes the exact same order -> sees Delivered + POD SEALED + Completed handoff.
    const [finalDispatchRefreshRes] = await Promise.all([
      apiResponse(dispatchPage, `/dispatch-readiness/${fulfillmentId}`),
      dispatchDetail.getByRole('button', { name: 'Refresh dispatch details', exact: true }).click(),
    ]);
    expect(finalDispatchRefreshRes.status()).toBe(200);
    const podRegion = dispatchDetail.getByRole('region', { name: 'Proof of delivery' });
    await expect(podRegion).toContainText('Delivered');
    await expect(podRegion).toContainText('POD SEALED');
    await expect(dispatchDetail.getByTestId('dispatch-handoff-banner')).toContainText('Complete');

    // Narrow viewport check on Platform Fulfillment workbench.
    await dispatchPage.setViewportSize({ width: 390, height: 900 });
    const fulfillmentOverflow = await dispatchPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(fulfillmentOverflow, 'Horizontal overflow on Platform /fulfillment-delivery at 390px').toBe(false);

    // Verify /deliveries list + order number filter + narrow viewport reflow.
    await buyerPage.goto(`${portalOrigin}/deliveries`);
    await expect(buyerPage.getByRole('heading', { name: 'My deliveries' })).toBeVisible();
    await buyerPage.getByLabel(/Filter current page/i).fill(salesOrder.number);
    await expect(buyerPage.getByRole('heading', { name: `Order ${salesOrder.number}` })).toBeVisible();

    await buyerPage.setViewportSize({ width: 390, height: 900 });
    const portalOverflow = await buyerPage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    expect(portalOverflow, 'Horizontal overflow on Portal /deliveries at 390px').toBe(false);

    await test.step('Reconcile the same order and download its payment receipt in Buyer Portal', async () => {
      await reconcileOrderTransfer({ browser, buyerPage, buyerToken, fixture, owner, workspace, receivable });
    });
  } finally {
    await buyerContext.close();
    await salesContext.close();
    await warehouseContext.close();
    await dispatchContext.close();
  }
});

test('closes the same order through an assigned continuation after partial delivery across Flutter and Web', async ({ browser }) => {
  test.setTimeout(300_000);
  const fixture = disposableFixture();
  const fixturePath = process.env.NEXA_WEB_DISPOSABLE_FIXTURE;
  expect(fixturePath).toBeTruthy();
  const workspace = getPlatformWorkspaceSlug();
  const owner = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'companyOwner'));
  const sales = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'salesRepresentative'));
  const warehouse = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'warehouseOperator'));
  const dispatch = { identifier: fixture.credentials.NEXA_DEV_DISPATCH_EMAIL, password: fixture.credentials.NEXA_DEV_DISPATCH_PASSWORD };
  const buyer = getPortalBuyerCredentials();
  expect(owner && sales && warehouse && dispatch.identifier && buyer).toBeTruthy();

  await ensureWarehouseGrantsForOperators(fixture, workspace, owner, [
    warehouse.identifier,
    dispatch.identifier,
  ]);

  // 1. Prepare a real 2-unit dispatched order on the server.
  const partialOrder = await prepareTwoUnitDispatchedOrder({
    fixture,
    workspace,
    sales,
    warehouse,
    dispatch,
  });

  // 2. Run Operations Mobile (Driver Flutter) + Buyer Mobile (Buyer Flutter) in PARTIAL mode (1 of 2 delivered):
  // verifies network drop + idempotent recovery, remainingQuantity == 1, orderCompleted == false,
  // salesOrderStatus == PARTIALLY_DELIVERED and deliveryStatus == PARTIAL with no final POD.
  const probeSummary = runFlutterDriverBuyerProbe({
    fixturePath,
    deliveryId: partialOrder.deliveryId,
    mode: 'partial',
    resultPath: join(dirname(fixturePath), `probe-partial-${partialOrder.deliveryId}.json`),
  });
  expect(probeSummary).toMatchObject({
    deliveryId: partialOrder.deliveryId,
    incidentId: expect.any(String),
    deliveryStatus: 'PARTIAL',
    podStatus: null,
    salesOrderStatus: 'PARTIALLY_DELIVERED',
    orderCompleted: false,
  });
  expect(Number(probeSummary.remainingQuantity)).toBeGreaterThan(0);

  const incidentsPath = (deliveryId) => `/api/v1/deliveries/${deliveryId}/driver-incidents`;
  const [buyerToken, warehouseToken] = await Promise.all([
    apiToken(fixture.origin, workspace, buyer.identifier, buyer.password, 'PORTAL'),
    apiToken(fixture.origin, workspace, warehouse.identifier, warehouse.password),
  ]);
  await Promise.all([
    apiJson(fixture.origin, incidentsPath(partialOrder.deliveryId), {
      token: buyerToken, surface: 'PORTAL', expectedStatuses: [403],
    }),
    apiJson(fixture.origin, incidentsPath(partialOrder.deliveryId), {
      token: warehouseToken, expectedStatuses: [403],
    }),
  ]);

  const buyerContext = await browser.newContext();
  const dispatchContext = await browser.newContext();
  const buyerPage = await buyerContext.newPage();
  const dispatchPage = await dispatchContext.newPage();

  try {
    // 3. Buyer Portal Order & Delivery views show open fulfillment + partial warning and NEVER COMPLETED.
    await buyerPage.goto(`${portalOrigin}/orders/${partialOrder.orderId}`);
    await signIn(buyerPage, { workspace, ...buyer, portal: true });
    await buyerPage.goto(`${portalOrigin}/orders/${partialOrder.orderId}`);
    await expect(buyerPage.getByRole('heading', { name: partialOrder.orderNumber })).toBeVisible();
    await expect(buyerPage.locator('.sales-commitment-page__heading')).toContainText(/IN FULFILLMENT|PARTIALLY DELIVERED/);
    await expect(buyerPage.locator('.sales-commitment-page__heading')).not.toContainText(/\bCOMPLETED\b/);
    await expect(buyerPage.locator('.sales-commitment-page__notice--warning')).toContainText(
      /not completed yet/i,
    );
    await expect(buyerPage.getByTestId('buyer-order-deliveries-list')).toContainText('PARTIAL');

    await buyerPage.goto(`${portalOrigin}/deliveries/${partialOrder.deliveryId}`);
    await expect(buyerPage.getByTestId('delivery-map-hero').getByText(`Order ${partialOrder.orderNumber}`, { exact: true })).toBeVisible();
    await expect(buyerPage.locator('.buyer-deliveries-page')).toContainText('Partial');
    await expect(buyerPage.locator('.buyer-deliveries-page__notice--warning')).toContainText(
      /not completed yet/i,
    );
    await expect(buyerPage.getByTestId('buyer-delivery-receipts-list')).toContainText('Confirmed receipt');
    await expect(buyerPage.getByTestId('buyer-delivery-receipts-list')).toContainText('Accepted quantity: 1');
    await expect(buyerPage.getByTestId('buyer-pod-document-section')).toBeHidden();

    // 4. Platform Dispatch shows Partial + open-balance warning and NOT Complete.
    await dispatchPage.goto('/sign-in');
    await signIn(dispatchPage, { workspace, ...dispatch });
    await dispatchPage.goto('/fulfillment-delivery');
    const dispatchCard = dispatchPage.locator('.dispatch-readiness').filter({
      hasText: `Order ${partialOrder.orderNumber}`,
    });
    await expect(dispatchCard).toBeVisible();
    const [incidentResponse] = await Promise.all([
      dispatchPage.waitForResponse((response) =>
        new URL(response.url()).pathname === incidentsPath(partialOrder.deliveryId)),
      dispatchCard.getByRole('button', { name: /Inspect (delivery|dispatch)/i }).click(),
    ]);
    expect(incidentResponse.status()).toBe(200);
    expect(await incidentResponse.json()).toEqual([{
      id: probeSummary.incidentId,
      type: 'DELAY',
      severity: 'WARNING',
      recordedAt: expect.any(String),
    }]);
    const dispatchDetail = dispatchPage.locator('.dispatch-detail').filter({
      has: dispatchPage.getByRole('heading', { name: `Order ${partialOrder.orderNumber}`, exact: true }),
    });
    await expect(dispatchDetail).toBeVisible();
    await expect(dispatchDetail.getByTestId('dispatch-handoff-banner')).toContainText('Driver / Dispatch');
    await expect(dispatchDetail.getByTestId('dispatch-handoff-banner')).toContainText(/not completed/i);
    await expect(dispatchDetail.getByRole('region', { name: 'Proof of delivery' })).toContainText('Partial');
    await expect(dispatchDetail.getByRole('region', { name: 'Proof of delivery' })).toContainText(
      /Partial delivery recorded: this order is not completed/i,
    );
    const attemptHistory = dispatchDetail.getByRole('region', { name: 'Delivery attempts' });
    await expect(attemptHistory.getByRole('listitem')).toHaveCount(1);
    await expect(attemptHistory).toContainText(/partial/i);
    const driverIncidents = dispatchDetail.getByRole('region', { name: 'Driver incidents' });
    await expect(driverIncidents.getByRole('listitem')).toHaveCount(1);
    await expect(driverIncidents).toContainText('Delay');
    await expect(driverIncidents).toContainText('Warning');

    // 5. Dispatch assigns the one outstanding unit to a second delivery of the same order.
    const continuationRegion = dispatchDetail.getByRole('region', { name: 'Continuation deliveries' });
    await expect(continuationRegion).toContainText('Awaiting dispatch');
    await expect(continuationRegion).toContainText(/1 UNIT/i);
    await continuationRegion.getByRole('radio', { name: 'Driver', exact: true }).check();
    await continuationRegion.getByLabel('Scheduled date and time').fill(futureLocalDateTime(1, 10));
    const continuationListPath = `/api/v1/fulfillments/${partialOrder.fulfillmentId}/continuation-deliveries`;
    const [dispatchResponse] = await Promise.all([
      dispatchPage.waitForResponse((response) =>
        new URL(response.url()).pathname.startsWith(continuationListPath + '/')
        && response.request().method() === 'POST'),
      continuationRegion.getByRole('button', { name: 'Dispatch remaining items' }).click(),
    ]);
    expect(dispatchResponse.status()).toBe(200);
    const dispatchToken = await apiToken(fixture.origin, workspace, dispatch.identifier, dispatch.password);
    const continuationId = new URL(dispatchResponse.url()).pathname.split('/').at(-2);
    const projected = await apiJson(fixture.origin, continuationListPath, { token: dispatchToken });
    const dispatched = projected.body.find((row) => row.id === continuationId);
    expect(dispatched).toMatchObject({
      status: 'DISPATCHED',
      deliveryStatus: 'DISPATCHED',
      parentDeliveryId: partialOrder.deliveryId,
    });
    expect(dispatched.deliveryId).toBeTruthy();
    expect(dispatched.deliveryId).not.toBe(partialOrder.deliveryId);
    const continuationIncidents = await apiJson(fixture.origin, incidentsPath(dispatched.deliveryId), {
      token: dispatchToken,
    });
    expect(continuationIncidents.body).toEqual([]);

    const request = dispatchResponse.request();
    const replay = await apiJson(fixture.origin, new URL(dispatchResponse.url()).pathname, {
      method: 'POST',
      token: dispatchToken,
      etag: request.headers()['if-match'],
      idempotencyKey: request.headers()['idempotency-key'],
      body: request.postDataJSON(),
    });
    expect(replay.body.deliveryId).toBe(dispatched.deliveryId);

    const [transit] = await Promise.all([
      apiResponse(dispatchPage, `/deliveries/${dispatched.deliveryId}/transit-starts`, 'POST'),
      continuationRegion.getByRole('button', { name: 'Start continuation route' }).click(),
    ]);
    expect([200, 201]).toContain(transit.status());

    // 6. The assigned Driver and Buyer close only the remaining unit and generate its final proof.
    const finalProbe = runFlutterDriverBuyerProbe({
      fixturePath,
      deliveryId: dispatched.deliveryId,
      mode: 'full',
      resultPath: join(dirname(fixturePath), `probe-continuation-${dispatched.deliveryId}.json`),
    });
    expect(finalProbe).toMatchObject({
      deliveryId: dispatched.deliveryId,
      deliveryStatus: 'DELIVERED',
      podStatus: 'SEALED',
      salesOrderStatus: 'COMPLETED',
      orderCompleted: true,
    });
    expect(finalProbe.podDocumentId).toBeTruthy();

    const continuations = await apiJson(fixture.origin, continuationListPath, { token: dispatchToken });
    expect(continuations.body).toMatchObject([{
      parentDeliveryId: partialOrder.deliveryId,
      deliveryId: dispatched.deliveryId,
      status: 'COMPLETED',
      deliveryStatus: 'DELIVERED',
      lines: [{ quantity: 1 }],
    }]);

    await dispatchDetail.getByRole('button', { name: 'Refresh dispatch details', exact: true }).click();
    await expect(dispatchDetail.getByRole('region', { name: 'Proof of delivery' })).toContainText('POD SEALED');
    await expect(dispatchDetail.getByTestId('dispatch-handoff-banner')).toContainText('Complete');

    await buyerPage.goto(`${portalOrigin}/orders/${partialOrder.orderId}`);
    await expect(buyerPage.locator('.sales-commitment-page__heading')).toContainText('COMPLETED');
    const deliveries = buyerPage.getByTestId('buyer-order-deliveries-list');
    await expect(deliveries).toContainText('PARTIAL');
    await expect(deliveries).toContainText('DELIVERED');
    await expect(deliveries).toContainText('POD: SEALED');
    await expect(buyerPage.getByTestId('buyer-order-documents-list')).toContainText('POD REPORT');
  } finally {
    await buyerContext.close();
    await dispatchContext.close();
  }
});

test('verifies Operations overview, BOM exception governance boundaries, Tenant Admin tools, and empty generic Tenant B', async ({ page }) => {
  test.setTimeout(120_000);
  const fixture = disposableFixture();
  const workspace = getPlatformWorkspaceSlug();
  const owner = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'companyOwner'));
  const sales = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'salesRepresentative'));
  const dispatch = { identifier: fixture.credentials.NEXA_DEV_DISPATCH_EMAIL, password: fixture.credentials.NEXA_DEV_DISPATCH_PASSWORD };
  expect(owner && sales && dispatch.identifier).toBeTruthy();

  // 1. Dispatch accesses /operations/overview cleanly.
  await page.goto('/sign-in');
  await signIn(page, { workspace, ...dispatch });
  const [dashboardRes] = await Promise.all([
    apiResponse(page, '/logistics/operations-dashboard'),
    page.goto('/operations/overview'),
  ]);
  expect(dashboardRes.status()).toBe(200);
  await expect(page.getByRole('heading', { name: 'Operations overview' })).toBeVisible();
  for (const name of ['Warehouse', 'Dispatch and delivery', 'Needs attention']) {
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  const queue = page.getByTestId('operations-attention-section');
  const firstDispatch = queue.getByRole('link', { name: /^Open SO-/ }).first();
  await expect(firstDispatch).toBeVisible();
  const dispatchHref = await firstDispatch.getAttribute('href');
  const dispatchId = new URL(dispatchHref, page.url()).searchParams.get('dispatch');
  const orderNumber = (await firstDispatch.getAttribute('aria-label')).slice('Open '.length);
  expect(dispatchId).toBeTruthy();
  const [detailResponse] = await Promise.all([
    apiResponse(page, `/dispatch-readiness/${dispatchId}`),
    firstDispatch.click(),
  ]);
  expect(detailResponse.status()).toBe(200);
  await expect(page.getByRole('heading', { name: `Order ${orderNumber}`, exact: true })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Operations overview' })).toBeVisible();
  await signOutPlatform(page);

  // 2. Sales without logistics.read or delivery.exception.read is denied via /access-denied.
  await signIn(page, { workspace, ...sales });
  await page.goto('/operations/overview');
  await expect(page).toHaveURL(/\/access-denied$/);
  await expect(page.getByTestId('platform-access-denied')).toBeVisible();
  await page.goto('/operations/exceptions');
  await expect(page).toHaveURL(/\/access-denied$/);
  await signOutPlatform(page);

  // 3. Company Owner / Tenant Administrator verifies governance routes, BOM role catalog, and empty Tenant B isolation.
  await signIn(page, { workspace, ...owner });
  await expect(page.getByRole('heading', { name: 'Active business context' })).toBeVisible();

  await Promise.all([
    apiResponse(page, '/roles'),
    page.goto('/organization/access'),
  ]);
  await expect(page.getByTestId('platform-tenant-memberships')).toBeVisible();

  const roles = await jsonFromAction(page, '/roles', () => page.goto('/organization/roles'));
  const bom = roles.find((role) => role.code.toLowerCase() === 'business_operations_manager');
  expect(bom?.permissions).toEqual(expect.arrayContaining(['delivery.exception.read', 'delivery.exception.coordinate']));
  const bomCard = page.locator('.role-card').filter({ has: page.getByRole('heading', { name: bom.name, exact: true }) });
  await expect(bomCard).toBeVisible();
  await bomCard.locator('summary').click();
  await expect(bomCard.getByText('Consultar incidencias de entrega', { exact: true })).toBeVisible();
  await expect(bomCard.getByText('Coordinar incidencias de entrega', { exact: true })).toBeVisible();

  await page.goto('/organization/warehouse-access');
  await expect(page.getByTestId('platform-warehouse-access-grants')).toBeVisible();
  // Live API returns 403 on GET /api/v1/warehouses when the admin membership lacks warehouse.read;
  // verify the UI renders either the warehouse selector or its explicit fail-closed error notice.
  await expect(page.getByTestId('platform-warehouse-access-grants')).toContainText(
    /ICISA-COLD-01|Warehouses or active workspace memberships could not be verified/,
  );

  // Switch to empty generic Tenant B and confirm zero clients / zero Tenant A leakage.
  await page.goto('/');
  const contextSelect = page.getByTestId('eligible-context-select');
  await expect(contextSelect).toBeVisible();
  const options = await contextSelect.locator('option:not([disabled])').evaluateAll((nodes) =>
    nodes.map((node) => ({ value: node.value, label: node.textContent ?? '' })),
  );
  if (fixture?.secondaryWorkspaceSlug) {
    const secondary = options.find((opt) => opt.label.includes(fixture.secondaryWorkspaceSlug));
    expect(secondary).toBeTruthy();
    await contextSelect.selectOption(secondary.value);
    const [selectRes, sessionRes] = await Promise.all([
      apiResponse(page, '/me/access-context-selections', 'POST'),
      apiResponse(page, '/session'),
      page.getByRole('button', { name: 'Use this context' }).click(),
    ]);
    expect(selectRes.status()).toBe(200);
    expect(sessionRes.status()).toBe(200);

    const [clientsRes] = await Promise.all([
      apiResponse(page, '/client-accounts'),
      page.goto('/clients'),
    ]);
    expect(clientsRes.status()).toBe(200);
    const clientsBody = await clientsRes.json();
    expect(clientsBody.total).toBe(0);
    await expect(page.getByText('0 client accounts')).toBeVisible();
  }
  await signOutPlatform(page);
});

test('previews editable Tenant Admin presets before applying changes to an existing Buyer session', async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = disposableFixture();
  const workspace = getPlatformWorkspaceSlug();
  const tenantAdmin = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'tenantAdministrator'));
  const adminContext = await browser.newContext();
  const buyerContext = await browser.newContext();
  try {
    const [admin, buyer] = await Promise.all([adminContext.newPage(), buyerContext.newPage()]);
    await buyer.goto(`${portalOrigin}/catalog`);
    await signIn(buyer, { workspace, ...getPortalBuyerCredentials(), portal: true });
    await expect(buyer.getByTestId('catalog-item-link').first()).toBeVisible();
    await admin.goto('/sign-in');
    await signIn(admin, { workspace, ...tenantAdmin });
    await admin.waitForURL((url) => url.pathname !== '/sign-in');
    await admin.goto('/organization/setup');
    await admin.getByRole('link', { name: 'Abrir Herramientas de Buyer' }).click();

    const path = '/settings/tools/buyer-catalog';
    const settingSwitch = admin.getByRole('switch', { name: 'Publicar catálogo para compradores' });
    const internalPreset = admin.getByRole('radio', { name: /Operación interna/ });
    const buyerPreset = admin.getByRole('radio', { name: /Catálogo para compradores/ });
    const impact = admin.locator('#catalog-impact');
    const save = admin.getByRole('button', { name: 'Guardar cambios' });
    let writes = 0;
    admin.on('request', (request) => {
      if (request.method() === 'PATCH' && new URL(request.url()).pathname === `/api/v1${path}`) writes++;
    });
    const adminToken = await apiToken(fixture.origin, workspace, tenantAdmin.identifier, tenantAdmin.password);
    const before = await apiJson(fixture.origin, `/api/v1${path}`, { token: adminToken });
    expect(before.body.enabled).toBe(true);
    await expect(settingSwitch).toBeChecked();
    await expect(buyerPreset).toBeChecked();

    await internalPreset.check();
    await expect(settingSwitch).not.toBeChecked();
    await settingSwitch.check();
    await expect(buyerPreset).toBeChecked();
    await expect(save).toBeDisabled();
    await internalPreset.check();
    await admin.getByRole('button', { name: 'Descartar cambios' }).click();
    await expect(buyerPreset).toBeChecked();
    await internalPreset.check();
    await expect(impact).toContainText('Retiro pendiente');
    await expect(impact).toContainText('conservan sus solicitudes y pedidos');
    await expect(admin.getByText('Disponible', { exact: true })).toBeVisible();
    const draftOnly = await apiJson(fixture.origin, `/api/v1${path}`, { token: adminToken });
    expect(draftOnly.body).toMatchObject({ enabled: true, version: before.body.version });
    expect(writes).toBe(0);

    const disabled = await jsonFromAction(admin, path, () => save.click(), 'PATCH');
    expect(disabled.enabled).toBe(false);
    await expect(admin.getByText('Desactivado', { exact: true })).toBeVisible();
    await expect(impact).not.toContainText('Retiro pendiente');
    await buyer.goto(`${portalOrigin}/orders`);
    await expect(buyer.getByRole('heading', { name: 'My orders', exact: true })).toBeVisible();
    await expect(buyer.getByRole('navigation', { name: 'Buyer navigation' })
      .getByRole('link', { name: 'Catalog', exact: true })).toHaveCount(0);

    await buyerPreset.check();
    await expect(impact).toContainText('Publicación pendiente');
    await expect(admin.getByText('Desactivado', { exact: true })).toBeVisible();
    expect(writes).toBe(1);
    const enabled = await jsonFromAction(admin, path, () => save.click(), 'PATCH');
    expect(enabled.enabled).toBe(true);
    await expect(admin.getByText('Disponible', { exact: true })).toBeVisible();
    await buyer.goto(`${portalOrigin}/catalog`);
    await expect(buyer.getByTestId('catalog-item-link').first()).toBeVisible();
  } finally {
    await Promise.all([adminContext.close(), buyerContext.close()]);
  }
});

for (const [permission, route, search, sibling] of [
  ['catalog.read', '/catalog', 'catalogo', 'WAREHOUSE-catalog.read'],
  ['client.credit.configuration.manage', '/credit-configuration', 'credito', 'BUSINESS_OPERATIONS_MANAGER-client.credit.configuration.manage'],
]) {
  test(`applies workspace role tools to existing Sales sessions for ${permission}`, async ({ browser }) => {
    test.setTimeout(90_000);
    const { origin } = disposableFixture();
    const workspace = getPlatformWorkspaceSlug();
    const credentials = key => getPlatformAccountCredentials(platformAccountDefinitions.find(row => row.key === key));
    const admin = await browser.newPage();
    const sales = await browser.newPage();
    const path = '/settings/tools/roles';
    const tool = admin.getByTestId('role-tool-SALES-' + permission);
    const confirm = admin.getByRole('button', { name: 'Confirmar cambio' });
    async function toggle(enabled) {
      await tool.click();
      const state = await jsonFromAction(admin, path, () => confirm.click(), 'PATCH');
      expect(state.tools).toContainEqual({ role: 'SALES', permission, enabled });
      await expect(tool).toBeChecked({ checked: enabled });
      await expect(admin.getByTestId('role-tool-' + sibling)).toBeChecked();
      return state.version;
    }
    const ta = credentials('tenantAdministrator');
    const token = await apiToken(origin, workspace, ta.identifier, ta.password);
    let revision;
    try {
      for (const [page, key] of [[admin, 'tenantAdministrator'], [sales, 'salesRepresentative']]) {
        await page.goto('/sign-in');
        await signIn(page, { workspace, ...credentials(key) });
        await page.waitForURL(url => url.pathname !== '/sign-in');
      }
      await admin.goto('/organization/tools');
      await admin.getByRole('searchbox', { name: 'Buscar herramienta' }).fill(search);
      await expect(tool).toBeChecked();
      await tool.click();
      await admin.getByRole('button', { name: 'Cancelar', exact: true }).click();
      await expect(tool).toBeChecked();
      await sales.goto(route);
      await expect(sales.locator(`a[href="${route}"]`).first()).toBeVisible();
      revision = await toggle(false);
      await sales.reload();
      await expect(sales).toHaveURL(/\/access-denied$/);
      await expect(sales.locator(`a[href="${route}"]`)).toHaveCount(0);
      await sales.goto('/sales/orders');
      await expect(sales.locator('a[href="/sales/orders"]').first()).toBeVisible();
      expect(await toggle(true)).toBe(revision + 1);
      revision = undefined;
      await sales.goto(route);
      await expect(sales.locator(`a[href="${route}"]`).first()).toBeVisible();
    } finally {
      await Promise.all([admin.close(), sales.close()]);
      if (revision !== undefined) {
        await apiJson(origin, '/api/v1' + path, { token, method: 'PATCH', etag: '"' + revision + '"',
          body: { role: 'SALES', permission, enabled: true } });
      }
    }
  });
}

test('role tools control PDF and CSV downloads without withdrawing the assigned order', async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = disposableFixture();
  const { origin, dispatch } = fixture;
  const workspace = getPlatformWorkspaceSlug();
  const account = key => getPlatformAccountCredentials(platformAccountDefinitions.find(row => row.key === key));
  const login = async key => {
    const { identifier, password } = account(key);
    return apiToken(origin, workspace, identifier, password);
  };
  const warehouse = await login('warehouseOperator');
  const { body: { salesOrderId } } = await apiJson(origin, '/api/v1/fulfillments/' + dispatch.fulfillmentId, { token: warehouse });
  expect(salesOrderId).toBeTruthy();
  const salesToken = await login('salesRepresentative');
  await ensureSalesAssignment({
    fixture, ownerToken: await login('companyOwner'), salesToken,
    accountPath: `/api/v1/client-accounts/${fixture.clientAccountId}`,
  });
  const token = await login('tenantAdministrator');
  const path = '/settings/tools/roles';
  const admin = await browser.newPage();
  const sales = await browser.newPage();
  const group = sales.getByRole('group', { name: 'Order summary' });
  const tool = admin.getByTestId('role-tool-SALES-order_export.read');
  let revision;
  async function change() {
    await tool.click();
    return jsonFromAction(admin, path, () => admin.getByRole('button', { name: 'Confirmar cambio' }).click(), 'PATCH');
  }
  async function download(format) {
    const button = group.getByRole('button', { name: 'Download ' + format.toUpperCase() });
    await expect(button).toBeEnabled();
    const [file] = await Promise.all([
      sales.waitForEvent('download', { timeout: 12000 }),
      sales.waitForResponse(response => new URL(response.url()).pathname.endsWith('/exports/summary.' + format))
        .then(response => expect(response.status()).toBe(200)),
      button.click(),
    ]);
    expect(file.suggestedFilename().endsWith('.' + format)).toBe(true);
    const bytes = readFileSync(await file.path());
    expect(bytes.length).toBeGreaterThan(10);
    if (format === 'pdf') expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
    await file.delete();
  }
  try {
    for (const [page, key] of [[admin, 'tenantAdministrator'], [sales, 'salesRepresentative']]) {
      await page.goto('/sign-in');
      await signIn(page, { workspace, ...account(key) });
      await page.waitForURL(url => url.pathname !== '/sign-in');
    }
    await admin.goto('/organization/tools');
    await expect(tool).toBeChecked();
    await expect(sales.getByRole('heading', { name: 'Active business context' })).toBeVisible();
    const [detail, events] = await Promise.all([
      apiResponse(sales, '/sales-orders/' + salesOrderId),
      apiResponse(sales, '/sales-orders/' + salesOrderId + '/events'),
      sales.goto('/sales/orders/' + salesOrderId),
    ]);
    expect(detail.status(), 'Assigned order').toBe(200);
    expect(events.status(), 'Assigned order history').toBe(200);
    await download('pdf');
    revision = (await change()).version;
    await expect(tool).not.toBeChecked();
    await sales.reload();
    await expect(sales.getByRole('navigation', { name: 'Order context' })).toBeVisible();
    await expect(group).toHaveCount(0);
    for (const ext of ['csv', 'pdf']) {
      await apiJson(origin, '/api/v1/sales-orders/' + salesOrderId + '/exports/summary.' + ext,
        { token: salesToken, expectedStatuses: [403] });
    }
    expect((await change()).version).toBe(revision + 1);
    revision = undefined;
    await sales.reload();
    await download('csv');
  } finally {
    await Promise.all([admin.close(), sales.close()]);
    if (revision !== undefined) {
      await apiJson(origin, '/api/v1' + path, { token, method: 'PATCH', etag: '"' + revision + '"',
        body: { role: 'SALES', permission: 'order_export.read', enabled: true } });
    }
  }
});

test('revokes cancellation on an open credit order and restores exposure only after authorized cancellation', async ({ page }) => {
  test.setTimeout(90_000);
  const fixture = disposableFixture();
  const { origin, clientAccountId } = fixture;
  const workspace = getPlatformWorkspaceSlug();
  const account = key => getPlatformAccountCredentials(platformAccountDefinitions.find(row => row.key === key));
  const login = ({ identifier, password }) => apiToken(origin, workspace, identifier, password);
  const owner = account('companyOwner');
  const sales = account('salesRepresentative');
  const ownerToken = await login(owner);
  const adminToken = await login(account('tenantAdministrator'));
  await configureOrderCredit({ fixture, workspace, sales, ownerToken, accountId: clientAccountId });
  const salesToken = await login(sales);
  const used = async () => (await apiJson(origin, '/api/v1/client-accounts/' + clientAccountId + '/credit-account?currency=PEN',
    { token: salesToken })).body.used;
  const before = await used();
  const order = await apiJson(origin, '/api/v1/direct-orders', {
    method: 'POST', token: salesToken, idempotencyKey: randomUUID(), expectedStatuses: [201],
    body: {
      clientAccountId, priority: 'NORMAL', requestedDeliveryDate: futureDeliveryDate(),
      deliveryProfileSnapshot: 'Credit cancellation test', paymentOption: 'CREDIT_LINE',
      lines: [{ catalogItemId: 'CAT-0002', quantity: 1, unit: 'UNIT' }],
    },
  });
  const committed = await used();
  expect(committed).toBeGreaterThan(before);
  await page.goto('/sign-in');
  await signIn(page, { workspace, ...owner });
  await page.waitForURL(url => url.pathname !== '/sign-in');
  await page.goto('/sales/orders/' + order.body.id);
  const cancel = page.getByRole('button', { name: 'Cancel order', exact: true });
  const confirm = page.getByRole('button', { name: 'Confirm cancellation' });
  await cancel.click();
  await expect(confirm).toBeVisible();
  const path = '/api/v1/settings/tools/roles';
  const tools = await apiJson(origin, path, { token: adminToken });
  const tool = { role: 'COMPANY_OWNER', permission: 'sales.order.cancel' };
  expect(tools.body.tools).toContainEqual({ ...tool, enabled: true });
  const update = (version, enabled) => apiJson(origin, path, {
    method: 'PATCH', token: adminToken, etag: '"' + version + '"', body: { ...tool, enabled },
  });
  const disabled = await update(tools.body.version, false);
  const endpoint = '/sales-orders/' + order.body.id + '/cancellations';
  try {
    const [denied] = await Promise.all([apiResponse(page, endpoint, 'POST'), confirm.click()]);
    expect(denied.status()).toBe(403);
    expect(await used()).toBe(committed);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Order history' })).toBeVisible();
    await expect(cancel).toHaveCount(0);
  } finally {
    await update(disabled.body.version, true);
  }
  await page.reload();
  await cancel.click();
  const attempts = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith(endpoint)) {
      attempts.push(request.headers()['idempotency-key']);
    }
  });
  // Lose both the command and its reconciliation read. Going online must not submit an order change.
  await page.context().setOffline(true);
  try {
    await confirm.click();
    await expect(page.getByText(/Refresh when connected to check the order/)).toBeVisible();
    await expect(cancel).toHaveCount(0);
    expect(await used()).toBe(committed);
  } finally {
    await page.context().setOffline(false);
  }
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(cancel).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect(attempts).toHaveLength(1);
  expect(await used()).toBe(committed);
  await cancel.click();
  const result = await jsonFromAction(page, endpoint, () => confirm.click(), 'POST');
  expect(attempts).toHaveLength(2);
  expect(Boolean(attempts[0]) && attempts[0] === attempts[1]).toBe(true);
  expect(result.status).toBe('CANCELLED');
  await expect(page.getByText('Order cancelled.', { exact: true })).toBeVisible();
  await expect(cancel).toHaveCount(0);
  expect(await used()).toBe(before);
});

test('receives a Driver refusal into HOLD and records warehouse dispositions', async ({ page }) => {
  test.setTimeout(180_000);
  const fixture = disposableFixture();
  const workspace = getPlatformWorkspaceSlug();
  const account = key => getPlatformAccountCredentials(platformAccountDefinitions.find(row => row.key === key));
  const owner = account('companyOwner');
  const sales = account('salesRepresentative');
  const warehouse = account('warehouseOperator');
  const dispatch = {
    identifier: fixture.credentials.NEXA_DEV_DISPATCH_EMAIL,
    password: fixture.credentials.NEXA_DEV_DISPATCH_PASSWORD,
  };
  const { origin } = fixture;
  const ownerToken = await ensureWarehouseGrantsForOperators(fixture, workspace, owner,
    [warehouse.identifier, dispatch.identifier]);
  const salesToken = await apiToken(origin, workspace, sales.identifier, sales.password);
  await ensureSalesAssignment({ fixture, ownerToken, salesToken, accountPath: '/api/v1/client-accounts/' + fixture.clientAccountId });
  const order = await prepareTwoUnitDispatchedOrder({
    fixture, workspace, sales, warehouse, dispatch, receivableOwnerToken: ownerToken,
  });
  const fixturePath = process.env.NEXA_WEB_DISPOSABLE_FIXTURE;
  const refusal = runFlutterDriverBuyerProbe({
    fixturePath, deliveryId: order.deliveryId, mode: 'refused',
    resultPath: join(dirname(fixturePath), `probe-refused-${order.deliveryId}.json`),
  });
  expect(refusal).toMatchObject({ deliveryId: order.deliveryId, deliveryStatus: 'FAILED', attemptId: expect.any(String) });

  const path = '/inventory/delivery-returns';
  const apiPath = '/api/v1' + path;
  const warehouseToken = await apiToken(origin, workspace, warehouse.identifier, warehouse.password);
  await apiJson(origin, apiPath, { token: salesToken, expectedStatuses: [403] });
  const queue = async () => (await apiJson(origin, apiPath, { token: warehouseToken })).body;
  const candidate = (await queue()).candidates.find(row => row.attemptId === refusal.attemptId);
  expect(candidate).toMatchObject({ orderNumber: order.orderNumber, maximumQuantity: 2 });
  expect(fixture.secondaryWorkspaceSlug).toBeTruthy();
  const otherTenantToken = await apiToken(origin, fixture.secondaryWorkspaceSlug, owner.identifier, owner.password);
  // This tenant's Company Owner has no Inventory grant. Both reads and commands must fail closed.
  await apiJson(origin, apiPath, { token: otherTenantToken, expectedStatuses: [403] });
  const allocation = await apiJson(origin, `/api/v1/fulfillments/${order.fulfillmentId}/physical-allocation`,
    { token: warehouseToken });
  const lotId = allocation.body.lines.find(row => row.physicalAllocationLineId === candidate.allocationLineId).lotId;
  const stock = async () => (await apiJson(origin, '/api/v1/inventory/lots/' + lotId, { token: warehouseToken })).body.onHand;
  const dispatchedStock = await stock();
  const receiveBody = {
    attemptId: candidate.attemptId, allocationLineId: candidate.allocationLineId, quantity: 1,
    reason: 'Segregated and inspected at receiving',
  };
  await apiJson(origin, apiPath, {
    token: otherTenantToken, method: 'POST', idempotencyKey: randomUUID(),
    body: receiveBody, expectedStatuses: [403, 404],
  });
  await apiJson(origin, apiPath, {
    token: warehouseToken, method: 'POST', idempotencyKey: randomUUID(),
    body: { ...receiveBody, quantity: 3 }, expectedStatuses: [409],
  });
  await page.goto('/sign-in');
  await signIn(page, { workspace, ...warehouse });
  await page.waitForURL(url => url.pathname !== '/sign-in');
  await page.goto(path);
  const receiver = page.getByRole('region', { name: 'Awaiting receipt' });
  const receipts = page.getByRole('region', { name: 'Return receipts' });
  const awaiting = receiver.locator('article').filter({ hasText: order.orderNumber });
  const received = receipts.locator('article').filter({ hasText: order.orderNumber });
  await awaiting.getByRole('button', { name: 'Open receipt' }).click();
  await awaiting.getByLabel('Returned quantity').fill('1');
  await awaiting.getByLabel('Receiving condition').fill(receiveBody.reason);
  const [holdResponse] = await Promise.all([
    apiResponse(page, path, 'POST'),
    awaiting.getByRole('button', { name: 'Receive into HOLD' }).click(),
  ]);
  expect(holdResponse.status()).toBe(201);
  const hold = await holdResponse.json();
  const receiptKey = (await holdResponse.request().allHeaders())['idempotency-key'];
  expect(hold).toMatchObject({ status: 'HOLD', quantity: 1, version: 0 });
  await expect(received).toContainText('HOLD');
  const repeatReceipt = await apiJson(origin, apiPath, {
    token: warehouseToken, method: 'POST', idempotencyKey: receiptKey, body: receiveBody, expectedStatuses: [201],
  });
  expect(repeatReceipt.body.id).toBe(hold.id);
  expect(await stock()).toBe(dispatchedStock);

  await received.getByRole('button', { name: 'Inspect receipt' }).click();
  await received.getByLabel('Decision').selectOption('WASTE');
  await received.getByLabel('Inspection notes').fill('Packaging damaged');
  const wastePath = `${path}/${hold.id}/dispositions`;
  const waste = await jsonFromAction(page, wastePath,
    () => received.getByRole('button', { name: 'Record disposition' }).click(), 'POST');
  expect(waste).toMatchObject({ id: hold.id, status: 'WASTED', version: 1 });
  await apiJson(origin, '/api/v1' + wastePath, {
    token: warehouseToken, method: 'POST', etag: '"0"', idempotencyKey: randomUUID(),
    body: { decision: 'RETURN_TO_SUPPLIER', reason: 'Already disposed' }, expectedStatuses: [412],
  });
  const second = await apiJson(origin, apiPath, {
    token: warehouseToken, method: 'POST', idempotencyKey: randomUUID(),
    body: { ...receiveBody, reason: 'Supplier pickup segregated' }, expectedStatuses: [201],
  });
  const returned = await apiJson(origin, apiPath + '/' + second.body.id + '/dispositions', {
    token: warehouseToken, method: 'POST', etag: second.etag, idempotencyKey: randomUUID(),
    body: { decision: 'RETURN_TO_SUPPLIER', reason: 'Supplier collected the remaining unit' },
  });
  expect(returned.body.status).toBe('RETURNED_TO_SUPPLIER');
  expect((await queue()).candidates.some(row => row.attemptId === refusal.attemptId)).toBe(false);
  expect(await stock()).toBe(dispatchedStock);
  await page.reload();
  await expect(received).toHaveCount(2);
});
