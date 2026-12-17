import { Injectable, DestroyRef, computed, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { Router } from "@angular/router";
import {
  NexaApiError,
  NexaCommandRetryStore,
  NexaFulfillmentDeliveryApi,
  NexaFulfillmentReadinessApi,
} from "@nexa/api";
import type {
  AssignDriverRequest,
  ContinuationDeliveryResponse,
  DispatchAssigneeResponse,
  DispatchDriverIncidentSummary,
  DispatchOutgoingGoodsCheckSummaryResponse,
  DispatchRequest,
  DispatchReadinessResponse,
  DispatchWindowPlanRequest,
  DispatchWindowPlanResponse,
  DriverAssignmentResponse,
  FulfillmentDeliveryResponse,
  FulfillmentPodResponse,
  FulfillmentResponse,
  PhysicalAllocationResponse,
} from "@nexa/api";
import { forkJoin, firstValueFrom, of, switchMap, type Observable } from "rxjs";
import type { PlatformSessionLease } from "../../tenant-access-governance/application/public-api";
import { PlatformSessionStore } from "../../tenant-access-governance/application/public-api";
import {
  fulfillmentApiErrorMessage,
  isVersionConflictError,
} from "./fulfillment-api-error-message";
import { fulfillmentCommandRetryIdentity } from "./fulfillment-command-retry";

export type DispatchActionName =
  | "driver-assignment"
  | "dispatch-window-plan"
  | "dispatch-handoff";

export interface DispatchFormDraft {
  readonly fulfillmentId: string | null;
  readonly selectedDriverMembershipId: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly windowReason: string;
}

function emptyDispatchDraft(fulfillmentId: string | null = null): DispatchFormDraft {
  return {
    fulfillmentId,
    selectedDriverMembershipId: "",
    windowStart: "",
    windowEnd: "",
    windowReason: "",
  };
}

export type DispatchCommandState =
  | { readonly status: "idle" }
  | { readonly status: "preparing"; readonly action: DispatchActionName }
  | { readonly status: "submitting"; readonly action: DispatchActionName }
  | {
      readonly status: "error";
      readonly action: DispatchActionName;
      readonly payload: unknown;
      readonly etag: string;
      readonly key: string | null;
      readonly storageKey: string | null;
      readonly message: string;
      readonly staleConflict?: boolean;
    }
  | {
      readonly status: "success";
      readonly action: DispatchActionName;
      readonly message: string;
    };

export type PodSealCommandState =
  | { readonly status: "idle" }
  | { readonly status: "preparing" }
  | { readonly status: "submitting" }
  | {
      readonly status: "error";
      readonly etag: string;
      readonly key: string | null;
      readonly storageKey: string | null;
      readonly message: string;
      readonly staleConflict?: boolean;
    }
  | { readonly status: "success"; readonly message: string };

type DispatchDriverIncidentsState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly items: readonly DispatchDriverIncidentSummary[] }
  | { readonly status: "error"; readonly message: string; readonly retryable: boolean };

export type DispatchPlannerState =
  | { readonly status: "idle" }
  | {
      readonly status: "loading";
      readonly id: string;
      readonly lease: PlatformSessionLease;
    }
  | {
      readonly status: "ready";
      readonly id: string;
      readonly lease: PlatformSessionLease;
      readonly readiness: DispatchReadinessResponse;
      readonly fulfillment: FulfillmentResponse;
      readonly etag: string | null;
      readonly delivery: FulfillmentDeliveryResponse | null;
      readonly deliveryEtag: string | null;
      readonly driverIncidents: DispatchDriverIncidentsState | null;
      readonly pod: FulfillmentPodResponse | null;
      readonly podEtag: string | null;
      readonly allocation: PhysicalAllocationResponse;
      readonly assignment: DriverAssignmentResponse | null;
      readonly assignmentEtag: string | null;
      readonly assignees: readonly DispatchAssigneeResponse[];
      readonly continuations: readonly ContinuationDeliveryResponse[];
      readonly outgoingCheck: DispatchOutgoingGoodsCheckSummaryResponse | null;
      readonly command: DispatchCommandState;
      readonly podCommand: PodSealCommandState;
    }
  | {
      readonly status: "error";
      readonly id: string;
      readonly lease: PlatformSessionLease;
      readonly message: string;
      readonly retryable: boolean;
    };

const SESSION_CHANGED_MESSAGE =
  "The active Platform context changed before dispatch work could be updated.";

/** Owns dispatch snapshots and the versioned plan, assignment, check and handoff commands. */
@Injectable()
export class PlatformDispatchPlannerStore {
  private readonly reads = inject(NexaFulfillmentReadinessApi);
  private readonly commands = inject(NexaFulfillmentDeliveryApi);
  private readonly retries = inject(NexaCommandRetryStore);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private requestVersion = 0;
  private readonly form = signal<DispatchFormDraft>(emptyDispatchDraft());
  private readonly snapshot = signal<DispatchPlannerState>({ status: "idle" });

  readonly state = computed<DispatchPlannerState>(() => {
    const current = this.snapshot();
    if (current.status === "idle") return current;
    if (this.sessions.isSessionLeaseCurrent(current.lease)) return current;
    return {
      status: "error",
      id: current.id,
      lease: current.lease,
      message: SESSION_CHANGED_MESSAGE,
      retryable: this.sessions.captureSessionLease() !== null,
    };
  });

  readonly canRead = computed(() => this.hasPermission("dispatch.read"));
  readonly canAssign = computed(() => this.hasPermission("dispatch.assign"));
  readonly canSchedule = computed(() => this.hasPermission("dispatch.schedule"));
  readonly canReadAssignees = computed(() =>
    this.hasPermission("logistics.read"),
  );
  readonly canCompleteHandoff = computed(() =>
    this.hasPermission("dispatch.complete"),
  );
  readonly continuationDate = signal("");
  readonly dispatchingContinuation = signal(false);
  readonly continuationError = signal("");

