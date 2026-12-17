import assert from 'node:assert/strict';

export async function ensureSalesAssignment({ origin, credentials }) {
  async function api(surface, path, options = {}, accessToken) {
    const response = await fetch(origin + '/api/v1' + path, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      headers: {
        'X-Nexa-Client': 'NATIVE',
        'X-Nexa-Surface': surface,
        ...(accessToken ? { Authorization: 'Bearer ' + accessToken } : {}),
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });
    assert.equal(response.status, 200, `${options.method ?? 'GET'} ${path} for ${surface}`);
    return response;
  }

  async function token(surface, identifier, password) {
    const response = await api(surface, '/authentication/sign-in', {
      method: 'POST',
      body: JSON.stringify({
        workspaceSlug: credentials.NEXA_DEV_WORKSPACE_SLUG,
        surface,
        identifier,
        password,
      }),
    });
    const { accessToken } = await response.json();
    assert.ok(accessToken, `Disposable ${surface} session did not return a native token`);
    return accessToken;
  }

  const [buyer, sales, owner] = await Promise.all([
    token('PORTAL', credentials.NEXA_DEV_BUYER_EMAIL, credentials.NEXA_DEV_BUYER_PASSWORD),
    token('PLATFORM', credentials.NEXA_DEV_SALES_EMAIL, credentials.NEXA_DEV_SALES_PASSWORD),
    token('PLATFORM', credentials.NEXA_DEV_OWNER_EMAIL, credentials.NEXA_DEV_OWNER_PASSWORD),
  ]);
  const [buyerAccount, salesSession] = await Promise.all([
    api('PORTAL', '/client-accounts/me', {}, buyer).then((response) => response.json()),
    api('PLATFORM', '/session', {}, sales).then((response) => response.json()),
  ]);
  const membershipId = salesSession.membership?.membershipId;
  assert.ok(buyerAccount.id && membershipId, 'Fixture must have a Buyer account and a Sales membership');

  const accountPath = '/client-accounts/' + encodeURIComponent(buyerAccount.id);
  const details = await api('PLATFORM', accountPath, {}, owner);
  const etag = details.headers.get('etag');
  assert.ok(etag, 'Account details must include an entity version');
  const assignment = await api('PLATFORM', accountPath + '/sales-owner', {
    method: 'PUT',
    headers: { 'If-Match': etag },
    body: JSON.stringify({ membershipId }),
  }, owner).then((response) => response.json());
  assert.equal(assignment.salesOwnerMembershipId, membershipId);
  return buyerAccount;
}
