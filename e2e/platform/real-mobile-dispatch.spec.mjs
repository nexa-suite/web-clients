import { expect, test } from '@playwright/test';
import { disposableFixture } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse, signIn } from '../../tooling/playwright/disposable-session.mjs';
import {
  getPlatformAccountCredentials,
  getPlatformWorkspaceSlug,
  platformAccountDefinitions,
} from '../../tooling/playwright/local-environment.mjs';

test('Platform reloads the delivery put in transit by Operations Flutter', async ({ page }) => {
  test.setTimeout(60_000);
  const { deliveryId, fulfillmentId } = disposableFixture().dispatch;
  const logistics = getPlatformAccountCredentials(platformAccountDefinitions.find(({ key }) => key === 'apiLogisticsIdentity'));
  await page.goto('/sign-in');
  await signIn(page, { workspace: getPlatformWorkspaceSlug(), ...logistics });
  await expect(page.getByRole('heading', { name: 'Active business context' })).toBeVisible();
  await page.goto('/fulfillment-delivery');

  const preparation = page.locator('.dispatch-readiness').filter({ hasText: `Fulfillment ${fulfillmentId}` });
  await preparation.getByRole('button', { name: 'Inspect delivery', exact: true }).click();
  const detail = page.locator('.dispatch-detail').filter({ hasText: fulfillmentId });
  const refresh = detail.getByRole('button', { name: 'Refresh dispatch details', exact: true });
  await expect(refresh).toBeEnabled();

  const [readiness, delivery] = await Promise.all([
    apiResponse(page, `/dispatch-readiness/${fulfillmentId}`),
    apiResponse(page, `/deliveries/${deliveryId}`).then(async (response) => {
      expect(response.status()).toBe(200);
      return response.json();
    }),
    refresh.click(),
  ]);
  expect(readiness.status()).toBe(200);
  expect(delivery).toMatchObject({ id: deliveryId, fulfillmentId, status: 'IN_TRANSIT' });
  await expect(detail.getByText(deliveryId, { exact: true })).toBeVisible();
  await expect(detail.getByText(`IN_TRANSIT · v${delivery.version}`, { exact: true })).toBeVisible();
});
