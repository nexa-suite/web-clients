import { expect } from '@playwright/test';

export function apiResponse(page, path, method = 'GET') {
  return page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1${path}`
    && response.request().method() === method).catch((error) => {
      throw new Error(`Expected ${method} /api/v1${path} during the browser action`, { cause: error });
    });
}

export async function fillBuyerSignIn(page, { identifier, password }) {
  await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
  await page.getByLabel('Correo electrónico').fill(identifier);
  await page.getByLabel('Contraseña').fill(password);
}

export async function signIn(page, { workspace, identifier, password, portal = false }) {
  const secret = page.getByLabel(portal ? 'Contraseña' : 'Password');
  try {
    if (portal) await fillBuyerSignIn(page, { identifier, password });
    else {
      await page.getByLabel('Work email or user ID').fill(identifier);
      await secret.fill(password);
    }
    const sessionResponse = apiResponse(page, '/session');
    const [authenticated] = await Promise.all([
      apiResponse(page, '/authentication/browser-identity-sign-in', 'POST'),
      portal
        ? page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click()
        : page.getByTestId('sign-in-submit').getByRole('button').click(),
    ]);
    expect(authenticated.status()).toBe(200);
    const result = await authenticated.json();
    if (result.outcome === 'CONTEXT_SELECTION_REQUIRED') {
      const option = page.locator(`[data-testid="${portal ? 'buyer-access-context' : 'platform-access-context'}"][data-workspace-slug=${JSON.stringify(workspace)}]`);
      const [selection] = await Promise.all([
        apiResponse(page, '/authentication/browser-access-context-selections', 'POST'),
        option.click(),
      ]);
      expect(selection.status()).toBe(200);
    } else {
      expect(result.outcome).toBe('SESSION_ESTABLISHED');
    }
    const session = await sessionResponse;
    expect(session.status()).toBe(200);
    const current = await session.json();
    expect(current.surface).toBe(portal ? 'PORTAL' : 'PLATFORM');
    expect(current.workspace?.workspaceSlug).toBe(workspace);
    return current;
  } finally {
    if (await secret.count()) await secret.fill('').catch(() => {});
  }
}
