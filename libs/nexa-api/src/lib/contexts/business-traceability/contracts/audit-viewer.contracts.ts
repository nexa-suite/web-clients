export interface AuditEventView {
  readonly id: string;
  readonly tenantId: string;
  readonly workspaceId: string;
  readonly actorMembershipId: string | null;
  readonly actorWorkArea: string;
  readonly eventType: string;
  readonly subjectType: string;
  readonly subjectId: string | null;
  readonly correlationId: string | null;
  readonly occurredAt: string;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface AuditPageResponse {
  readonly items: readonly AuditEventView[];
  readonly limit: number;
}
