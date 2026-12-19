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
  const sessionPath = (url) => url.pathname === '/api/v1/session';
  let current;
  const captureSession = async (route) => {
    if (route.request().method() !== 'GET' || current) {
      await route.fallback();
      return;
    }
    // Read the real API body before returning it to Angular, whose session
    // restoration can immediately navigate away and discard the response.
    const upstream = await route.fetch();
    const body = await upstream.json();
    await route.fulfill({ response: upstream });
    current = body;
  };

  try {
    if (portal) await fillBuyerSignIn(page, { identifier, password });
    else {
      await page.getByLabel('Work email or user ID').fill(identifier);
      await secret.fill(password);
    }
    await page.route(sessionPath, captureSession);
    const sessionResponse = apiResponse(page, '/session');
    const [authenticated] = await Promise.all([
      apiResponse(page, '/authentication/browser-identity-sign-in', 'POST'),
      portal
        ? page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click()
        : page.getByTestId('sign-in-submit').getByRole('button').click(),
    ]);
    expect(authenticated.status()).toBe(200);
    const choices = page.getByTestId(portal ? 'buyer-access-context' : 'platform-access-context');
    // Observe the actual workflow without reading an authentication response
    // body which Chromium may already have evicted after navigation.
    await expect.poll(async () => Boolean(current) || (await choices.count()) > 0).toBe(true);
    if (!current) {
      const option = choices.and(page.locator(`[data-workspace-slug=${JSON.stringify(workspace)}]`));
      const [selection] = await Promise.all([
        apiResponse(page, '/authentication/browser-access-context-selections', 'POST'),
        option.click(),
      ]);
      expect(selection.status()).toBe(200);
    }
    const session = await sessionResponse;
    expect(session.status()).toBe(200);
    await expect.poll(() => Boolean(current)).toBe(true);
    expect(current.surface).toBe(portal ? 'PORTAL' : 'PLATFORM');
    expect(current.workspace?.workspaceSlug).toBe(workspace);
    return current;
  } finally {
    await page.unroute(sessionPath, captureSession);
    if (await secret.count()) await secret.fill('').catch(() => {});
  }
}