  clear(): void {
    this.requestVersion += 1;
    this.form.set(emptyDispatchDraft());
    this.clearContinuationForm();
    this.snapshot.set({ status: "idle" });
  }

  inspect(
    readiness: DispatchReadinessResponse,
    lease: PlatformSessionLease,
  ): void {
    const id = readiness.fulfillmentId;
    const requestVersion = ++this.requestVersion;
    if (!this.sessions.isSessionLeaseCurrent(lease)) {
      this.clear();
      return;
    }
    this.form.set(emptyDispatchDraft(id));
    this.clearContinuationForm();
    this.snapshot.set({ status: "loading", id, lease });
    this.loadDetails(readiness, lease, requestVersion);
  }

  inspectById(id: string, lease: PlatformSessionLease): void {
    if (!this.canRead() || !this.sessions.isSessionLeaseCurrent(lease)) return;
    this.form.set(emptyDispatchDraft(id));
    this.clearContinuationForm();
    this.reloadSnapshot(id, lease);
  }

  reload(): void {
    const current = this.state();
    if (current.status === "idle" || current.status === "loading") return;
    if (
      current.status === "ready" &&
      (current.command.status === "preparing" ||
        current.command.status === "submitting" ||
        this.dispatchingContinuation() ||
        this.isPodCommandLocked(current.podCommand))
    ) {
      return;
    }
    const { id, lease } = current;
    if (!this.sessions.isSessionLeaseCurrent(lease)) {
      this.clear();
      return;
    }
    this.reloadSnapshot(id, lease);
  }

