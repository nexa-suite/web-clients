import { NexaApiError } from "@nexa/api";

const VERSION_CONFLICT_CODES = new Set([
  "CONCURRENCY_CONFLICT",
  "FULFILLMENT_CONCURRENCY_CONFLICT",
  "DISPATCH_SNAPSHOT_CONCURRENCY_CONFLICT",
  "FULFILLMENT_DRIVER_ASSIGNMENT_STALE",
  "INVENTORY_LOT_CONCURRENCY_CONFLICT",
  "SALES_ORDER_CONCURRENCY_CONFLICT",
  "PRECONDITION_FAILED",
  "PRECONDITION_REQUIRED",
  "PRECONDITION_INVALID",
  "STALE_VERSION",
]);

export function isVersionConflictError(error: unknown): boolean {
  if (!(error instanceof NexaApiError)) return false;
  if (
    error.kind === "conflict" ||
    error.kind === "precondition" ||
    error.status === 409 ||
    error.status === 412
  ) {
    return true;
  }
  const code = error.problem?.code?.toUpperCase();
  return (
    code !== undefined &&
    (VERSION_CONFLICT_CODES.has(code) ||
      code.includes("CONCURRENCY") ||
      code.includes("PRECONDITION") ||
      code.includes("STALE"))
  );
}

export function fulfillmentApiErrorMessage(error: unknown): string {
  if (!(error instanceof NexaApiError)) {
    return "Fulfillment information could not be loaded. Try again.";
  }

  switch (error.kind) {
    case "network":
    case "timeout":
      return "The API could not be reached. Check the connection and try again.";
    case "unauthenticated":
      return "The Platform session expired. Sign in to continue.";
    case "forbidden":
      return "This view or command is unavailable for the active membership or warehouse grants.";
    case "conflict":
    case "precondition":
      return "The current fulfillment evidence changed. Reload its current state before continuing.";
    case "not-found":
      return "The selected order or fulfillment is no longer available in this context.";
    default:
      return "The fulfillment request could not be completed. Refresh the current data and try again.";
  }
}
