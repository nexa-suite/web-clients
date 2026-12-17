import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { disposableFixture } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse, signIn } from '../../tooling/playwright/disposable-session.mjs';

const platform = 'http://127.0.0.1:8000';
const portal = 'http://127.0.0.1:4300';

async function request(fixture, path, { actor, surface = 'PLATFORM', method = 'GET', headers, body } = {}) {
  const response = await fetch(fixture.origin + '/api/v1' + path, {
    method,
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      'X-Nexa-Client': 'NATIVE',
      'X-Nexa-Surface': surface,
      ...(actor ? { Authorization: 'Bearer ' + actor } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return response;
}

async function data(response, status, label) {
  const body = await response.json();
  assert.equal(response.status, status, label + ' (' + (body.code ?? 'no problem code') + ')');
  return body;
}

async function apiSignIn(fixture, actor, surface = 'PLATFORM') {
  const login = await request(fixture, '/authentication/sign-in', {
    method: 'POST',
    surface,
    body: { identifier: actor.identifier, password: actor.password, workspaceSlug: actor.workspace, surface },
  });
  return (await data(login, 200, 'Sign in to disposable fixture')).accessToken;
}

function idempotency() {
  return { 'Idempotency-Key': randomUUID() };
}

const limaDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/Lima', year: 'numeric', month: '2-digit', day: '2-digit',
});
const buyerDueDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Lima', year: 'numeric', month: 'short', day: 'numeric',
});

