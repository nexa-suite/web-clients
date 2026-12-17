const { closeSync, constants, fstatSync, openSync, readFileSync } = require('node:fs');
const { dirname, join } = require('node:path');

function readPrivateFile(path) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(file);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600) {
      throw new Error('The disposable fixture must be an owner-private file with mode 0600.');
    }
    return readFileSync(file, 'utf8');
  } finally {
    closeSync(file);
  }
}

function disposableFixture() {
  const path = process.env.NEXA_WEB_DISPOSABLE_FIXTURE;
  if (!path) return null;
  const fields = new Map();
  for (const line of readPrivateFile(path).split(/\r?\n/u)) {
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const separator = line.indexOf('=');
    const key = line.slice(0, separator);
    if (separator < 1 || fields.has(key)) throw new Error('Invalid disposable fixture entry.');
    fields.set(key, line.slice(separator + 1).replace(/\\([\\:=#! ])/gu, '$1'));
  }
  const value = (key) => {
    const result = fields.get(key);
    if (!result) throw new Error(`Missing disposable fixture field: ${key}.`);
    return result;
  };
  const optionalValue = (key) => {
    const result = fields.get(key);
    return result && result.trim() ? result : undefined;
  };
  const origin = value('api-base-url');
  if (!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/u.test(origin) || !URL.canParse(origin)) {
    throw new Error('The disposable API must use an explicit IPv4 loopback HTTP port.');
  }
  const dispatch = fields.has('dispatch-delivery-id') || fields.has('dispatch-fulfillment-id')
    ? {
      deliveryId: assertUuid(value('dispatch-delivery-id')),
      fulfillmentId: assertUuid(value('dispatch-fulfillment-id')),
    }
    : null;
  const warehouseEmail = optionalValue('warehouse-email');
  const dispatchEmail = optionalValue('dispatch-email');
  const driverEmail = optionalValue('driver-email');
  const bomEmail = optionalValue('bom-email');
  const technicalAdminEmail = optionalValue('technical-admin-email');
  const suite = process.env.NEXA_WEB_DISPOSABLE_SUITE ?? null;
  return {
    origin,
    dispatch,
    suite,
    webSuite: suite === 'web',
    fulfillmentSuite: suite === 'fulfillment',
    secondaryWorkspaceSlug: optionalValue('workspace-slug-b'),
    salesMembershipId: optionalValue('sales-membership-id'),
    clientAccountId: optionalValue('buyer-client-account-id'),
    requestIdPath: join(dirname(path), 'buyer-request-id'),
    credentials: {
      NEXA_DEV_WORKSPACE_SLUG: value('workspace-slug-a'),
      NEXA_DEV_OWNER_EMAIL: value('owner-email'),
      NEXA_DEV_OWNER_PASSWORD: value('owner-password'),
      NEXA_DEV_SALES_EMAIL: value('sales-email'),
      NEXA_DEV_SALES_PASSWORD: value('fixture-password'),
      ...(warehouseEmail ? {
        NEXA_DEV_WAREHOUSE_EMAIL: warehouseEmail,
        NEXA_DEV_WAREHOUSE_PASSWORD: value('fixture-password'),
      } : {}),
      NEXA_DEV_LOGISTICS_EMAIL: value('logistics-email'),
      NEXA_DEV_LOGISTICS_PASSWORD: value('fixture-password'),
      ...(dispatchEmail ? {
        NEXA_DEV_DISPATCH_EMAIL: dispatchEmail,
        NEXA_DEV_DISPATCH_PASSWORD: value('fixture-password'),
      } : {}),
      ...(driverEmail ? {
        NEXA_DEV_DRIVER_EMAIL: driverEmail,
        NEXA_DEV_DRIVER_PASSWORD: value('fixture-password'),
      } : {}),
      ...(bomEmail ? {
        NEXA_DEV_BOM_EMAIL: bomEmail,
        NEXA_DEV_BOM_PASSWORD: value('fixture-password'),
      } : {}),
      ...(technicalAdminEmail ? {
        NEXA_DEV_TENANT_ADMIN_EMAIL: technicalAdminEmail,
        NEXA_DEV_TENANT_ADMIN_PASSWORD: value('fixture-password'),
      } : {}),
      NEXA_DEV_BUYER_EMAIL: value('buyer-email'),
      NEXA_DEV_BUYER_PASSWORD: value('fixture-password'),
    },
  };
}

function readSubmittedRequestId(path) {
  return assertUuid(readPrivateFile(path).trim());
}

function assertUuid(id) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id)) {
    throw new Error('The disposable handoff requires a valid resource UUID.');
  }
  return id;
}

exports.disposableFixture = disposableFixture;
exports.readSubmittedRequestId = readSubmittedRequestId;
