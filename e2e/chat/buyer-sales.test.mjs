import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { disposableFixture } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse, signIn } from '../../tooling/playwright/disposable-session.mjs';
import { ensureSalesAssignment } from './disposable-assignment.mjs';

const platformOrigin = 'http://127.0.0.1:8000';
const portalOrigin = 'http://127.0.0.1:4300';
const buyerMessages = '/buyer/messages';

async function jsonResponse(page, path, action, method = 'GET', status = 200) {
  const incoming = apiResponse(page, path, method)
    .then(async (response) => ({ status: response.status(), body: await response.json() }))
    .catch((cause) => {
      throw new Error(`No response for ${method} ${path}`, { cause });
    });
  const [result] = await Promise.all([incoming, action()]);
  assert.equal(result.status, status, `${method} ${path}`);
  return result.body;
}

function messageRow(conversation, body) {
  return conversation.getByRole('listitem').filter({ hasText: body });
}

async function readRemainingHistory(page, path, loadMore, firstPage) {
  const messages = [...firstPage.items];
  let currentPage = firstPage;
  while (currentPage.hasMore) {
    const previousCursor = currentPage.nextAfterMessageId;
    currentPage = await jsonResponse(page, path, () => loadMore.click());
    assert.notEqual(currentPage.nextAfterMessageId, previousCursor, 'History cursor must advance');
    messages.push(...currentPage.items);
  }
  return messages;
}

