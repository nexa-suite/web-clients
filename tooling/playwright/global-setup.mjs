import {
  platformApiBaseUrl,
  getPortalBuyerCredentials,
  requirePlatformIntegrationEnvironment,
} from "./local-environment.mjs";
import { disposableFixture, readSubmittedRequestId } from "./disposable-fixture.cjs";

export default async function globalSetup() {
  requirePlatformIntegrationEnvironment();
  getPortalBuyerCredentials();
  const fixture = disposableFixture();
  if (fixture && !fixture.dispatch && !fixture.webSuite && !fixture.fulfillmentSuite) {
    readSubmittedRequestId(fixture.requestIdPath);
  }

  const apiBase = new URL(platformApiBaseUrl);
  if (
    apiBase.protocol !== "http:" ||
    apiBase.hostname !== "127.0.0.1" ||
    (!fixture && apiBase.port !== "8080")
  ) {
    throw new Error("Platform browser checks must target the local Nexa API.");
  }

  let response;
  try {
    response = await fetch(new URL("/v3/api-docs", apiBase));
  } catch {
    throw new Error(
      `The local Nexa API runtime is unavailable at ${apiBase.origin}.`,
    );
  }

  if (!response.ok) {
    throw new Error(
      `The local Nexa API OpenAPI endpoint returned HTTP ${response.status}.`,
    );
  }

  const contract = await response.json();
  const requiredOperations = [
    ["/api/v1/auth/workspace-previews", "post"],
    ["/api/v1/authentication/sign-in", "post"],
    ["/api/v1/authentication/browser-identity-sign-in", "post"],
    ["/api/v1/authentication/browser-access-context-selections", "post"],
    ["/api/v1/session", "get"],
    ["/api/v1/client-accounts/me", "get"],
    ["/api/v1/client-accounts/{clientAccountId}/addresses", "get"],
    ["/api/v1/client-accounts/me/credit-exposure", "get"],
    ["/api/v1/receivables", "get"],
    ["/api/v1/business-documents", "get"],
    ["/api/v1/business-documents/{documentId}", "get"],
    ["/api/v1/business-documents/{documentId}/downloads", "get"],
    ["/api/v1/buyer/purchase-request-drafts", "post"],
    ["/api/v1/buyer/purchase-request-drafts/{draftId}/lines", "put"],
    ["/api/v1/buyer/purchase-request-drafts/{draftId}/destination", "put"],
    ["/api/v1/buyer/purchase-request-drafts/{draftId}/preferences", "put"],
    ["/api/v1/buyer/purchase-request-drafts/{draftId}/route-previews", "post"],
    ["/api/v1/buyer/purchase-request-drafts/{draftId}/review", "get"],
    ["/api/v1/buyer/purchase-request-drafts/{draftId}/submissions", "post"],
    ["/api/v1/purchase-requests", "get"],
    ["/api/v1/purchase-requests/{id}", "get"],
    ["/api/v1/purchase-requests/{purchaseRequestId}/order-conversions", "post"],
    ["/api/v1/sales-orders", "get"],
    ["/api/v1/sales-orders/{id}", "get"],
    ["/api/v1/order-fulfillment-candidates", "get"],
    ["/api/v1/sales-orders/{salesOrderId}/fulfillments", "post"],
    ["/api/v1/catalog-items", "get"],
    ["/api/v1/catalog-items/{catalogItemId}", "get"],
    ["/api/v1/buyer/deliveries", "get"],
    ["/api/v1/buyer/deliveries/{deliveryId}", "get"],
    ["/api/v1/buyer/deliveries/{deliveryId}/events", "get"],
    ["/api/v1/me/access-contexts", "get"],
    ["/api/v1/me/access-context-selections", "post"],
    ["/api/v1/authentication/refresh", "post"],
    ["/api/v1/authentication/sign-out", "post"],
    ...(fixture?.dispatch || fixture?.fulfillmentSuite ? [
      ["/api/v1/dispatch-readiness/{fulfillmentId}", "get"],
      ["/api/v1/deliveries/{deliveryId}", "get"],
    ] : []),
    ...(fixture?.fulfillmentSuite ? [
      ["/api/v1/operational-exceptions", "get"],
      ["/api/v1/fulfillments/{fulfillmentId}/picking-starts", "post"],
      ["/api/v1/fulfillments/{fulfillmentId}/picking-confirmations", "post"],
      ["/api/v1/fulfillments/{fulfillmentId}/packing", "post"],
      ["/api/v1/fulfillments/{fulfillmentId}/staging", "post"],
      ["/api/v1/fulfillments/{fulfillmentId}/ready-for-dispatch", "post"],
      ["/api/v1/fulfillments/{fulfillmentId}/dispatch-window-plans", "post"],
      ["/api/v1/fulfillments/{fulfillmentId}/driver-assignments", "post"],
      ["/api/v1/fulfillments/{fulfillmentId}/outgoing-checks", "post"],
      ["/api/v1/fulfillments/{fulfillmentId}/dispatches", "post"],
    ] : []),
  ];
  const missingOperations = requiredOperations
    .filter(([path, method]) => !contract.paths?.[path]?.[method])
    .map(([path, method]) => `${method.toUpperCase()} ${path}`);

  if (missingOperations.length) {
    throw new Error(
      `The local Nexa API runtime is missing required browser-check operations: ${missingOperations.join(", ")}.`,
    );
  }
}
