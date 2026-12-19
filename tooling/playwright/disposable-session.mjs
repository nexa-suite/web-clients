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
    current = await upstream.json();
    await route.fulfill({ response: upstream });
  };

  try {
    if (portal) await fillBuyerSignIn(page, { identifier, password });
    else {
      await page.getByLabel('Work email or user ID').fill(identifier);
      await secret.fill(password);
    }
    await page.route(sessionPath, captureSession);
    const sessionResponse = apiResponse(page, '/session');
    const [result] = await Promise.all([
      apiResponse(page, '/authentication/browser-identity-sign-in', 'POST').then(async (response) => {
        expect(response.status()).toBe(200);
        return response.json();
      }),
      portal
        ? page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click()
        : page.getByTestId('sign-in-submit').getByRole('button').click(),
    ]);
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
    expect(current).toBeDefined();
    expect(current.surface).toBe(portal ? 'PORTAL' : 'PLATFORM');
    expect(current.workspace?.workspaceSlug).toBe(workspace);
    return current;
  } finally {
    await page.unroute(sessionPath, captureSession);
    if (await secret.count()) await secret.fill('').catch(() => {});
  }
}
