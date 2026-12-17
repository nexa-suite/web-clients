import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { disposableFixture } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse, signIn } from '../../tooling/playwright/disposable-session.mjs';

const platform = 'http://127.0.0.1:8000';
const portal = 'http://127.0.0.1:4300';
const catalogItem = 'CAT-0002';
const products = '/catalog/products';
const promotions = '/catalog/promotions';

async function perform(page, path, action, method = 'GET', status = 200) {
  const responsePromise = apiResponse(page, path, method).then(async response => {
    const value = await response.json();
    if (response.status() !== status) {
      assert.fail(`${method} ${path} returned HTTP ${response.status()} (${value.code ?? 'unknown error'})`);
    }
    return { value, response };
  });
  const [result] = await Promise.all([responsePromise, action()]);
  return result;
}

test('Company Owner registers a product and publishes an offer that Buyer sees', { timeout: 120_000 }, async () => {
  const fixture = disposableFixture();
  assert.ok(fixture, 'Supply the private disposable API fixture used by the two web servers.');
  const { credentials } = fixture;
  const workspace = credentials.NEXA_DEV_WORKSPACE_SLUG;
  const unique = randomUUID().slice(0, 8);
  const browser = await chromium.launch();
  try {
    const buyer = await browser.newPage();
    buyer.setDefaultTimeout(15_000);
    const detailPath = `/catalog-items/${catalogItem}`;
    await buyer.goto(portal + '/catalog');
    await signIn(buyer, {
      workspace, portal: true,
      identifier: credentials.NEXA_DEV_BUYER_EMAIL, password: credentials.NEXA_DEV_BUYER_PASSWORD,
    });
    const { value: before } = await perform(buyer, detailPath, () => buyer.goto(portal + `/catalog/${catalogItem}`));
    assert.ok(before.effectivePrice?.amount > 0 && before.categoryName && before.brandName);
    assert.equal(before.appliedPromotions?.length ?? 0, 0);

    const owner = await browser.newPage();
    owner.setDefaultTimeout(15_000);
    await owner.goto(platform + '/sign-in');
    await signIn(owner, {
      workspace,
      identifier: credentials.NEXA_DEV_OWNER_EMAIL, password: credentials.NEXA_DEV_OWNER_PASSWORD,
    });
    await owner.waitForURL(url => url.pathname !== '/sign-in');
    await perform(owner, promotions, () => owner.goto(platform + '/catalog/manage'));
    await expect(owner.getByRole('heading', { name: 'Catalog management' })).toBeVisible();

    const itemId = `E2E-CATALOG-${unique}`;
    await owner.getByLabel('Catalog item ID', { exact: true }).fill(itemId);
    await owner.getByLabel('Product code', { exact: true }).fill(itemId);
    await owner.getByLabel('Product slug', { exact: true }).fill(itemId.toLowerCase());
    await owner.getByLabel('Product name', { exact: true }).fill('Catalog registration ' + unique);
    await owner.locator('select[name="productCategory"]').selectOption({ label: before.categoryName });
    await owner.locator('select[name="productBrand"]').selectOption({ label: before.brandName });
    await owner.getByLabel('Presentation', { exact: true }).fill('Pack');
    await owner.getByLabel('Unit of measure', { exact: true }).fill('UNIT');
    await owner.getByLabel('Product description', { exact: true }).fill('Disposable catalog registration');
    const { value: draft } = await perform(owner, products,
      () => owner.getByRole('button', { name: 'Register draft product' }).click(), 'POST', 201);
    assert.equal(draft.catalogItemId, itemId);
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.buyerVisible, false);
    await expect(owner.getByRole('list', { name: 'Registered products' })).toContainText(itemId);

    const promotionName = 'Category offer ' + unique;
    await owner.getByLabel('Promotion slug', { exact: true }).fill('category-offer-' + unique);
    await owner.getByLabel('Promotion name', { exact: true }).fill(promotionName);
    await owner.locator('select[name="promotionCategory"]').selectOption(draft.categoryId);
    await owner.getByLabel('Discount (%)', { exact: true }).fill('10');
    const { value: promotion } = await perform(owner, promotions,
      () => owner.getByRole('button', { name: 'Create draft promotion' }).click(), 'POST', 201);
    assert.equal(promotion.status, 'DRAFT');

    await buyer.bringToFront();
    const { value: whileDraft } = await perform(buyer, detailPath, () => buyer.reload());
    assert.equal(whileDraft.effectivePrice.amount, before.effectivePrice.amount);
    assert.ok(!whileDraft.appliedPromotions.some(item => item.id === promotion.id));

    await owner.bringToFront();
    const row = owner.getByRole('row').filter({ hasText: promotionName });
    const { value: active, response } = await perform(owner, promotions + '/' + promotion.id + '/activations',
      () => row.getByRole('button', { name: 'Activate', exact: true }).click(), 'POST');
    assert.equal(active.status, 'ACTIVE');
    assert.equal(response.request().headers()['if-match'], `"${promotion.version}"`);
    try {
      await buyer.bringToFront();
      const { value: published } = await perform(buyer, detailPath, () => buyer.reload());
      assert.deepEqual(published.appliedPromotions.map(item => item.id), [promotion.id]);
      assert.ok(published.effectivePrice.amount < before.effectivePrice.amount);
      await expect(buyer.getByRole('list', { name: 'Applied promotions' })).toContainText(promotionName);
    } finally {
      await owner.bringToFront();
      const [paused] = await Promise.all([
        apiResponse(owner, promotions + '/' + promotion.id + '/pauses', 'POST'),
        row.getByRole('button', { name: 'Pause', exact: true }).click(),
      ]);
      assert.equal(paused.status(), 200);
      await expect(row.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
    }
    const { value: after } = await perform(buyer, detailPath, () => buyer.reload());
    assert.equal(after.effectivePrice.amount, before.effectivePrice.amount);
    assert.ok(!after.appliedPromotions.some(item => item.id === promotion.id));
  } finally {
    await browser.close();
  }
});