test('Buyer Portal and Platform Sales exchange messages over the disposable API', { timeout: 120_000 }, async () => {
  const fixture = disposableFixture();
  assert.ok(fixture, 'Set NEXA_WEB_DISPOSABLE_FIXTURE to the owner-private fixture file.');
  const { credentials } = fixture;
  const workspace = credentials.NEXA_DEV_WORKSPACE_SLUG;
  const runId = randomUUID();
  const buyerBody = `Buyer delivery question ${runId}`;
  const salesBody = `Sales delivery reply ${runId}`;
  const account = await ensureSalesAssignment(fixture);
  const browser = await chromium.launch();

  try {
    const buyer = await browser.newPage();
    buyer.setDefaultTimeout(15_000);
    await buyer.goto(portalOrigin + '/catalog');
    await signIn(buyer, {
      workspace,
      identifier: credentials.NEXA_DEV_BUYER_EMAIL,
      password: credentials.NEXA_DEV_BUYER_PASSWORD,
      portal: true,
    });
    const buyerNavigation = buyer.getByRole('navigation', { name: 'Buyer navigation' });
    const firstBuyerPage = await jsonResponse(buyer, buyerMessages, () =>
      buyerNavigation.getByRole('link', { name: 'Messages', exact: true }).click(),
    );
    const buyerThread = buyer.getByRole('region', { name: 'Messages with Sales' });
    const buyerLoadMore = buyerThread.getByRole('button', { name: 'Load more messages', exact: true });
    await readRemainingHistory(buyer, buyerMessages, buyerLoadMore, firstBuyerPage);
    const buyerSend = buyerThread.getByRole('button', { name: 'Send message', exact: true });
    await expect(buyerSend).toBeDisabled();

    const sales = await browser.newPage();
    sales.setDefaultTimeout(15_000);
    await sales.goto(platformOrigin + '/sign-in');
    await signIn(sales, {
      workspace,
      identifier: credentials.NEXA_DEV_SALES_EMAIL,
      password: credentials.NEXA_DEV_SALES_PASSWORD,
    });
    const salesNavigation = sales.getByRole('navigation', { name: 'Platform navigation' });
    await jsonResponse(sales, '/client-accounts', () =>
      salesNavigation.getByRole('link', { name: 'Client accounts', exact: true }).click(),
    );
    const accountRow = sales.getByRole('row').filter({
      has: sales.getByRole('cell', { name: account.code, exact: true }),
    });
    const salesMessages = `/client-accounts/${account.id}/messages`;
    const firstSalesPage = await jsonResponse(sales, salesMessages, () =>
      accountRow.getByRole('button', { name: 'Open', exact: true }).click(),
    );
    const salesThread = sales.getByRole('region', { name: 'Conversación con Buyer' });
    const salesLoadMore = salesThread.getByRole('button', { name: 'Cargar más mensajes', exact: true });
    await readRemainingHistory(sales, salesMessages, salesLoadMore, firstSalesPage);

    await buyer.bringToFront();
    await buyerThread.getByLabel('Message to Sales').fill(buyerBody);
    await expect(buyerSend).toBeEnabled();
    const question = await jsonResponse(buyer, buyerMessages, () => buyerSend.click(), 'POST', 201);
    assert.equal(question.clientAccountId, account.id);
    assert.equal(question.senderKind, 'BUYER');
    assert.equal(question.body, buyerBody);
    await expect(messageRow(buyerThread, buyerBody).getByText('You', { exact: true })).toBeVisible();

    await sales.bringToFront();
    await expect(messageRow(salesThread, buyerBody).getByText('Buyer', { exact: true }))
      .toBeVisible({ timeout: 25_000 });
    const salesSend = salesThread.getByRole('button', { name: 'Enviar mensaje', exact: true });
    await expect(salesSend).toBeDisabled();
    await salesThread.getByLabel('Destinatario').selectOption(question.buyerMembershipId);
    await salesThread.getByLabel('Mensaje', { exact: true }).fill(salesBody);
    await expect(salesSend).toBeEnabled();
    const reply = await jsonResponse(sales, salesMessages, () => salesSend.click(), 'POST', 201);
    assert.equal(reply.clientAccountId, account.id);
    assert.equal(reply.buyerMembershipId, question.buyerMembershipId);
    assert.equal(reply.senderKind, 'SALES');
    assert.equal(reply.body, salesBody);
    await expect(messageRow(salesThread, salesBody).getByText('Ventas', { exact: true })).toBeVisible();

    await buyer.bringToFront();
    await expect(messageRow(buyerThread, salesBody).getByText('Sales', { exact: true }))
      .toBeVisible({ timeout: 25_000 });
    const reloaded = await jsonResponse(buyer, buyerMessages, () => buyer.reload());
    const history = await readRemainingHistory(buyer, buyerMessages, buyerLoadMore, reloaded);
    const exchangedIds = history
      .filter(({ id }) => id === question.id || id === reply.id)
      .map(({ id }) => id);
    assert.deepEqual(exchangedIds, [question.id, reply.id]);
    await expect(messageRow(buyerThread, buyerBody)).toHaveCount(1);
    await expect(messageRow(buyerThread, salesBody)).toHaveCount(1);
  } finally {
    await browser.close();
  }
});