test('Sales posts a credit sale, Buyer reports a transfer and sees the confirmed credit balance', { timeout: 120_000 }, async () => {
  const fixture = disposableFixture();
  assert.ok(fixture, 'Point both local web servers at the same private disposable fixture.');
  const { credentials: env } = fixture;
  const workspace = env.NEXA_DEV_WORKSPACE_SLUG;
  const owner = { workspace, identifier: env.NEXA_DEV_OWNER_EMAIL, password: env.NEXA_DEV_OWNER_PASSWORD };
  const sales = { workspace, identifier: env.NEXA_DEV_SALES_EMAIL, password: env.NEXA_DEV_SALES_PASSWORD };
  const buyer = { workspace, identifier: env.NEXA_DEV_BUYER_EMAIL, password: env.NEXA_DEV_BUYER_PASSWORD };

  const [ownerToken, salesToken, buyerToken] = await Promise.all([
    apiSignIn(fixture, owner),
    apiSignIn(fixture, sales),
    apiSignIn(fixture, buyer, 'PORTAL'),
  ]);
  const buyerScope = { actor: buyerToken, surface: 'PORTAL' };
  const exposure = '/client-accounts/me/credit-exposure?currency=PEN';
  const buyerAccount = await data(await request(fixture, '/client-accounts/me', buyerScope), 200, 'Read own account');
  const salesSession = await data(await request(fixture, '/session', { actor: salesToken }), 200, 'Read Sales session');
  const accountPath = '/client-accounts/' + buyerAccount.id;
  const account = await request(fixture, accountPath, { actor: ownerToken });
  const accountDetails = await data(account, 200, 'Read account version');
  const assigned = await request(fixture, accountPath + '/sales-owner', {
    actor: ownerToken,
    method: 'PUT',
    headers: { 'If-Match': account.headers.get('ETag') ?? '"' + accountDetails.version + '"' },
    body: { membershipId: salesSession.membership.membershipId },
  });
  await data(assigned, 200, 'Assign Buyer account to Sales');

  const terms = await request(fixture, accountPath, {
    actor: ownerToken, method: 'PATCH',
    headers: { 'If-Match': assigned.headers.get('ETag') },
    body: { paymentCondition: 'CREDIT_15' },
  });
  await data(terms, 200, 'Set customer credit terms to 15 days');

  const creditPath = accountPath + '/credit-account';
  const credit = await request(fixture, creditPath + '?currency=PEN', { actor: salesToken });
  const configuration = await data(credit, 200, 'Read assigned account credit');
  const etag = credit.headers.get('ETag');
  const configured = await data(await request(fixture, creditPath, {
    actor: salesToken,
    method: 'PUT',
    headers: { ...idempotency(), ...(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' }) },
    body: { currency: 'PEN', creditLimit: Math.max(configuration.used ?? 0, configuration.creditLimit ?? 0, 50_000) + 5000, active: true },
  }), etag ? 200 : 201, 'Configure assigned account credit');

  const beforeSale = await data(await request(fixture, exposure, buyerScope), 200, 'Read credit before sale');
  assert.equal(beforeSale.creditLimit, configured.creditLimit);
  const order = await data(await request(fixture, '/direct-orders', {
    actor: salesToken,
    method: 'POST',
    headers: idempotency(),
    body: {
      clientAccountId: buyerAccount.id,
      priority: 'NORMAL',
      requestedDeliveryDate: '2099-12-31',
      deliveryProfileSnapshot: 'Disposable bank collection journey',
      paymentOption: 'CREDIT_LINE',
      lines: [{ catalogItemId: 'CAT-0002', quantity: 1, unit: 'UNIT' }],
    },
  }), 201, 'Create credit sale');
  assert.equal(order.status, 'CONFIRMED');
  const receivables = await data(await request(fixture, '/receivables', buyerScope), 200, 'Read receivables');
  const debt = receivables.items.find(item => item.subjectId === order.id);
  assert.ok(debt?.remaining > 0, 'Confirmed credit sale posts a payable receivable');
  const duePath = '/receivables/' + debt.id;
  const expectedDue = new Date(limaDate.format(new Date(order.confirmedAt)) + 'T00:00:00Z');
  expectedDue.setUTCDate(expectedDue.getUTCDate() + 15);
  assert.equal(limaDate.format(new Date(debt.dueAt)), expectedDue.toISOString().slice(0, 10));

  await data(await request(fixture, accountPath, {
    actor: ownerToken, method: 'PATCH',
    headers: { 'If-Match': terms.headers.get('ETag') },
    body: { paymentCondition: accountDetails.paymentCondition },
  }), 200, 'Restore customer terms');
  const existingDebt = await data(await request(fixture, duePath, buyerScope), 200, 'Read original due date');
  assert.equal(existingDebt.dueAt, debt.dueAt);

  const afterSale = await data(await request(fixture, exposure, buyerScope), 200, 'Read credit after sale');
  assert.ok(afterSale.availableCredit < beforeSale.availableCredit);

  const browser = await chromium.launch();
  const reference = 'E2E-TRANSFER-' + randomUUID();
  try {
    const buyerPage = await browser.newPage({ timezoneId: 'Asia/Tokyo' });
    await buyerPage.goto(portal + '/access');
    await signIn(buyerPage, { ...buyer, portal: true });
    await buyerPage.goto(portal + '/wallet');
    const debtTitle = buyerPage.getByRole('heading', { name: debt.number, exact: true });
    await expect(debtTitle.locator('..')).toContainText(buyerDueDate.format(new Date(debt.dueAt)));
    await buyerPage.getByRole('button', { name: 'Report bank transfer for ' + debt.number }).click();
    await buyerPage.getByLabel('Transfer reference').fill(reference);
    const [report] = await Promise.all([
      apiResponse(buyerPage, duePath + '/bank-transfer-payments', 'POST'),
      buyerPage.getByRole('button', { name: 'Report transfer', exact: true }).click(),
    ]);
    assert.equal(report.status(), 201);
    const payment = await report.json();
    assert.equal(payment.status, 'PROCESSING');
    await expect(buyerPage.getByRole('status').filter({ hasText: 'Pending review' })).toBeVisible();
    const pendingDebt = await data(await request(fixture, duePath, buyerScope), 200, 'Read pending receivable');
    assert.equal(pendingDebt.remaining, debt.remaining);
    const approvalPath = '/payments/' + payment.id + '/bank-transfer/approve';
    const unauthorized = await request(fixture, approvalPath, {
      actor: salesToken, method: 'POST', headers: idempotency(),
    });
    assert.equal(unauthorized.status, 403, 'Sales credit access does not grant reconciliation');

    const ownerPage = await browser.newPage();
    await ownerPage.goto(platform + '/sign-in');
    await signIn(ownerPage, owner);
    await ownerPage.waitForURL(url => url.pathname !== '/sign-in');
    await ownerPage.goto(platform + '/bank-transfers');
    const review = ownerPage.getByRole('article').filter({ hasText: reference });
    await review.getByRole('button', { name: 'Review approval', exact: true }).click();
    const [approval] = await Promise.all([
      apiResponse(ownerPage, approvalPath, 'POST'),
      review.getByRole('button', { name: 'Confirm transfer', exact: true }).click(),
    ]);
    assert.equal(approval.status(), 200);
    await expect(review).toHaveCount(0);
    await buyerPage.bringToFront();
    await expect(buyerPage.getByRole('status').filter({ hasText: 'Transfer confirmed.' })).toBeVisible({ timeout: 20_000 });
    await expect(buyerPage.getByRole('heading', { name: 'Payment history', exact: true })).toBeVisible();

    const settled = await data(await request(fixture, duePath, buyerScope), 200, 'Read reconciled receivable');
    assert.equal(settled.remaining, 0);
    assert.equal(settled.amountPaid, debt.amount);
    const restored = await data(await request(fixture, exposure, buyerScope), 200, 'Read restored credit');
    assert.equal(restored.availableCredit, beforeSale.availableCredit);
    const replay = await data(await request(fixture, duePath + '/bank-transfer-payments', {
      ...buyerScope,
      method: 'POST',
      headers: { 'Idempotency-Key': report.request().headers()['idempotency-key'] },
      body: { reference, proofEvidenceId: null },
    }), 201, 'Retry original report after confirmation');
    assert.equal(replay.id, payment.id);
    assert.equal(replay.status, 'SUCCEEDED');
    const history = await data(await request(fixture, duePath + '/payments', buyerScope), 200, 'Read settled payment history');
    assert.deepEqual(history.items.map(item => item.id), [payment.id]);
  } finally {
    await browser.close();
  }
});