  private reloadSnapshot(
    id: string,
    lease: PlatformSessionLease,
    command: DispatchCommandState = { status: "idle" },
    podCommand: PodSealCommandState = { status: "idle" },
  ): void {
    const requestVersion = ++this.requestVersion;
    this.snapshot.set({ status: "loading", id, lease });
    this.reads
      .getDispatchReadiness(id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (readiness) => {
          if (!this.isLoadCurrent(id, requestVersion, lease)) return;
          if (readiness.fulfillmentId !== id) {
            this.snapshot.set({
              status: "error",
              id,
              lease,
              message: "Dispatch readiness does not match the selected Fulfillment.",
              retryable: true,
            });
            return;
          }
          this.loadDetails(readiness, lease, requestVersion, command, podCommand);
        },
        error: (error: unknown) => this.loadFailed(id, lease, requestVersion, error),
      });
  }

  private loadDetails(
    readiness: DispatchReadinessResponse,
    lease: PlatformSessionLease,
    requestVersion: number,
    command: DispatchCommandState = { status: "idle" },
    podCommand: PodSealCommandState = { status: "idle" },
  ): void {
    const id = readiness.fulfillmentId;
    const deliveryDetails = (readiness.deliveryStatus === "PARTIAL"
      ? this.commands.listContinuations(id)
      : of<readonly ContinuationDeliveryResponse[]>([])
    ).pipe(switchMap((continuations) => {
      const current = continuations.filter(
        (continuation) => continuation.status !== "OPEN" && continuation.deliveryId !== null,
      ).at(-1);
      const deliveryId = current?.deliveryId ?? readiness.deliveryId;
      return forkJoin({
        continuations: of(continuations),
        deliveryId: of(deliveryId),
        delivery: deliveryId ? this.commands.getDelivery(deliveryId) : of(null),
        pod: deliveryId ? this.commands.getCurrentPod(deliveryId) : of(null),
      });
    }));
    forkJoin({
      fulfillment: this.reads.getFulfillment(id),
      allocation: this.reads.getPhysicalAllocation(id),
      assignment: this.commands.getCurrentDriverAssignment(id),
      outgoingCheck: this.commands.getCurrentDispatchOutgoingGoodsCheckSummary(id),
      deliveryDetails,
      assignees: this.canReadAssignees()
        ? this.commands.listDispatchAssignees()
        : of<readonly DispatchAssigneeResponse[]>([]),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ fulfillment, allocation, assignment, outgoingCheck, deliveryDetails, assignees }) => {
          if (!this.isLoadCurrent(id, requestVersion, lease)) return;
          const { deliveryId, delivery, pod, continuations } = deliveryDetails;
          if (
            fulfillment.body.id !== id ||
            fulfillment.body.version !== readiness.fulfillmentVersion ||
            fulfillment.body.physicalAllocationId !== allocation.body.allocationId ||
            allocation.body.allocationId !== readiness.physicalAllocationId ||
            allocation.body.version !== readiness.physicalAllocationVersion
          ) {
            this.snapshot.set({
              status: "error",
              id,
              lease,
              message:
                "The current Fulfillment and allocation do not match the dispatch readiness snapshot. Reload before continuing.",
              retryable: true,
            });
            return;
          }
          const deliveryBody = delivery?.body ?? null;
          const podBody = pod?.body ?? null;
          const deliveryEtag = deliveryBody
            ? versionEtag(delivery?.etag ?? null, deliveryBody.version)
            : null;
          const podEtag = podBody
            ? versionEtag(pod?.etag ?? null, podBody.deliveryVersion)
            : null;
          if (
            (deliveryId !== null &&
              (!deliveryBody ||
                deliveryBody.id !== deliveryId ||
                deliveryBody.fulfillmentId !== id)) ||
            (podBody !== null &&
              (!deliveryBody ||
                podBody.deliveryId !== deliveryBody.id ||
                podBody.deliveryVersion !== deliveryBody.version ||
                !podEtag ||
                podEtag !== deliveryEtag))
          ) {
            this.snapshot.set({
              status: "error",
              id,
              lease,
              message:
                "The Delivery and POD snapshots do not describe the same current Delivery version. Reload before continuing.",
              retryable: true,
            });
            return;
          }
          this.snapshot.set({
            status: "ready",
            id,
            lease,
            readiness,
            fulfillment: fulfillment.body,
            etag: versionEtag(fulfillment.etag, fulfillment.body.version),
            delivery: deliveryBody,
            deliveryEtag,
            driverIncidents: null,
            pod: podBody,
            podEtag,
            allocation: allocation.body,
            assignment: assignment?.body ?? null,
            assignmentEtag: assignment?.etag ?? null,
            assignees,
            continuations,
            outgoingCheck: outgoingCheck?.body ?? null,
            command,
            podCommand,
          });
          this.reloadDriverIncidents();
        },
        error: (error: unknown) => this.loadFailed(id, lease, requestVersion, error),
      });
  }

  reloadDriverIncidents(): void {
    const inspection = this.currentInspection();
    const delivery = inspection?.delivery;
    if (!inspection || !delivery || !this.canRead() || inspection.driverIncidents?.status === "loading") return;

    const { id, lease } = inspection;
    const requestVersion = this.requestVersion;
    const update = (driverIncidents: DispatchDriverIncidentsState): void => {
      if (!this.isCommandCurrent(id, requestVersion, lease) || !this.canRead()) return;
      this.snapshot.update((current) =>
        current.status === "ready" && current.delivery?.id === delivery.id
          ? { ...current, driverIncidents }
          : current,
      );
    };

    update({ status: "loading" });
    this.commands.listDispatchDriverIncidents(delivery.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (items) => update({ status: "ready", items }),
        error: (error: unknown) => {
          if (!this.isCommandCurrent(id, requestVersion, lease) ||
              this.currentInspection()?.delivery?.id !== delivery.id) return;
          this.handleSessionError(error, lease);
          const forbidden = error instanceof NexaApiError && error.kind === "forbidden";
          update({
            status: "error",
            message: forbidden
              ? "Driver incidents are unavailable in this dispatch scope."
              : "Driver incidents could not be loaded.",
            retryable: !forbidden,
          });
        },
      });
  }

  private clearContinuationForm(): void {
    this.continuationDate.set("");
    this.dispatchingContinuation.set(false);
    this.continuationError.set("");
  }

  canDispatchContinuation(
    dispatch: Extract<DispatchPlannerState, { status: "ready" }>,
    continuation: ContinuationDeliveryResponse,
  ): boolean {
    const driverId = this.formFor(dispatch.id).selectedDriverMembershipId;
    return this.canRead() && this.canAssign() && this.canSchedule() &&
      !this.dispatchingContinuation() && continuation.status === "OPEN" &&
      Number.isFinite(Date.parse(this.continuationDate())) &&
      dispatch.assignees.some((assignee) => assignee.id === driverId);
  }

  async dispatchContinuation(continuationId: string): Promise<void> {
    const state = this.currentInspection();
    if (!state || !this.sessions.isSessionLeaseCurrent(state.lease)) return;
    const continuation = state.continuations.find((item) => item.id === continuationId);
    if (!continuation || !this.canDispatchContinuation(state, continuation)) return;
    const etag = `"${continuation.version}"`;
    const body = {
      responsibleMembershipId: this.formFor(state.id).selectedDriverMembershipId,
      scheduledAt: new Date(this.continuationDate()).toISOString(),
    };
    const requestVersion = this.requestVersion;
    this.continuationError.set("");
    this.dispatchingContinuation.set(true);
    let reload = false;
    try {
      const identity = await fulfillmentCommandRetryIdentity(
        this.retries, this.sessions, state.lease, continuationId, "continuation-dispatch", etag, body,
      );
      if (!this.isCommandCurrent(state.id, requestVersion, state.lease)) return;
      if (!identity) {
        this.continuationError.set("This browser could not preserve a scoped retry key. Try again.");
        return;
      }
      const result = await firstValueFrom(this.commands.dispatchContinuation(
        state.id, continuationId, etag, identity.key, body,
      ).pipe(takeUntilDestroyed(this.destroyRef)));
      if (!this.isCommandCurrent(state.id, requestVersion, state.lease)) return;
      if (result.body.id !== continuationId || !result.body.deliveryId) {
        throw new Error("The continuation response did not match this delivery.");
      }
      this.retries.remove(identity.storageKey);
      this.continuationDate.set("");
      reload = true;
    } catch (error: unknown) {
      if (!this.isCommandCurrent(state.id, requestVersion, state.lease)) return;
      this.handleSessionError(error, state.lease);
      reload = isVersionConflictError(error);
      this.continuationError.set(error instanceof NexaApiError
        ? fulfillmentApiErrorMessage(error)
        : "We couldn't dispatch the remaining items. Your selections are still here.");
    } finally {
      if (this.isCommandCurrent(state.id, requestVersion, state.lease)) {
        this.dispatchingContinuation.set(false);
        if (reload) this.reload();
      }
    }
  }

  canStartContinuationTransit(
    state: Extract<DispatchPlannerState, { status: "ready" }>,
    continuation: ContinuationDeliveryResponse,
  ): boolean {
    return this.canRead() && this.canCompleteHandoff() &&
      !this.dispatchingContinuation() && state.delivery !== null &&
      state.delivery.id === continuation.deliveryId &&
      continuation.status === "DISPATCHED" &&
      (state.delivery.status === "DISPATCHED" || state.delivery.status === "FAILED") &&
      versionEtag(state.deliveryEtag, state.delivery.version) !== null;
  }

  async startContinuationTransit(continuationId: string): Promise<void> {
    const state = this.currentInspection();
    if (!state || !this.sessions.isSessionLeaseCurrent(state.lease)) return;
    const continuation = state.continuations.find((item) => item.id === continuationId);
    const delivery = state.delivery;
    const etag = delivery && versionEtag(state.deliveryEtag, delivery.version);
    if (!continuation || !delivery || !etag ||
        !this.canStartContinuationTransit(state, continuation)) return;

    const requestVersion = this.requestVersion;
    this.continuationError.set("");
    this.dispatchingContinuation.set(true);
    let reload = false;
    try {
      const identity = await fulfillmentCommandRetryIdentity(
        this.retries, this.sessions, state.lease, delivery.id, "continuation-transit", etag, null,
      );
      if (!this.isCommandCurrent(state.id, requestVersion, state.lease)) return;
      if (!identity) {
        this.continuationError.set("This browser could not preserve a scoped retry key. Try again.");
        return;
      }
      const result = await firstValueFrom(this.commands.startDeliveryTransit(
        delivery.id, etag, identity.key,
      ).pipe(takeUntilDestroyed(this.destroyRef)));
      if (!this.isCommandCurrent(state.id, requestVersion, state.lease)) return;
      if (result.body.id !== delivery.id || result.body.status !== "IN_TRANSIT") {
        throw new Error("The transit response did not match this delivery.");
      }
      this.retries.remove(identity.storageKey);
      reload = true;
    } catch (error: unknown) {
      if (!this.isCommandCurrent(state.id, requestVersion, state.lease)) return;
      this.handleSessionError(error, state.lease);
      reload = isVersionConflictError(error);
      this.continuationError.set(error instanceof NexaApiError
        ? fulfillmentApiErrorMessage(error)
        : "We couldn't confirm transit. Refresh the delivery before continuing.");
    } finally {
      if (this.isCommandCurrent(state.id, requestVersion, state.lease)) {
        this.dispatchingContinuation.set(false);
        if (reload) this.reload();
      }
    }
  }

  private loadFailed(
    id: string,
    lease: PlatformSessionLease,
    requestVersion: number,
    error: unknown,
  ): void {
    if (!this.isLoadCurrent(id, requestVersion, lease)) return;
    this.handleSessionError(error, lease);
    this.snapshot.set({
      status: "error",
      id,
      lease,
      message: fulfillmentApiErrorMessage(error),
      retryable: !(error instanceof NexaApiError && error.kind === "forbidden"),
    });
  }

  dispatchForm(fulfillmentId: string): DispatchFormDraft {
    return this.formFor(fulfillmentId);
  }

  setDispatchAssignee(value: string): void {
    const dispatch = this.currentInspection();
    if (!dispatch) return;
    this.form.set({
      ...this.formFor(dispatch.id),
      fulfillmentId: dispatch.id,
      selectedDriverMembershipId: value,
    });
  }

  setDispatchWindow(field: "windowStart" | "windowEnd", value: string): void {
    const dispatch = this.currentInspection();
    if (!dispatch) return;
    this.form.set({
      ...this.formFor(dispatch.id),
      fulfillmentId: dispatch.id,
      [field]: value,
    });
  }

  setDispatchWindowReason(value: string): void {
    const dispatch = this.currentInspection();
    if (!dispatch) return;
    this.form.set({
      ...this.formFor(dispatch.id),
      fulfillmentId: dispatch.id,
      windowReason: value,
    });
  }

  canAssignDriver(
    dispatch: Extract<DispatchPlannerState, { status: "ready" }>,
  ): boolean {
    const draft = this.formFor(dispatch.id);
    return (
      this.canRead() &&
      this.canAssign() &&
      this.canReadAssignees() &&
      versionEtag(dispatch.etag, dispatch.fulfillment.version) !== null &&
      dispatch.fulfillment.status === "READY_FOR_DISPATCH" &&
      dispatch.assignment === null &&
      dispatch.readiness.windowStart !== null &&
      dispatch.readiness.windowEnd !== null &&
      dispatch.assignees.some(
        (assignee) => assignee.id === draft.selectedDriverMembershipId,
      ) &&
      !this.isCommandLocked(dispatch.command)
    );
  }

  canPlanDispatchWindow(
    dispatch: Extract<DispatchPlannerState, { status: "ready" }>,
  ): boolean {
    const draft = this.formFor(dispatch.id);
    const start = parseLocalDateTime(draft.windowStart);
    const end = parseLocalDateTime(draft.windowEnd);
    return (
      this.canRead() &&
      this.canSchedule() &&
      versionEtag(dispatch.etag, dispatch.fulfillment.version) !== null &&
      dispatch.fulfillment.status === "READY_FOR_DISPATCH" &&
      dispatch.assignment === null &&
      dispatch.readiness.windowStart === null &&
      dispatch.readiness.windowEnd === null &&
      start !== null &&
      end !== null &&
      start < end &&
      draft.windowReason.trim().length > 0 &&
      !this.isCommandLocked(dispatch.command)
    );
  }

  canDispatch(
    dispatch: Extract<DispatchPlannerState, { status: "ready" }>,
  ): boolean {
    const assignment = dispatch.assignment;
    const check = dispatch.outgoingCheck;
    return (
      this.canRead() &&
      this.canCompleteHandoff() &&
      versionEtag(dispatch.etag, dispatch.fulfillment.version) !== null &&
      dispatch.fulfillment.status === "READY_FOR_DISPATCH" &&
      assignment?.current === true &&
      assignment.fulfillmentVersion === dispatch.fulfillment.version &&
      assignment.physicalAllocationId === dispatch.allocation.allocationId &&
      assignment.physicalAllocationVersion === dispatch.allocation.version &&
      check?.current === true &&
      check.matches === true &&
      check.fulfillmentVersion === dispatch.fulfillment.version &&
      check.physicalAllocationId === dispatch.allocation.allocationId &&
      check.physicalAllocationVersion === dispatch.allocation.version &&
      !check.openDiscrepancy &&
      !this.isCommandLocked(dispatch.command)
    );
  }

  canSealPod(
    dispatch: Extract<DispatchPlannerState, { status: "ready" }>,
  ): boolean {
    return (
      this.canRead() &&
      this.canCompleteHandoff() &&
      dispatch.delivery?.status === "DELIVERED" &&
      dispatch.pod?.status === "CAPTURED" &&
      dispatch.pod.deliveryId === dispatch.delivery.id &&
      dispatch.pod.deliveryVersion === dispatch.delivery.version &&
      versionEtag(dispatch.deliveryEtag, dispatch.delivery.version) !== null &&
      versionEtag(dispatch.podEtag, dispatch.pod.deliveryVersion) ===
        dispatch.deliveryEtag &&
      (dispatch.podCommand.status === "idle" ||
        (dispatch.podCommand.status === "error" &&
          dispatch.podCommand.staleConflict === true))
    );
  }

  isPodCommandLocked(command: PodSealCommandState): boolean {
    return command.status === "preparing" || command.status === "submitting";
  }

  sealPod(): Promise<boolean> {
    const dispatch = this.currentInspection();
    if (!dispatch || !this.canSealPod(dispatch)) return Promise.resolve(false);
    return this.preparePodSeal(dispatch);
  }

  async retryPodSeal(): Promise<boolean> {
    const current = this.state();
    if (
      current.status !== "ready" ||
      current.podCommand.status !== "error" ||
      !current.podCommand.key ||
      !current.podCommand.storageKey ||
      !current.deliveryEtag ||
      !this.canRead() ||
      !this.canCompleteHandoff() ||
      !this.sessions.isSessionLeaseCurrent(current.lease)
    ) {
      return false;
    }
    return this.sendPodSeal(
      current,
      current.podCommand.etag,
      current.podCommand.key,
      current.podCommand.storageKey,
      this.requestVersion,
    );
  }

  private async preparePodSeal(
    dispatch: Extract<DispatchPlannerState, { status: "ready" }>,
  ): Promise<boolean> {
    const etag = versionEtag(dispatch.deliveryEtag, dispatch.delivery?.version ?? -1);
    if (!etag || !dispatch.delivery || !this.canSealPod(dispatch)) return false;
    const requestVersion = this.requestVersion;
    this.setPodCommand(dispatch.id, { status: "preparing" });
    let identity;
    try {
      identity = await fulfillmentCommandRetryIdentity(
        this.retries,
        this.sessions,
        dispatch.lease,
        dispatch.delivery.id,
        "pod-seal",
        etag,
        {},
      );
    } catch {
      identity = null;
    }
    if (!this.isCommandCurrent(dispatch.id, requestVersion, dispatch.lease)) {
      return false;
    }
    if (!identity) {
      this.setPodCommand(dispatch.id, {
        status: "error",
        etag,
        key: null,
        storageKey: null,
        message:
          "This browser could not preserve a scoped retry key. The seal command was not sent.",
      });
      return false;
    }
    return this.sendPodSeal(
      dispatch,
      etag,
      identity.key,
      identity.storageKey,
      requestVersion,
    );
  }

  private async sendPodSeal(
    dispatch: Extract<DispatchPlannerState, { status: "ready" }>,
    etag: string,
    key: string,
    storageKey: string,
    requestVersion: number,
  ): Promise<boolean> {
    if (!this.isCommandCurrent(dispatch.id, requestVersion, dispatch.lease)) {
      return false;
    }
    const current = this.snapshot();
    if (
      current.status !== "ready" ||
      !current.delivery ||
      current.delivery.id !== dispatch.delivery?.id ||
      !this.canRead() ||
      !this.canCompleteHandoff()
    ) {
      return false;
    }
    this.setPodCommand(dispatch.id, { status: "submitting" });
    try {
      const response = await firstValueFrom(
        this.commands.sealPod(current.delivery.id, etag, key).pipe(
          takeUntilDestroyed(this.destroyRef),
        ),
      );
      if (!this.isCommandCurrent(dispatch.id, requestVersion, dispatch.lease)) {
        return false;
      }
      if (
        response.body.deliveryId !== current.delivery.id ||
        response.body.status !== "SEALED" ||
        versionEtag(response.etag, response.body.deliveryVersion) === null
      ) {
        this.setPodSealError(
          dispatch.id,
          etag,
          key,
          storageKey,
          "The API returned a seal response that did not match the current Delivery. Reload the current POD state.",
        );
        return false;
      }
      this.retries.remove(storageKey);
      const currentEtag = versionEtag(
        response.etag,
        response.body.deliveryVersion,
      );
      this.snapshot.update((state) =>
        state.status === "ready" && state.id === dispatch.id
          ? {
              ...state,
              delivery: { ...state.delivery!, version: response.body.deliveryVersion },
              deliveryEtag: currentEtag,
              pod: response.body,
              podEtag: currentEtag,
              readiness: {
                ...state.readiness,
                deliveryVersion: response.body.deliveryVersion,
              },
              podCommand: {
                status: "success",
                message: "The API sealed the proof of delivery.",
              },
            }
          : state,
      );
      return true;
    } catch (error: unknown) {
      if (!this.isCommandCurrent(dispatch.id, requestVersion, dispatch.lease)) {
        return false;
      }
      this.handleSessionError(error, dispatch.lease);
      if (isVersionConflictError(error)) {
        try {
          this.retries.remove(storageKey);
        } catch {
          // Keep conflict recovery working even if browser cleanup is unavailable.
        }
        this.reloadSnapshot(
          dispatch.id,
          dispatch.lease,
          { status: "idle" },
          {
            status: "error",
            etag,
            key: null,
            storageKey: null,
            staleConflict: true,
            message:
              "Another update changed this delivery version. The latest Delivery and POD state has been loaded; review before sealing again.",
          },
        );
        return false;
      }
      this.setPodSealError(
        dispatch.id,
        etag,
        key,
        storageKey,
        fulfillmentApiErrorMessage(error),
      );
      return false;
    }
  }

  private setPodCommand(id: string, command: PodSealCommandState): void {
    this.snapshot.update((current) =>
      current.status === "ready" && current.id === id
        ? { ...current, podCommand: command }
        : current,
    );
  }

  private setPodSealError(
    id: string,
    etag: string,
    key: string | null,
    storageKey: string | null,
    message: string,
  ): void {
    this.setPodCommand(id, {
      status: "error",
      etag,
      key,
      storageKey,
      message,
    });
  }

  isCommandLocked(command: DispatchCommandState): boolean {
    return (
      command.status === "preparing" ||
      command.status === "submitting" ||
      (command.status === "error" && !command.staleConflict)
    );
  }

  assignDriver(): Promise<boolean> {
    const dispatch = this.currentInspection();
    if (!dispatch || !this.canAssignDriver(dispatch)) return Promise.resolve(false);
    return this.execute("driver-assignment");
  }

  planDispatchWindow(): Promise<boolean> {
    const dispatch = this.currentInspection();
    if (!dispatch || !this.canPlanDispatchWindow(dispatch)) return Promise.resolve(false);
    return this.execute("dispatch-window-plan");
  }

  dispatchFulfillment(): Promise<boolean> {
    const dispatch = this.currentInspection();
    if (!dispatch || !this.canDispatch(dispatch)) return Promise.resolve(false);
    return this.execute("dispatch-handoff");
  }

  async execute(action: DispatchActionName): Promise<boolean> {
    const current = this.state();
    if (
      current.status !== "ready" ||
      !this.canExecute(action, current) ||
      !this.sessions.isSessionLeaseCurrent(current.lease) ||
      this.isCommandLocked(current.command)
    ) {
      return false;
    }
    const currentEtag = versionEtag(current.etag, current.fulfillment.version);
    if (!currentEtag) return false;
    const body = immutablePayload(this.commandPayload(action, current));
    if (body === null || !this.canExecute(action, current)) return false;
    const requestVersion = this.requestVersion;
    this.setCommand(current.id, { status: "preparing", action });
    let identity;
    try {
      identity = await fulfillmentCommandRetryIdentity(
        this.retries,
        this.sessions,
        current.lease,
        current.id,
        action,
        currentEtag,
        body,
      );
    } catch {
      identity = null;
    }
    if (!this.isCommandCurrent(current.id, requestVersion, current.lease)) {
      return false;
    }
    if (!identity) {
      this.setCommandError(
        current.id,
        action,
        body,
        currentEtag,
        null,
        null,
        "This browser could not preserve a scoped retry key. The command was not sent.",
      );
      return false;
    }
    return this.send(
      current.id,
      action,
      body,
      currentEtag,
      identity.key,
      identity.storageKey,
      current.lease,
      requestVersion,
    );
  }

  async retry(): Promise<boolean> {
    const current = this.state();
    if (
      current.status !== "ready" ||
      current.command.status !== "error" ||
      !current.command.key ||
      !current.command.storageKey ||
      !this.canExecute(current.command.action, current) ||
      !this.sessions.isSessionLeaseCurrent(current.lease)
    ) {
      return false;
    }
    return this.send(
      current.id,
      current.command.action,
      current.command.payload,
      current.command.etag,
      current.command.key,
      current.command.storageKey,
      current.lease,
      this.requestVersion,
    );
  }

  private canExecute(
    action: DispatchActionName,
    state: Extract<DispatchPlannerState, { status: "ready" }>,
  ): boolean {
    switch (action) {
      case "driver-assignment":
        return (
          this.canRead() &&
          this.canAssign() &&
          this.canReadAssignees() &&
          state.fulfillment.status === "READY_FOR_DISPATCH" &&
          state.assignment === null &&
          state.assignees.some(
            (assignee) =>
              assignee.id === this.formFor(state.id).selectedDriverMembershipId,
          )
        );
      case "dispatch-window-plan":
        return this.canRead() && this.canSchedule() && this.dispatchWindowRequest(state) !== null;
      case "dispatch-handoff":
        return this.canRead() && this.canCompleteHandoff() && this.dispatchRequest(state) !== null;
    }
  }

  private commandPayload(
    action: DispatchActionName,
    state: Extract<DispatchPlannerState, { status: "ready" }>,
  ): unknown {
    switch (action) {
      case "driver-assignment":
        return this.driverAssignmentRequest(state);
      case "dispatch-window-plan":
        return this.dispatchWindowRequest(state);
      case "dispatch-handoff":
        return this.dispatchRequest(state);
    }
  }

  private driverAssignmentRequest(
    state: Extract<DispatchPlannerState, { status: "ready" }>,
  ): AssignDriverRequest | null {
    const responsibleMembershipId = this.formFor(state.id).selectedDriverMembershipId;
    if (!state.assignees.some((assignee) => assignee.id === responsibleMembershipId)) {
      return null;
    }
    return {
      responsibleMembershipId,
      physicalAllocationId: state.allocation.allocationId,
      physicalAllocationVersion: state.allocation.version,
    };
  }

  private dispatchWindowRequest(
    state: Extract<DispatchPlannerState, { status: "ready" }>,
  ): DispatchWindowPlanRequest | null {
    if (
      state.fulfillment.status !== "READY_FOR_DISPATCH" ||
      state.assignment !== null ||
      state.readiness.windowStart !== null ||
      state.readiness.windowEnd !== null
    ) {
      return null;
    }
    const draft = this.formFor(state.id);
    const start = parseLocalDateTime(draft.windowStart);
    const end = parseLocalDateTime(draft.windowEnd);
    const reason = draft.windowReason.trim();
    if (!start || !end || start >= end || !reason) return null;
    return { windowStart: start.toISOString(), windowEnd: end.toISOString(), reason };
  }

  private dispatchRequest(
    state: Extract<DispatchPlannerState, { status: "ready" }>,
  ): DispatchRequest | null {
    const assignment = state.assignment;
    const check = state.outgoingCheck;
    if (
      state.fulfillment.status !== "READY_FOR_DISPATCH" ||
      assignment?.current !== true ||
      assignment.fulfillmentVersion !== state.fulfillment.version ||
      assignment.physicalAllocationId !== state.allocation.allocationId ||
      assignment.physicalAllocationVersion !== state.allocation.version ||
      check?.current !== true ||
      check.matches !== true ||
      check.fulfillmentVersion !== state.fulfillment.version ||
      check.physicalAllocationId !== state.allocation.allocationId ||
      check.physicalAllocationVersion !== state.allocation.version ||
      check.openDiscrepancy
    ) {
      return null;
    }
    return {
      physicalAllocationId: state.allocation.allocationId,
      physicalAllocationVersion: state.allocation.version,
      driverAssignmentId: assignment.id,
      driverAssignmentVersion: assignment.fulfillmentVersion,
      outgoingGoodsCheckId: check.id,
    };
  }

  private formFor(fulfillmentId: string): DispatchFormDraft {
    const current = this.form();
    return current.fulfillmentId === fulfillmentId
      ? current
      : emptyDispatchDraft(fulfillmentId);
  }

  private currentInspection():
    | Extract<DispatchPlannerState, { status: "ready" }>
    | null {
    const current = this.state();
    return current.status === "ready" ? current : null;
  }

  private async send(
    fulfillmentId: string,
    action: DispatchActionName,
    payload: unknown,
    etag: string,
    key: string,
    storageKey: string,
    lease: PlatformSessionLease,
    requestVersion: number,
  ): Promise<boolean> {
    if (!this.isCommandCurrent(fulfillmentId, requestVersion, lease)) return false;
    const current = this.snapshot();
    if (current.status !== "ready" || !this.canExecute(action, current)) return false;
    this.setCommand(fulfillmentId, { status: "submitting", action });
    try {
      const result = await firstValueFrom(
        this.commandRequest(fulfillmentId, action, etag, key, payload).pipe(
          takeUntilDestroyed(this.destroyRef),
        ),
      );
      if (!this.isCommandCurrent(fulfillmentId, requestVersion, lease)) return false;
      const responseFulfillmentId =
        action === "dispatch-handoff"
          ? (result.body as FulfillmentResponse).id
          : (result.body as { readonly fulfillmentId: string }).fulfillmentId;
      if (responseFulfillmentId !== fulfillmentId) {
        this.setCommandError(
          fulfillmentId,
          action,
          payload,
          etag,
          key,
          storageKey,
          "The API response did not match this fulfillment. Reload dispatch state before continuing.",
        );
        return false;
      }
      this.retries.remove(storageKey);
      this.applyCommandResult(action, result.body, result.etag);
      if (action === "dispatch-handoff") {
        const deliveryId = (result.body as FulfillmentResponse).deliveryId;
        if (deliveryId) {
          this.refreshDeliverySnapshot(fulfillmentId, deliveryId, lease, requestVersion);
        }
      }
      return true;
    } catch (error: unknown) {
      if (!this.isCommandCurrent(fulfillmentId, requestVersion, lease)) return false;
      this.handleSessionError(error, lease);
      if (isVersionConflictError(error)) {
        try {
          this.retries.remove(storageKey);
        } catch {
          // Keep conflict recovery working even if browser cleanup is unavailable.
        }
        this.reloadSnapshot(fulfillmentId, lease, {
          status: "error",
          action,
          payload,
          etag,
          key: null,
          storageKey: null,
          staleConflict: true,
          message:
            "Another update changed this dispatch version. The latest state has been loaded; review your draft and submit again deliberately if this action still applies.",
        });
        return false;
      }
      this.setCommandError(
        fulfillmentId,
        action,
        payload,
        etag,
        key,
        storageKey,
        fulfillmentApiErrorMessage(error),
      );
      return false;
    }
  }

  private commandRequest(
    fulfillmentId: string,
    action: DispatchActionName,
    etag: string,
    key: string,
    payload: unknown,
  ): Observable<DispatchCommandResponse> {
    switch (action) {
      case "driver-assignment":
        return this.commands.assignDriver(
          fulfillmentId,
          etag,
          key,
          payload as AssignDriverRequest,
        );
      case "dispatch-window-plan":
        return this.commands.planDispatchWindow(
          fulfillmentId,
          etag,
          key,
          payload as DispatchWindowPlanRequest,
        );
      case "dispatch-handoff":
        return this.commands.dispatch(
          fulfillmentId,
          etag,
          key,
          payload as DispatchRequest,
        );
    }
  }

  private applyCommandResult(
    action: DispatchActionName,
    body: DispatchCommandResponse["body"],
    etag: string | null,
  ): void {
    this.snapshot.update((current) => {
      if (current.status !== "ready") return current;
      let updated = current;
      switch (action) {
        case "driver-assignment": {
          const assignment = body as DriverAssignmentResponse;
          const currentEtag = versionEtag(etag, assignment.fulfillmentVersion);
          updated = {
            ...updated,
            assignment,
            assignmentEtag: currentEtag,
            etag: currentEtag,
            fulfillment: {
              ...updated.fulfillment,
              version: assignment.fulfillmentVersion,
            },
            outgoingCheck: updated.outgoingCheck
              ? { ...updated.outgoingCheck, current: false }
              : null,
          };
          break;
        }
        case "dispatch-window-plan": {
          const plan = body as DispatchWindowPlanResponse;
          const currentEtag = versionEtag(etag, plan.fulfillmentVersion);
          updated = {
            ...updated,
            etag: currentEtag,
            fulfillment: {
              ...updated.fulfillment,
              version: plan.fulfillmentVersion,
            },
            readiness: {
              ...updated.readiness,
              fulfillmentVersion: plan.fulfillmentVersion,
              windowStart: plan.windowStart,
              windowEnd: plan.windowEnd,
              windowSource: "DISPATCH_PLAN",
            },
          };
          break;
        }
        case "dispatch-handoff": {
          const fulfillment = body as FulfillmentResponse;
          updated = {
            ...updated,
            fulfillment,
            etag: versionEtag(etag, fulfillment.version),
            readiness: {
              ...updated.readiness,
              fulfillmentStatus: fulfillment.status,
              fulfillmentVersion: fulfillment.version,
              deliveryId: fulfillment.deliveryId ?? updated.readiness.deliveryId,
              deliveryStatus: fulfillment.deliveryStatus ?? updated.readiness.deliveryStatus,
              deliveryVersion:
                fulfillment.deliveryId != null
                  ? fulfillment.deliveryVersion
                  : updated.readiness.deliveryVersion,
            },
          };
          break;
        }
      }
      return {
        ...updated,
        command: {
          status: "success",
          action,
          message: dispatchActionSuccessMessage(action),
        },
      };
    });
  }

  private setCommand(
    id: string,
    command: DispatchCommandState,
  ): void {
    this.snapshot.update((current) =>
      current.status === "ready" && current.id === id
        ? { ...current, command }
        : current,
    );
  }

  private refreshDeliverySnapshot(
    fulfillmentId: string,
    deliveryId: string,
    lease: PlatformSessionLease,
    requestVersion: number,
  ): void {
    forkJoin({
      delivery: this.commands.getDelivery(deliveryId),
      pod: this.commands.getCurrentPod(deliveryId),
    })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: ({ delivery, pod }) => {
          if (!this.isCommandCurrent(fulfillmentId, requestVersion, lease)) return;
          if (delivery.body.id !== deliveryId || delivery.body.fulfillmentId !== fulfillmentId) return;
          if (pod && pod.body.deliveryId !== deliveryId) return;
          const changedDelivery = this.currentInspection()?.delivery?.id !== deliveryId;
          this.snapshot.update((current) => {
            if (current.status !== "ready" || current.id !== fulfillmentId) return current;
            return {
              ...current,
              readiness: {
                ...current.readiness,
                deliveryId: delivery.body.id,
                deliveryStatus: delivery.body.status,
                deliveryVersion: delivery.body.version,
              },
              delivery: delivery.body,
              deliveryEtag: versionEtag(delivery.etag, delivery.body.version),
              driverIncidents: changedDelivery ? null : current.driverIncidents,
              pod: pod?.body ?? null,
              podEtag: pod ? versionEtag(pod.etag, pod.body.deliveryVersion) : null,
            };
          });
          if (changedDelivery) this.reloadDriverIncidents();
        },
        error: () => {
          // Keep confirmed handoff state; operator can still use "Refresh dispatch details".
        },
      });
  }

  private setCommandError(
    id: string,
    action: DispatchActionName,
    payload: unknown,
    etag: string,
    key: string | null,
    storageKey: string | null,
    message: string,
  ): void {
    this.setCommand(id, {
      status: "error",
      action,
      payload,
      etag,
      key,
      storageKey,
      message,
    });
  }

  private hasPermission(permission: string): boolean {
    const current = this.sessions.state();
    return (
      current.status === "authenticated" &&
      current.session.membership?.permissions?.includes(permission) === true
    );
  }

  private isLoadCurrent(
    id: string,
    version: number,
    lease: PlatformSessionLease,
  ): boolean {
    const current = this.snapshot();
    return (
      !this.destroyRef.destroyed &&
      version === this.requestVersion &&
      current.status === "loading" &&
      current.id === id &&
      current.lease.epoch === lease.epoch &&
      this.sessions.isSessionLeaseCurrent(lease)
    );
  }

  private isCommandCurrent(
    id: string,
    version: number,
    lease: PlatformSessionLease,
  ): boolean {
    const current = this.snapshot();
    return (
      !this.destroyRef.destroyed &&
      version === this.requestVersion &&
      current.status === "ready" &&
      current.id === id &&
      current.lease.epoch === lease.epoch &&
      this.sessions.isSessionLeaseCurrent(lease)
    );
  }

  private handleSessionError(
    error: unknown,
    lease: PlatformSessionLease,
  ): void {
    if (!(error instanceof NexaApiError)) return;
    if (error.kind === "unauthenticated") {
      if (this.sessions.expireSessionIfCurrent(lease)) {
        void this.router.navigate(["/sign-in"], {
          queryParams: { returnUrl: this.router.url },
        });
      }
      return;
    }
    if (
      error.kind === "forbidden" &&
      error.problem?.code === "ACCESS_CONTEXT_INVALID" &&
      this.sessions.invalidateContextIfCurrent(lease)
    ) {
      void this.router.navigate(["/sign-in"], {
        queryParams: { returnUrl: this.router.url },
      });
    }
  }
}

type DispatchCommandResponse = {
  readonly body:
    | DriverAssignmentResponse
    | DispatchWindowPlanResponse
    | FulfillmentResponse;
  readonly etag: string | null;
};

function parseLocalDateTime(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/u.test(value)) return null;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function versionEtag(etag: string | null, version: number): string | null {
  if (!etag || !Number.isSafeInteger(version) || version < 0) return null;
  return etag === `"${version}"` ? etag : null;
}

function immutablePayload(payload: unknown): unknown {
  return payload === null ? null : JSON.parse(JSON.stringify(payload));
}

function dispatchActionSuccessMessage(action: DispatchActionName): string {
  switch (action) {
    case "driver-assignment":
      return "The API recorded the current Logistics assignment.";
    case "dispatch-window-plan":
      return "The API recorded the dispatch window. Assign a driver after planning.";
    case "dispatch-handoff":
      return "The API recorded handoff to the assigned driver.";
  }
}