test('Chat preserves scoped drafts across reload, recovers failed sends with idempotency, and surfaces jump-to-latest without scrolling history', { timeout: 120_000 }, async () => {
  const fixture = disposableFixture();
  assert.ok(fixture, 'Set NEXA_WEB_DISPOSABLE_FIXTURE to the owner-private fixture file.');
  const { credentials } = fixture;
  const workspace = credentials.NEXA_DEV_WORKSPACE_SLUG;
  const runId = randomUUID();
  const persistedBody = `Persisted failure recovery ${runId}`;
  const salesFollowUp = `Sales unread jump test ${runId}`;
  const account = await ensureSalesAssignment(fixture);
  const browser = await chromium.launch();

  try {
    const buyerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const isolatedBuyerContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const salesContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });

    const buyer = await buyerContext.newPage();
    buyer.setDefaultTimeout(15_000);
    await buyer.goto(portalOrigin + '/catalog');
    await signIn(buyer, {
      workspace,
      identifier: credentials.NEXA_DEV_BUYER_EMAIL,
      password: credentials.NEXA_DEV_BUYER_PASSWORD,
      portal: true,
    });
    const buyerNavigation = buyer.getByRole('navigation', { name: 'Buyer navigation' });
    await jsonResponse(buyer, buyerMessages, () =>
      buyerNavigation.getByRole('link', { name: 'Messages', exact: true }).click(),
    );
    await buyer.setViewportSize({ width: 390, height: 640 });

    const buyerThread = buyer.getByRole('region', { name: 'Messages with Sales' });
    const input = buyerThread.getByLabel('Message to Sales');
    await input.fill(persistedBody);

    // Mobile back-navigation via .buyer-dock -> Catalog -> More -> Messages keeps scoped draft intact.
    await buyer.locator('.buyer-dock a[href="/catalog"]').click();
    await expect(buyer).toHaveURL(/\/catalog$/);
    await buyer.locator('.buyer-dock button').filter({ hasText: 'Más' }).click();
    const moreMessagesLink = buyer.locator('#buyer-more a[href="/messages"]');
    await expect(moreMessagesLink).toBeVisible();
    await jsonResponse(buyer, buyerMessages, () => moreMessagesLink.click());
    await expect(input).toHaveValue(persistedBody);

    // Reload keeps scoped draft intact; separate isolated buyer context does NOT see it.
    await jsonResponse(buyer, buyerMessages, () => buyer.reload());
    await expect(input).toHaveValue(persistedBody);
    const hasScopedKey = await buyer.evaluate(() =>
      Object.keys(window.sessionStorage).some((key) => key.startsWith('nexa:buyer:chat-draft:')),
    );
    assert.equal(hasScopedKey, true, 'Buyer draft key must be scoped under nexa:buyer:chat-draft:');

    const isolatedPage = await isolatedBuyerContext.newPage();
    isolatedPage.setDefaultTimeout(15_000);
    await isolatedPage.goto(portalOrigin + '/catalog');
    await signIn(isolatedPage, {
      workspace,
      identifier: credentials.NEXA_DEV_BUYER_EMAIL,
      password: credentials.NEXA_DEV_BUYER_PASSWORD,
      portal: true,
    });
    const isoKeys = await isolatedPage.evaluate(() =>
      Object.keys(window.sessionStorage).filter((key) => key.startsWith('nexa:buyer:chat-draft:')),
    );
    assert.equal(isoKeys.length, 0, 'Fresh account/browser context must not inherit another session draft');
    await isolatedBuyerContext.close();

    // Abort first send and confirm exact Idempotency-Key is preserved across reload and retry.
    const seenKeys = [];
    let abortFirst = true;
    await buyer.route('**/api/v1/buyer/messages', async (route) => {
      if (route.request().method() !== 'POST') {
        await route.continue();
        return;
      }
      const key = route.request().headers()['idempotency-key'];
      seenKeys.push(key);
      if (abortFirst) {
        abortFirst = false;
        await route.abort('failed');
        return;
      }
      await route.continue();
    });

    await buyerThread.getByRole('button', { name: 'Send message', exact: true }).click();
    const retryButton = buyerThread.getByRole('button', { name: 'Retry send', exact: true });
    await expect(retryButton).toBeVisible();
    await expect(input).toHaveAttribute('readonly', '');

    await jsonResponse(buyer, buyerMessages, () => buyer.reload());
    await expect(retryButton).toBeVisible();
    await expect(input).toHaveValue(persistedBody);

    const recovered = await jsonResponse(buyer, buyerMessages, () => retryButton.click(), 'POST', 201);
    assert.equal(seenKeys.length, 2);
    assert.ok(seenKeys[0]);
    assert.equal(seenKeys[1], seenKeys[0], 'Retry after failure and reload must reuse exact Idempotency-Key');
    await expect(input).toHaveValue('');
    await expect(messageRow(buyerThread, persistedBody)).toHaveCount(1);

    // Open Sales on client account, seed enough history if needed, verify buyer identity chip & jump-to-latest without scroll hijack.
    const sales = await salesContext.newPage();
    sales.setDefaultTimeout(15_000);
    await sales.goto(platformOrigin + '/sign-in');
    await signIn(sales, {
      workspace,
      identifier: credentials.NEXA_DEV_SALES_EMAIL,
      password: credentials.NEXA_DEV_SALES_PASSWORD,
    });
    const salesNavigation = sales.getByRole('navigation', { name: 'Platform navigation' });
    await jsonResponse(sales, '/client-accounts', () =>
      salesNavigation.getByRole('link', { name: 'Client accounts', exact: true }).click(),
    );
    const accountRow = sales.getByRole('row').filter({
      has: sales.getByRole('cell', { name: account.code, exact: true }),
    });
    const salesMessages = `/client-accounts/${account.id}/messages`;
    await jsonResponse(sales, salesMessages, () =>
      accountRow.getByRole('button', { name: 'Open', exact: true }).click(),
    );
    const salesThread = sales.getByRole('region', { name: 'Conversación con Buyer' });
    await expect(messageRow(salesThread, persistedBody).getByText('Buyer', { exact: true }))
      .toBeVisible({ timeout: 25_000 });
    await expect(messageRow(salesThread, persistedBody).locator('.message-buyer-tag')).toBeVisible();

    await salesThread.getByLabel('Destinatario').selectOption(recovered.buyerMembershipId);
    const salesInput = salesThread.getByLabel('Mensaje', { exact: true });
    for (let i = 1; i <= 4; i += 1) {
      await salesInput.fill(`Seed line ${i} ${runId}`);
      const [seeded] = await Promise.all([
        apiResponse(sales, salesMessages, 'POST'),
        salesThread.getByRole('button', { name: 'Enviar mensaje', exact: true }).click(),
      ]);
      assert.equal(seeded.status(), 201);
    }

    const [buyerRefreshed] = await Promise.all([
      apiResponse(buyer, buyerMessages),
      buyerThread.getByRole('button', { name: 'Refresh messages', exact: true }).click(),
    ]);
    assert.equal(buyerRefreshed.status(), 200);
    await expect(messageRow(buyerThread, `Seed line 4 ${runId}`)).toBeVisible();
    await buyer.waitForTimeout(100);
    const viewport = buyer.locator('.message-viewport');
    const scrollable = await viewport.evaluate((node) => {
      node.scrollTop = 0;
      node.dispatchEvent(new Event('scroll'));
      return node.scrollHeight > node.clientHeight + 48;
    });
    if (scrollable) {
      assert.equal(await viewport.evaluate((node) => node.scrollTop), 0);
    }

    await salesInput.fill(salesFollowUp);
    const [followUpRes] = await Promise.all([
      apiResponse(sales, salesMessages, 'POST'),
      salesThread.getByRole('button', { name: 'Enviar mensaje', exact: true }).click(),
    ]);
    assert.equal(followUpRes.status(), 201);
    await expect(salesThread.getByText('Último mensaje confirmado')).toBeVisible();

    if (scrollable) {
      const [afterIncoming] = await Promise.all([
        apiResponse(buyer, buyerMessages),
        buyerThread.getByRole('button', { name: 'Refresh messages', exact: true }).click(),
      ]);
      assert.equal(afterIncoming.status(), 200);
      const jumpButton = buyerThread.getByRole('button', { name: /Jump to latest message/i });
      await expect(jumpButton).toBeVisible();
      const scrollTopAfterIncoming = await viewport.evaluate((node) => node.scrollTop);
      assert.equal(scrollTopAfterIncoming, 0, 'Incoming message must not move scroll position while reading history');
      await jumpButton.click();
      await expect(jumpButton).toHaveCount(0);
    }
    await expect(messageRow(buyerThread, salesFollowUp)).toBeVisible({ timeout: 25_000 });
  } finally {
    await browser.close();
  }
});
