import { expect, test } from '@playwright/test';
import { disposableFixture, readSubmittedRequestId } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse, signIn } from '../../tooling/playwright/disposable-session.mjs';
import {
  getPlatformAccountCredentials,
  getPlatformWorkspaceSlug,
  getPortalBuyerCredentials,
  platformAccountDefinitions,
} from '../../tooling/playwright/local-environment.mjs';

function purchaseRequest(page, id) {
  return apiResponse(page, `/purchase-requests/${id}`).then(async (response) => {
    expect(response.status()).toBe(200);
    return response.json();
  });
}

test('opens the request submitted by Buyer Flutter in both Angular clients', async ({ page, browser }) => {
  test.setTimeout(60_000);
  const fixture = disposableFixture();
  const id = readSubmittedRequestId(fixture.requestIdPath);
  const workspace = getPlatformWorkspaceSlug();
  const sales = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'salesRepresentative'));

  await page.goto('/sign-in');
  await signIn(page, { workspace, ...sales });
  await expect(page.getByRole('heading', { name: 'Active business context' })).toBeVisible();
  await page.goto('/sales/purchase-requests');
  const inbox = page.getByTestId('platform-purchase-request-inbox');
  const refresh = inbox.getByRole('button', { name: 'Refresh', exact: true });
  await expect(refresh).toBeEnabled();
  const [refreshed] = await Promise.all([apiResponse(page, '/purchase-requests'), refresh.click()]);
  expect(refreshed.status()).toBe(200);
  const link = inbox.locator(`a[href="/sales/purchase-requests/${id}"]`);
  await expect(link).toBeVisible();
  const [request] = await Promise.all([purchaseRequest(page, id), link.click()]);
  expect(request).toMatchObject({ id, status: 'SUBMITTED' });
  await expect(page.getByTestId('platform-purchase-request-review')).toContainText('SUBMITTED');

  const buyer = await browser.newPage();
  try {
    const portal = process.env.NEXA_PORTAL_E2E_BASE_URL ?? 'http://localhost:4300';
    await buyer.goto(`${portal}/requests/${id}`);
    const [buyerSession, buyerAccount, portalRequest] = await Promise.all([
      apiResponse(buyer, '/session'),
      apiResponse(buyer, '/client-accounts/me'),
      purchaseRequest(buyer, id),
      signIn(buyer, { workspace, ...getPortalBuyerCredentials(), portal: true }),
    ]);
    expect(buyerSession.status(), 'Buyer session').toBe(200);
    expect(buyerAccount.status(), 'Buyer commercial relationship').toBe(200);
    await expect(buyer).toHaveURL(`${portal}/requests/${id}`);
    expect(portalRequest).toMatchObject({ id, code: request.code, status: 'SUBMITTED' });
    await expect(buyer.getByRole('heading', { name: request.code, exact: true })).toBeVisible();
  } finally {
    await buyer.close();
  }
});
