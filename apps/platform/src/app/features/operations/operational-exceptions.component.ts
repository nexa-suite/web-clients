import { DatePipe } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  OnInit,
  computed,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { Router } from "@angular/router";
import {
  NexaApiError,
  NexaCommandRetryStore,
  NexaOperationalExceptionsApi,
  type OperationalExceptionAssignee,
  type OperationalExceptionView,
} from "@nexa/api";
import {
  NexaButton,
  NexaLoadingSkeleton,
  NexaStatusChip,
  NexaSurface,
  type NexaStatusTone,
} from "nexa-ui";
import { firstValueFrom } from "rxjs";
import {
  canAccessPlatformFeature,
  PLATFORM_ACCESS_RULES,
} from "../../core/platform-access-policy";
import { fulfillmentCommandRetryIdentity } from "../../contexts/fulfillment-delivery/application/public-api";
import {
  PlatformSessionStore,
  type PlatformSessionLease,
} from "../../contexts/tenant-access-governance/application/public-api";

type CoordinationAction = "CLAIM" | "ASSIGN" | "FOLLOW_UP" | "RESOLVE" | "CLOSE";
interface CoordinationIntent {
  readonly exceptionId: string;
  readonly deliveryId: string;
  readonly action: CoordinationAction;
  readonly etag: string;
  readonly lease: PlatformSessionLease;
  readonly reason: string;
  readonly note: string | null;
  readonly assigneeId: string;
  readonly key: string;
  readonly storageKey: string;
}

type ExceptionsPageState =
  | { readonly status: "loading" }
  | {
      readonly status: "ready";
      readonly asOf: string;
      readonly exceptions: readonly OperationalExceptionView[];
    }
  | {
      readonly status: "error";
      readonly message: string;
      readonly retryable: boolean;
    };

