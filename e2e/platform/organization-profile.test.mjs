import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { disposableFixture } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse, signIn } from '../../tooling/playwright/disposable-session.mjs';

test('Company Owner brand is visible in its own workspace for staff and Buyer', { timeout: 90000 }, async () => {
  const fixture = disposableFixture();
  assert.ok(fixture, 'Start a disposable API and point both local web apps to it.');
  const { credentials } = fixture;
  const browser = await chromium.launch();
  const brandName = 'ICISA prueba ' + crypto.randomUUID().slice(0, 8);
  let owner;
  let recorded;
  let profileChanged = false;
  try {
    owner = await browser.newPage();
    await owner.goto('http://127.0.0.1:8000/sign-in');
    await signIn(owner, {
      workspace: credentials.NEXA_DEV_WORKSPACE_SLUG,
      identifier: credentials.NEXA_DEV_OWNER_EMAIL,
      password: credentials.NEXA_DEV_OWNER_PASSWORD,
    });
    await owner.waitForURL(url => url.pathname !== '/sign-in');
    const profilePath = '/organization';
    await owner.goto('http://127.0.0.1:8000/organization/profile');
    const commercialName = owner.getByLabel('Nombre comercial');
    const legalName = owner.getByLabel('Razón social');
    await expect(commercialName).not.toHaveValue('');
    const originalLogo = owner.getByRole('img', { name: 'Logo de la empresa' });
    const logoSrc = await originalLogo.count() ? await originalLogo.getAttribute('src') : null;
    recorded = {
      displayName: await commercialName.inputValue(),
      legalName: await legalName.inputValue(),
      logoPngBase64: logoSrc?.startsWith('data:image/png;base64,') ? logoSrc.split(',')[1] : null,
    };
    await owner.getByLabel('Nombre comercial').fill(brandName);
    await owner.getByLabel('Razón social').fill('Organización sintética ICISA');
    // Browser-produced PNG keeps the test independent of application assets.
    const base64 = await owner.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 20;
      const drawing = canvas.getContext('2d');
      drawing.fillStyle = '#2357bd';
      drawing.fillRect(0, 0, 20, 20);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    await owner.getByLabel('Logo de la empresa', { exact: true }).setInputFiles({
      name: 'synthetic-logo.png', mimeType: 'image/png', buffer: Buffer.from(base64, 'base64'),
    });
    await expect(owner.getByRole('img', { name: 'Logo de la empresa' })).toBeVisible();
    const [saved] = await Promise.all([
      apiResponse(owner, profilePath, 'PATCH'),
      owner.getByRole('button', { name: 'Guardar cambios' }).click(),
    ]);
    assert.equal(saved.status(), 200);
    profileChanged = true;
    await expect(owner.getByTestId('platform-sidebar').getByText(brandName)).toBeVisible();

    const buyer = await browser.newPage();
    await buyer.goto('http://127.0.0.1:4300/access');
    await signIn(buyer, {
      workspace: credentials.NEXA_DEV_WORKSPACE_SLUG,
      identifier: credentials.NEXA_DEV_BUYER_EMAIL,
      password: credentials.NEXA_DEV_BUYER_PASSWORD,
      portal: true,
    });
    const switchWorkspace = buyer.getByRole('link', { name: 'Switch workspace' });
    await expect(switchWorkspace).toContainText(brandName);
    await expect(switchWorkspace.locator('img')).toHaveJSProperty('complete', true);
    await expect(switchWorkspace.locator('img')).toHaveJSProperty('naturalWidth', 20);
    await expect(buyer.getByText('Organización sintética ICISA')).toHaveCount(0);

    assert.ok(fixture.secondaryWorkspaceSlug, 'A second workspace is required to check tenant isolation.');
    const second = await browser.newPage();
    await second.goto('http://127.0.0.1:8000/sign-in');
    await signIn(second, {
      workspace: fixture.secondaryWorkspaceSlug,
      identifier: credentials.NEXA_DEV_OWNER_EMAIL,
      password: credentials.NEXA_DEV_OWNER_PASSWORD,
    });
    await expect(second.getByTestId('platform-sidebar').getByText('Disposable second Tenant', { exact: true })).toBeVisible();
    await expect(second.getByTestId('platform-sidebar').getByText(brandName, { exact: true })).toHaveCount(0);
  } finally {
    try {
      if (owner && recorded && profileChanged) {
        await owner.bringToFront();
        await owner.reload();
        await owner.getByLabel('Nombre comercial').fill(recorded.displayName);
        await owner.getByLabel('Razón social').fill(recorded.legalName);
        if (recorded.logoPngBase64) {
          await owner.getByLabel('Logo de la empresa', { exact: true }).setInputFiles({
            name: 'previous-logo.png', mimeType: 'image/png', buffer: Buffer.from(recorded.logoPngBase64, 'base64'),
          });
        } else {
          await owner.getByRole('button', { name: 'Quitar logo' }).click();
        }
        await owner.getByRole('button', { name: 'Guardar cambios' }).click();
        await expect(owner.getByText('Perfil de empresa guardado.')).toBeVisible();
      }
    } finally {
      await browser.close();
    }
  }
});
