import { expect } from '@playwright/test';

export function apiResponse(page, path, method = 'GET') {
  return page.waitForResponse((response) => new URL(response.url()).pathname === `/api/v1${path}`
    && response.request().method() === method).catch((error) => {
      throw new Error(`Expected ${method} /api/v1${path} during the browser action`, { cause: error });
    });
}

export async function fillBuyerSignIn(page, { workspace, identifier, password }) {
  await expect(page.getByRole('heading', { name: 'Iniciar sesión', exact: true })).toBeVisible();
  const continueButton = page.getByRole('button', { name: 'Continuar', exact: true });
  await page.getByLabel('Correo electrónico').fill(identifier);
  await page.getByLabel('Contraseña').fill(password);
  await continueButton.click();
  await page.getByLabel('Identificador del espacio').fill(workspace);
}

export async function chooseBuyerAccessContext(page, workspace, session, accessContexts) {
  const currentMembershipId = session.membership?.membershipId;
  if (accessContexts.length === 1 && accessContexts[0].membershipId === currentMembershipId) {
    return;
  }

  await expect(page.getByRole('heading', { name: 'Elige tu espacio', exact: true })).toBeVisible();
  const option = page.getByRole('button').and(page.getByTestId('buyer-access-context'))
    .and(page.locator(`[data-workspace-slug=${JSON.stringify(workspace)}]`));
  const selectedContext = accessContexts.find(({ workspaceSlug }) => workspaceSlug === workspace);
  expect(Boolean(selectedContext), 'The fixture workspace is selectable for Buyer').toBe(true);
  if (selectedContext.membershipId === currentMembershipId) {
    await option.click();
    return;
  }

  const [selection, selectedSession] = await Promise.all([
    apiResponse(page, '/me/access-context-selections', 'POST'),
    apiResponse(page, '/session'),
    option.click(),
  ]);
  expect([selection.status(), selectedSession.status()]).toEqual([200, 200]);
  const current = await selectedSession.json();
  expect(current.surface).toBe('PORTAL');
  expect(current.membership?.membershipId === selectedContext.membershipId).toBe(true);
}

export async function signIn(page, { workspace, identifier, password, portal = false }) {
  const secret = page.getByLabel(portal ? 'Contraseña' : 'Password');
  try {
    if (portal) {
      await fillBuyerSignIn(page, { workspace, identifier, password });
      const [preview, authenticated, session, contexts] = await Promise.all([
        apiResponse(page, '/auth/workspace-previews', 'POST'),
        apiResponse(page, '/authentication/sign-in', 'POST'),
        apiResponse(page, '/session'),
        apiResponse(page, '/me/access-contexts'),
        page.getByRole('button', { name: 'Iniciar sesión', exact: true }).click(),
      ]);
      expect([preview.status(), authenticated.status(), session.status(), contexts.status()])
        .toEqual([200, 200, 200, 200]);
      const { accessContexts } = await contexts.json();
      await chooseBuyerAccessContext(page, workspace, await session.json(), accessContexts);
      return;
    }

    await page.getByLabel('Workspace slug').fill(workspace);
    await page.getByTestId('workspace-preview-submit').getByRole('button').click();
    await page.getByLabel('Work email or user ID').fill(identifier);
    await secret.fill(password);
    const [authenticated] = await Promise.all([
      apiResponse(page, '/authentication/sign-in', 'POST'),
      page.getByTestId('sign-in-submit').getByRole('button').click(),
    ]);
    expect(authenticated.status()).toBe(200);
  } finally {
    if (await secret.count()) await secret.fill('').catch(() => {});
  }
}
