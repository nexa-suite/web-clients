import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { disposableFixture } from '../../tooling/playwright/disposable-fixture.cjs';
import { apiResponse } from '../../tooling/playwright/disposable-session.mjs';

test('The organization saves Estándar as a plan preference during real onboarding', { timeout: 65000 }, async () => {
  assert.ok(disposableFixture(), 'Supply the disposable API fixture used by Platform.');
  const basePath = '/tenant-management/organization-registration-drafts';
  const browser = await chromium.launch();
  const unique = crypto.randomUUID().slice(0, 8);
  try {
    const page = await browser.newPage();
    await page.goto('http://127.0.0.1:8000/register');
    const [creation] = await Promise.all([
      apiResponse(page, basePath, 'POST'),
      page.getByRole('button', { name: 'Crear borrador de registro' }).click(),
    ]);
    assert.equal(creation.status(), 201);
    const { registrationId } = await creation.json();
    const save = async number => {
      const [response] = await Promise.all([
        apiResponse(page, basePath + '/' + registrationId + '/steps/' + number, 'PUT'),
        page.getByRole('button', { name: 'Guardar y continuar' }).click(),
      ]);
      assert.equal(response.status(), 200);
      return response.json();
    };
    await page.getByLabel('Razón social').fill('Empresa sintética ' + unique);
    await page.getByLabel('Nombre comercial').fill('Empresa de prueba');
    await save(1);
    await page.getByLabel('Nombre del espacio').fill('Operaciones de prueba');
    await page.getByLabel('Identificador del espacio').fill('operaciones-' + unique);
    await page.getByLabel('Nombre del almacén').fill('Almacén de prueba');
    await page.getByLabel('Dirección del almacén').fill('Dirección sintética de prueba');
    await save(2);
    await page.getByRole('radio', { name: /Distribución B2B/ }).check();
    await save(3);
    await page.getByLabel('Nombre completo').fill('Cuenta sintética');
    await page.getByLabel('Correo de trabajo').fill('owner-' + unique + '@example.test');
    await save(4);
    await expect(page.getByRole('radio', { name: /Base/ })).toBeVisible();
    await expect(page.getByRole('radio', { name: /Enterprise/ })).toBeVisible();
    await expect(page.getByRole('radio', { name: /Professional/ })).toHaveCount(0);
    await page.getByRole('radio', { name: /Estándar/ }).check();
    const planned = await save(5);
    assert.equal(planned.status, 'DRAFT');
    assert.equal(planned.data.step5.referencePlan, 'Standard');
    await expect(page.getByRole('heading', { name: 'Revisión y envío' })).toBeVisible();
  } finally {
    await browser.close();
  }
});
