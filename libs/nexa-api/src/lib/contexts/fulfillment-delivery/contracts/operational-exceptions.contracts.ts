export const NEXA_OPERATIONAL_EXCEPTIONS_API_PATH = "/operational-exceptions" as const;

export interface OperationalExceptionView {
  readonly id: string;
  readonly deliveryId: string;
  readonly deliveryVersion: number;
  readonly sourceKind: string;
  readonly sourceIncidentId: string | null;
  readonly affectedObjectType: string | null;
  readonly affectedObjectId: string | null;
  readonly type: string;
  readonly severity: string;
  readonly status: string;
  readonly reason: string | null;
  readonly description: string | null;
  readonly place: string | null;
  readonly resolution: string | null;
  readonly outcome: string | null;
  readonly reportedByMembershipId: string | null;
  readonly occurredAt: string | null;
  readonly reportedAt: string | null;
  readonly responsibleMembershipId: string | null;
  readonly claimedAt: string | null;
  readonly underReviewByMembershipId: string | null;
  readonly underReviewAt: string | null;
  readonly coordinationOwnerMembershipId: string | null;
  readonly coordinationClaimedAt: string | null;
  readonly evidenceObjectIds: readonly string[];
}

export interface OperationalExceptionSnapshot {
  readonly asOf: string;
  readonly exceptions: readonly OperationalExceptionView[];
}

export interface OperationalExceptionAssignee {
  readonly membershipId: string;
  readonly displayName: string;
  readonly coordinator: boolean;
  readonly driverReporter: boolean;
}

export interface OperationalExceptionMutationResult {
  readonly deliveryId: string;
  readonly deliveryVersion: number;
  readonly exception: OperationalExceptionView;
  readonly replayed: boolean;
}

export interface OperationalExceptionReasonRequest {
  readonly reason: string;
}

export interface OperationalExceptionAssignmentRequest {
  readonly reason: string;
  readonly responsibleMembershipId: string;
}

export interface OperationalExceptionFollowUpRequest {
  readonly reason: string;
  readonly note: string | null;
}
