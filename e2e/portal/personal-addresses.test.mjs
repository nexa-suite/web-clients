import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { disposableFixture } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse, signIn } from '../../tooling/playwright/disposable-session.mjs';

test('Buyer saves a personal address with browser GPS and manages it from the Portal', { timeout: 90000 }, async () => {
  const fixture = disposableFixture();
  assert.ok(fixture, 'Start a disposable HTTP fixture for the Portal.');
  const { credentials } = fixture;
  const origin = 'http://127.0.0.1:4300';
  const path = '/buyer/addresses';
  const label = 'Dirección de prueba ' + randomUUID().slice(0, 8);
  const geolocation = { latitude: -12.0464, longitude: -77.0428 };
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ geolocation, permissions: ['geolocation'] });
    await page.goto(origin + '/access');
    await signIn(page, {
      workspace: credentials.NEXA_DEV_WORKSPACE_SLUG,
      identifier: credentials.NEXA_DEV_BUYER_EMAIL,
      password: credentials.NEXA_DEV_BUYER_PASSWORD,
      portal: true,
    });
    await page.goto(origin + '/profile');
    await page.getByRole('link', { name: 'Mis direcciones de entrega' }).click();
    await page.getByRole('button', { name: 'Añadir dirección' }).click();
    await page.getByLabel('Nombre de la dirección').fill(label);
    await page.getByLabel('Calle y número').fill('Av. de Prueba 100');
    await page.getByLabel('Departamento').selectOption('15');
    await page.getByLabel('Provincia').selectOption('1501');
    await page.getByLabel('Distrito').selectOption('150101');
    await page.getByRole('button', { name: 'Usar mi ubicación actual' }).click();
    await expect(page.getByText('Punto añadido.', { exact: false })).toBeVisible();
    const [createdResponse] = await Promise.all([
      apiResponse(page, path, 'POST'),
      page.getByRole('button', { name: 'Guardar dirección' }).click(),
    ]);
    assert.equal(createdResponse.status(), 201);
    const created = await createdResponse.json();
    assert.equal(created.source, 'CURRENT_LOCATION');
    assert.equal(created.latitude, geolocation.latitude);
    assert.equal(created.longitude, geolocation.longitude);

    const card = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: label }) });
    await expect(card.getByText('Con punto de entrega')).toBeVisible();
    await card.getByRole('button', { name: 'Editar' }).click();
    await page.getByLabel('Calle y número').fill('Av. de Prueba 200');
    const detailPath = path + '/' + created.id;
    const [updated] = await Promise.all([
      apiResponse(page, detailPath, 'PATCH'),
      page.getByRole('button', { name: 'Guardar dirección' }).click(),
    ]);
    assert.equal(updated.status(), 200);
    assert.equal(updated.request().headers()['if-match'], '"' + created.version + '"');
    await expect(card.getByText('Av. de Prueba 200')).toBeVisible();

    const [preferred] = await Promise.all([
      apiResponse(page, detailPath + '/default', 'PUT'),
      card.getByRole('button', { name: 'Establecer como principal' }).click(),
    ]);
    assert.equal(preferred.status(), 200);
    await expect(card.getByText('Principal', { exact: true })).toBeVisible();
    await card.getByRole('button', { name: 'Retirar' }).click();
    const [removed] = await Promise.all([
      apiResponse(page, detailPath, 'DELETE'),
      card.getByRole('button', { name: 'Confirmar retirada' }).click(),
    ]);
    assert.equal(removed.status(), 200);
    assert.equal((await removed.json()).active, false);
    await expect(card).toHaveCount(0);
  } finally {
    await browser.close();
  }
});