@Component({
  selector: "platform-operational-exceptions",
  standalone: true,
  imports: [DatePipe, NexaButton, NexaLoadingSkeleton, NexaStatusChip, NexaSurface],
  templateUrl: "./operational-exceptions.component.html",
  styleUrl: "./operational-exceptions.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformOperationalExceptionsComponent implements OnInit {
  private readonly api = inject(NexaOperationalExceptionsApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly retries = inject(NexaCommandRetryStore);
  private requestVersion = 0;

  private readonly stateSnapshot = signal<{
    readonly value: ExceptionsPageState;
    readonly lease: PlatformSessionLease | null;
  }>({ value: { status: "loading" }, lease: null });

  protected readonly selectedExceptionId = signal<string | null>(null);
  protected readonly assignees = signal<readonly OperationalExceptionAssignee[]>([]);
  protected readonly assigneesLoading = signal(false);
  protected readonly selectedAction = signal<CoordinationAction>("CLAIM");
  protected readonly reason = signal("");
  protected readonly note = signal("");
  protected readonly targetMembershipId = signal("");
  protected readonly submitting = signal(false);
  protected readonly requiresRefresh = signal(false);
  protected readonly pending = signal<CoordinationIntent | null>(null);
  protected readonly coordinationLocked = computed(() => this.submitting() || this.pending() !== null);
  protected readonly actionSuccess = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);

  protected readonly state = computed<ExceptionsPageState>(() => {
    const snapshot = this.stateSnapshot();
    if (
      snapshot.lease &&
      !this.sessions.isSessionLeaseCurrent(snapshot.lease)
    ) {
      return {
        status: "error",
        message: "The active session changed before operational exceptions could be updated.",
        retryable: this.sessions.captureSessionLease() !== null,
      };
    }
    return snapshot.value;
  });

  protected readonly canCoordinate = computed(() => {
    const sessionState = this.sessions.state();
    return (
      sessionState.status === "authenticated" &&
      canAccessPlatformFeature(
        sessionState.session,
        PLATFORM_ACCESS_RULES.operationalExceptionsCoordinate,
      )
    );
  });

  protected readonly selectedException = computed<OperationalExceptionView | null>(() => {
    const view = this.state();
    const id = this.selectedExceptionId();
    if (view.status !== "ready" || !id) return null;
    return view.exceptions.find((item) => item.id === id) ?? null;
  });

  protected readonly canSubmitAction = computed(() => {
    const selected = this.selectedException();
    if (!selected || !this.canCoordinate() || this.coordinationLocked() || this.requiresRefresh()) return false;
    if (!this.reason().trim()) return false;
    if (this.selectedAction() === "ASSIGN" && !this.targetMembershipId().trim()) {
      return false;
    }
    return true;
  });

  ngOnInit(): void {
    this.load();
  }

  protected refresh(): void {
    if (this.coordinationLocked()) return;
    this.actionSuccess.set(null);
    this.actionError.set(null);
    this.load();
  }

  protected selectException(item: OperationalExceptionView): void {
    if (this.coordinationLocked()) return;
    if (this.selectedExceptionId() === item.id) {
      this.selectedExceptionId.set(null);
      this.assignees.set([]);
      return;
    }
    this.selectedExceptionId.set(item.id);
    this.assignees.set([]);
    this.actionSuccess.set(null);
    this.actionError.set(null);
    this.reason.set("");
    this.note.set("");
    this.targetMembershipId.set("");
    if (this.canCoordinate()) this.loadAssignees(item.id);
  }

  protected setAction(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLSelectElement) {
      this.selectedAction.set(target.value as CoordinationAction);
      this.actionError.set(null);
    }
  }

  protected setReason(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
      this.reason.set(target.value);
    }
  }

  protected setNote(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement) {
      this.note.set(target.value);
    }
  }

  protected setTargetMembershipId(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLSelectElement) {
      this.targetMembershipId.set(target.value);
    }
  }

  protected async submitCoordination(): Promise<void> {
    const selected = this.selectedException();
    const lease = this.sessions.captureSessionLease();
    if (!selected || !lease || !this.canSubmitAction()) return;

    const etag = `"${selected.deliveryVersion}"`;
    const action = this.selectedAction();
    const reason = this.reason().trim();
    const note = action === "FOLLOW_UP" ? this.note().trim() || null : null;
    const assigneeId = action === "ASSIGN" ? this.targetMembershipId().trim() : "";

    this.submitting.set(true);
    this.actionSuccess.set(null);
    this.actionError.set(null);

    let identity;
    try {
      identity = await fulfillmentCommandRetryIdentity(
        this.retries, this.sessions, lease, selected.id, `operational-exception-${action}`,
        etag, { reason, note, assigneeId },
      );
    } catch {
      identity = null;
    }
    if (!this.sessions.isSessionLeaseCurrent(lease) || !this.canCoordinate()) {
      this.submitting.set(false);
      return;
    }
    if (!identity) {
      this.submitting.set(false);
      this.actionError.set("This browser could not prepare a stable retry key. No update was sent.");
      return;
    }

    const intent: CoordinationIntent = {
      exceptionId: selected.id,
      deliveryId: selected.deliveryId,
      action, etag, lease, reason, note, assigneeId, ...identity,
    };
    this.pending.set(intent);
    await this.sendCoordination(intent);
  }

  protected async retryCoordination(): Promise<void> {
    const intent = this.pending();
    if (!intent || this.submitting() || !this.canCoordinate() ||
        !this.sessions.isSessionLeaseCurrent(intent.lease)) return;
    this.submitting.set(true);
    this.actionError.set(null);
    await this.sendCoordination(intent);
  }

  private async sendCoordination(intent: CoordinationIntent): Promise<void> {
    const { action, exceptionId, deliveryId, etag, key, storageKey, reason, note, assigneeId, lease } = intent;
    try {
      const request =
        action === "CLAIM"
          ? this.api.claim(exceptionId, etag, key, { reason })
          : action === "ASSIGN"
            ? this.api.assign(exceptionId, etag, key, {
                reason,
                responsibleMembershipId: assigneeId,
              })
            : action === "FOLLOW_UP"
              ? this.api.followUp(exceptionId, etag, key, {
                  reason,
                  note,
                })
              : action === "RESOLVE"
                ? this.api.resolve(exceptionId, etag, key, { reason })
                : this.api.close(exceptionId, etag, key, { reason });

      const result = await firstValueFrom(request.pipe(takeUntilDestroyed(this.destroyRef)));
      if (!this.sessions.isSessionLeaseCurrent(lease)) return;
      if (
        result.body.deliveryId !== deliveryId ||
        result.body.exception.id !== exceptionId ||
        result.body.exception.deliveryId !== deliveryId ||
        result.etag !== `"${result.body.deliveryVersion}"`
      ) throw new Error("The result did not identify the submitted delivery exception.");

      this.retries.remove(storageKey);
      this.pending.set(null);
      this.reason.set("");
      this.note.set("");
      this.actionSuccess.set(`Recorded ${action.toLowerCase().replaceAll("_", " ")} coordination update.`);
      this.load();
    } catch (error: unknown) {
      if (!this.sessions.isSessionLeaseCurrent(lease)) return;
      this.handleSessionError(error, lease);
      if (error instanceof NexaApiError && error.status !== null &&
          error.status >= 400 && error.status < 500 &&
          ![408, 425, 429].includes(error.status)) {
        this.retries.remove(storageKey);
        this.pending.set(null);
        this.requiresRefresh.set(error.status === 409 || error.status === 412);
        this.actionError.set(operationalExceptionErrorMessage(error));
      } else {
        this.actionError.set("The update result could not be confirmed. Retry the same update to check its outcome.");
      }
    } finally {
      if (this.pending() === intent && !this.sessions.isSessionLeaseCurrent(lease)) this.pending.set(null);
      this.submitting.set(false);
    }
  }

  protected statusTone(value: string | null | undefined): NexaStatusTone {
    switch (value) {
      case "RESOLVED":
      case "CLOSED":
      case "LOW":
        return "success";
      case "WARNING":
      case "MEDIUM":
      case "UNDER_REVIEW":
      case "IN_PROGRESS":
        return "warning";
      case "CRITICAL":
      case "HIGH":
      case "BLOCKING":
      case "OPEN":
        return "danger";
      default:
        return "info";
    }
  }

  private load(): void {
    const requestVersion = ++this.requestVersion;
    const lease = this.sessions.captureSessionLease();
    if (!lease) {
      this.stateSnapshot.set({
        value: {
          status: "error",
          message: "A complete current Platform context is required to load operational exceptions.",
          retryable: false,
        },
        lease: null,
      });
      return;
    }

    this.stateSnapshot.set({ value: { status: "loading" }, lease });
    this.api
      .list()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (snapshot) => {
          if (requestVersion !== this.requestVersion || !this.sessions.isSessionLeaseCurrent(lease)) return;
          this.stateSnapshot.set({
            value: {
              status: "ready",
              asOf: snapshot.asOf,
              exceptions: snapshot.exceptions,
            },
            lease,
          });
          this.requiresRefresh.set(false);
        },
        error: (error: unknown) => {
          if (requestVersion !== this.requestVersion || !this.sessions.isSessionLeaseCurrent(lease)) return;
          this.handleSessionError(error, lease);
          const forbidden = error instanceof NexaApiError && error.kind === "forbidden";
          this.stateSnapshot.set({
            value: {
              status: "error",
              message: operationalExceptionErrorMessage(error),
              retryable: !forbidden,
            },
            lease,
          });
        },
      });
  }

  private loadAssignees(exceptionId: string): void {
    const lease = this.sessions.captureSessionLease();
    if (!lease) return;
    this.assigneesLoading.set(true);
    this.api
      .listAssignees(exceptionId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => {
          if (!this.sessions.isSessionLeaseCurrent(lease) || this.selectedExceptionId() !== exceptionId) return;
          this.assignees.set(list);
          this.assigneesLoading.set(false);
        },
        error: () => {
          if (!this.sessions.isSessionLeaseCurrent(lease) || this.selectedExceptionId() !== exceptionId) return;
          this.assignees.set([]);
          this.assigneesLoading.set(false);
        },
      });
  }

  private handleSessionError(error: unknown, lease: PlatformSessionLease): void {
    if (!(error instanceof NexaApiError)) return;
    if (error.kind === "unauthenticated") {
      this.sessions.expireSessionIfCurrent(lease);
      void this.router.navigate(["/sign-in"], { queryParams: { returnUrl: this.router.url } });
    } else if (error.kind === "forbidden" && error.problem?.code === "ACCESS_CONTEXT_INVALID") {
      this.sessions.invalidateContextIfCurrent(lease);
      void this.router.navigate(["/sign-in"], { queryParams: { returnUrl: this.router.url } });
    }
  }
}

function operationalExceptionErrorMessage(error: unknown): string {
  if (error instanceof NexaApiError) {
    if (error.kind === "forbidden") {
      return "Your current membership is not authorized for this operational exception action.";
    }
    if (error.status === 409 || error.status === 412) {
      return "This delivery exception changed on the server. Refresh to load the latest version before retrying.";
    }
    if (error.problem?.detail) return error.problem.detail;
  }
  return "Operational exception data could not be confirmed. Refresh and try again.";
}
