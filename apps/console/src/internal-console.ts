import { ChangeDetectionStrategy, Component, computed, OnDestroy, OnInit, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';

interface Onboarding {
  registrationId: string | null;
  registrationStatus: string | null;
  tenantId: string | null;
  workspaceId: string | null;
  provisioningStatus: string | null;
  attemptCount: number | null;
  registryLifecycleState: string | null;
  updatedAt: string;
}
type OnboardingResult =
  | { status: 'available'; rows: readonly Onboarding[]; lastSuccess: string }
  | { status: 'unavailable'; lastSuccess: string | null };
interface OnboardingSummary {
  observedAt: string;
  total: number;
  pending: number;
  processing: number;
  ready: number;
  attention: number;
}
interface OperationsSummary {
  observedAt: string;
  incidentWindowStart: string;
  databases: { total: number; ready: number; provisioning: number; suspended: number; failed: number };
  incidents: { open: number; openedInWindow: number; resolvedInWindow: number };
}
interface Support {
  id: string;
  tenantId: string;
  workspaceId: string;
  resourceId: string;
  requestedByOperatorId: string;
  approvedByOperatorId: string | null;
  status: string;
  expiresAt: string;
}
interface Order { status: string; total: number; currency: string; version: number; }
type ServiceState = 'UP' | 'DOWN' | 'UNKNOWN';
interface RuntimeHealth {
  observedAt: string;
  api: ServiceState;
  database: ServiceState;
  traffic: { responses: number; serverErrors: number } | null;
}
const incidentComponents = {
  API: 'API', CENTRAL_DATABASE: 'Base central', PROVISIONING: 'Aprovisionamiento',
} as const;
type IncidentComponent = keyof typeof incidentComponents;
interface ServiceIncident {
  id: string;
  component: IncidentComponent;
  state: 'OPEN' | 'RESOLVED';
  openedByOperatorId: string;
  openedAt: string;
  resolvedByOperatorId: string | null;
  resolvedAt: string | null;
}

const consoleApi = '/api/v1/internal/console';
const consoleRequestTimeoutMs = 8000;
const serviceLabels: Readonly<Record<ServiceState, string>> = {
  UP: 'Disponible', DOWN: 'Requiere atención', UNKNOWN: 'Sin datos',
};
const labels: Readonly<Record<string, string>> = {
  AWAITING_OWNER_CONSENT: 'Pendiente de consentimiento',
  AWAITING_INDEPENDENT_APPROVAL: 'Pendiente de otro operador',
  APPROVED: 'Aprobado', EXPIRED: 'Vencido', REVOKED: 'Revocado',
};
const onboardingLabels: Readonly<Record<string, string>> = {
  DRAFT: 'Borrador', PENDING_ACTIVATION: 'Pendiente de activación', ACTIVE: 'Activa',
  REJECTED: 'Rechazada', SUSPENDED: 'Suspendido', UNBOUND: 'Sin vincular',
  PROVISIONING: 'En aprovisionamiento', PENDING: 'Pendiente', LEASED: 'En proceso',
  FAILED: 'Fallido', READY: 'Listo',
};

function validRuntimeHealth(value: RuntimeHealth): RuntimeHealth | null {
  if (!value || typeof value.observedAt !== 'string' || !Number.isFinite(Date.parse(value.observedAt))
      || !Object.hasOwn(serviceLabels, value.api) || !Object.hasOwn(serviceLabels, value.database)) return null;
  const traffic = value.traffic;
  if (traffic !== null && (!traffic || !Number.isSafeInteger(traffic.responses)
      || !Number.isSafeInteger(traffic.serverErrors) || traffic.responses < 1
      || traffic.serverErrors < 0 || traffic.serverErrors > traffic.responses)) return null;
  return value;
}

function validOnboardingSummary(value: OnboardingSummary): OnboardingSummary | null {
  if (!value || typeof value.observedAt !== 'string' || !Number.isFinite(Date.parse(value.observedAt))) return null;
  const { total, pending, processing, ready, attention } = value;
  const counts = [total, pending, processing, ready, attention];
  if (counts.some(count => !Number.isSafeInteger(count) || count < 0)
      || total !== pending + processing + ready + attention) return null;
  return value;
}

function validOperationsSummary(value: OperationsSummary): OperationsSummary | null {
  if (!value?.databases || !value.incidents
      || typeof value.observedAt !== 'string' || typeof value.incidentWindowStart !== 'string') return null;
  const observed = Date.parse(value.observedAt);
  const start = Date.parse(value.incidentWindowStart);
  if (!Number.isFinite(observed) || !Number.isFinite(start) || start >= observed) return null;
  const { total, ready, provisioning, suspended, failed } = value.databases;
  const { open, openedInWindow, resolvedInWindow } = value.incidents;
  const counts = [total, ready, provisioning, suspended, failed, open, openedInWindow, resolvedInWindow];
  if (counts.some(count => !Number.isSafeInteger(count) || count < 0)
      || total !== ready + provisioning + suspended + failed) return null;
  return value;
}

@Component({
  selector: 'nexa-console', changeDetection: ChangeDetectionStrategy.OnPush, imports: [DatePipe, DecimalPipe, FormsModule],
  templateUrl: './internal-console.html',
  host: { '(document:visibilitychange)': 'visibilityChanged()', '(window:pagehide)': 'clearDetail()' },
})
export class InternalConsole implements OnInit, OnDestroy {
  protected readonly onboardingResult = signal<OnboardingResult | null>(null);
  protected readonly onboardingSummary = signal<OnboardingSummary | null>(null);
  protected readonly operationsSummary = signal<OperationsSummary | null>(null);
  protected readonly runtimeHealth = signal<RuntimeHealth | null>(null);
  protected readonly serviceLabels = serviceLabels;
  protected readonly incidents = signal<readonly ServiceIncident[] | null>(null);
  protected readonly incidentComponents = incidentComponents;
  private readonly openIncidentComponents = computed(() => new Set(
    this.incidents()?.filter(row => row.state === 'OPEN').map(row => row.component),
  ));
  protected readonly availableIncidentComponents = computed(() =>
    (Object.keys(incidentComponents) as IncidentComponent[])
      .filter(component => !this.openIncidentComponents().has(component)),
  );
  protected readonly incidentBusy = signal(false);
  protected readonly incidentProblem = signal('');
  protected readonly incidentNotice = signal('');
  protected readonly confirmResolution = signal<string | null>(null);
  protected incidentComponent: IncidentComponent | '' = '';
  private pendingIncident: { id: string; component: IncidentComponent } | null = null;
  private readonly onboarding = computed(() => {
    const result = this.onboardingResult();
    return result?.status === 'available' ? result.rows : [];
  });
  protected readonly onboardingSearch = signal('');
  protected readonly provisioningFilter = signal('');
  private readonly provisioningOptions = [
    { value: '', label: 'Recientes', icon: 'pi-list' },
    { value: 'PENDING', label: 'Pendientes', icon: 'pi-clock' },
    { value: 'LEASED', label: 'En proceso', icon: 'pi-sync' },
    { value: 'READY', label: 'Listas', icon: 'pi-check-circle' },
    { value: 'FAILED', label: 'Con error', icon: 'pi-exclamation-circle' },
    { value: 'none', label: 'Sin tarea', icon: 'pi-folder-open' },
  ] as const;
  protected readonly provisioningCards = computed(() => {
    const rows = this.onboarding();
    const counts = new Map<string, number>();
    for (const row of rows) {
      const key = row.provisioningStatus ?? 'none';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return this.provisioningOptions.map(option => ({
      ...option,
      count: option.value ? counts.get(option.value) ?? 0 : rows.length,
    }));
  });
  protected readonly onboardingStatus = (status: string) => onboardingLabels[status] ?? status;
  protected readonly filteredOnboarding = computed(() => {
    const search = this.onboardingSearch().trim().toLowerCase();
    const filter = this.provisioningFilter();
    return this.onboarding().filter(entry => {
      const matchesState = filter === '' ||
        (filter === 'attention' ? this.needsAttention(entry) : (entry.provisioningStatus ?? 'none') === filter);
      const matchesSearch = !search || [entry.registrationId, entry.tenantId, entry.workspaceId]
        .some(id => id?.toLowerCase().includes(search));
      return matchesState && matchesSearch;
    });
  });
  protected readonly requests = signal<readonly Support[]>([]);
  protected readonly onboardingAttention = computed(() =>
    this.onboarding().filter(entry => this.needsAttention(entry)).length,
  );
  protected readonly pendingReview = computed(() =>
    this.requests().filter(row => this.active(row) &&
      row.status === 'AWAITING_INDEPENDENT_APPROVAL' &&
      row.requestedByOperatorId !== this.operator()),
  );
  protected readonly onlyPendingReview = signal(false);
  protected readonly visibleRequests = computed(() =>
    this.onlyPendingReview() ? this.pendingReview() : this.requests(),
  );
  protected readonly operator = signal('');
  protected readonly order = signal<{ requestId: string; detail: Order } | null>(null);
  protected readonly busy = signal(false);
  protected readonly supportReady = signal(false);
  protected readonly problem = signal('');
  protected readonly notice = signal('');
  protected readonly now = signal(Date.now());
  protected readonly statusLabel = (value: string) => labels[value] ?? value;
  protected tenant = '';
  protected workspace = '';
  protected salesOrder = '';
  protected minutes = 30;
  private clock?: ReturnType<typeof setInterval>;
  private detailGeneration = 0;
  private nextReviewAt = 0;

  ngOnInit() {
    void this.run();
    this.clock = setInterval(() => {
      const now = Date.now();
      const lastUpdate = this.now();
      const requests = this.requests();
      if (requests.some(row => {
        const expiry = Date.parse(row.expiresAt);
        return expiry > lastUpdate && expiry <= now;
      })) this.now.set(now);
      const selected = this.order();
      if (!selected) return;
      const row = requests.find(item => item.id === selected.requestId);
      if (document.hidden || !row || !this.canRead(row)) this.clearDetail();
      else if (now >= this.nextReviewAt) void this.reviewGrant(selected.requestId);
    }, 1000);
  }
  ngOnDestroy() { clearInterval(this.clock); this.clearDetail(); }
  protected visibilityChanged() { if (document.hidden) this.clearDetail(); }
  protected clearDetail() { this.detailGeneration++; this.order.set(null); }
  protected active(row: Support): boolean { return this.now() < Date.parse(row.expiresAt); }

  private needsAttention(entry: Onboarding): boolean {
    return entry.provisioningStatus === 'FAILED' ||
      (entry.provisioningStatus === 'READY' && entry.registryLifecycleState !== 'READY');
  }

  protected showAttention(): void {
    if (this.onboardingResult()?.status !== 'available') return;
    this.onboardingSearch.set('');
    this.provisioningFilter.set('attention');
  }

  private canRead(row: Support) {
    return row.status === 'APPROVED' && row.requestedByOperatorId === this.operator() && Date.now() < Date.parse(row.expiresAt);
  }

  private async reviewGrant(id: string) {
    const generation = this.detailGeneration;
    this.nextReviewAt = Infinity;
    try {
      const requests = await this.json<Support[]>(consoleApi + '/support-requests', 'GET', undefined, AbortSignal.timeout(4000));
      if (generation !== this.detailGeneration) return;
      this.now.set(Date.now());
      if (!Array.isArray(requests)) throw new Error('Invalid support list');
      const grant = requests.find(row => row.id === id);
      this.requests.set(requests);
      if (!grant || !this.canRead(grant)) this.clearDetail();
      else this.nextReviewAt = Date.now() + 5000;
    } catch (error) {
      if (generation !== this.detailGeneration) return;
      if (this.isAccessDenied(error)) {
        this.denyOperatorAccess();
        return;
      }
      this.clearDetail();
      this.supportReady.set(false);
      this.requests.set([]);
      this.problem.set('No se pudo confirmar el permiso de lectura. Actualiza la lista.');
    }
  }

  private async json<T>(
    path: string,
    method = 'GET',
    body?: object,
    signal = AbortSignal.timeout(consoleRequestTimeoutMs),
  ): Promise<T> {
    const response = await fetch(path, {
      method, mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
      headers: { 'X-Nexa-Console': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }

  private isAccessDenied(error: unknown): boolean {
    return error instanceof Error && ['401', '403'].includes(error.message);
  }

  protected async run(action?: () => Promise<void>) {
    if (this.busy() || this.incidentBusy()) return;
    this.busy.set(true);
    this.problem.set('');
    this.notice.set('');
    this.clearDetail();
    this.onboardingSummary.set(null);
    this.operationsSummary.set(null);
    this.runtimeHealth.set(null);
    try {
      if (action) await action();
      const deadline = AbortSignal.timeout(consoleRequestTimeoutMs);
      const [identity, onboarding, summary, operations, requests, health, incidents] = await Promise.allSettled([
        this.json<{operatorId: string}>('/operator', 'GET', undefined, deadline),
        this.json<Onboarding[]>(consoleApi + '/onboarding', 'GET', undefined, deadline),
        this.json<OnboardingSummary>(consoleApi + '/onboarding-summary', 'GET', undefined, deadline),
        this.json<OperationsSummary>(consoleApi + '/operations-summary', 'GET', undefined, deadline),
        this.json<Support[]>(consoleApi + '/support-requests', 'GET', undefined, deadline),
        this.json<RuntimeHealth>(consoleApi + '/runtime-health', 'GET', undefined, deadline),
        this.json<ServiceIncident[]>(consoleApi + '/service-incidents', 'GET', undefined, deadline),
      ]);
      for (const result of [identity, onboarding, summary, operations, requests, health, incidents]) {
        if (result.status === 'rejected' && this.isAccessDenied(result.reason)) throw result.reason;
      }
      if (identity.status === 'rejected') throw identity.reason;
      if (typeof identity.value?.operatorId !== 'string' || !identity.value.operatorId) {
        throw new Error('Operator identity missing');
      }
      const sameOperator = this.operator() === identity.value.operatorId;
      const lastSuccess = sameOperator ? this.onboardingResult()?.lastSuccess ?? null : null;
      if (!sameOperator && this.operator()) this.clearOperatorContext();
      this.operator.set(identity.value.operatorId);
      this.now.set(Date.now());
      if (summary.status === 'fulfilled') this.onboardingSummary.set(validOnboardingSummary(summary.value));
      if (operations.status === 'fulfilled') this.operationsSummary.set(validOperationsSummary(operations.value));
      if (health.status === 'fulfilled') this.runtimeHealth.set(validRuntimeHealth(health.value));
      this.incidents.set(incidents.status === 'fulfilled' && Array.isArray(incidents.value) ? incidents.value : null);
      if (!this.incidents()?.some(row => row.id === this.confirmResolution() && row.state === 'OPEN')) {
        this.confirmResolution.set(null);
      }
      if (this.pendingIncident && this.incidents()?.some(row => row.id === this.pendingIncident?.id)) {
        this.pendingIncident = null;
      }
      if (this.incidentComponent && !this.availableIncidentComponents().includes(this.incidentComponent)) {
        this.incidentComponent = '';
      }
      this.onboardingResult.set(onboarding.status === 'fulfilled' && Array.isArray(onboarding.value)
        ? { status: 'available', rows: onboarding.value, lastSuccess: new Date(this.now()).toISOString() }
        : { status: 'unavailable', lastSuccess });
      if (requests.status === 'rejected' || !Array.isArray(requests.value)) {
        this.clearDetail();
        this.supportReady.set(false);
        this.requests.set([]);
        this.problem.set('No se pudo actualizar la lista de soporte temporal.');
        return;
      }
      this.requests.set(requests.value);
      const detail = this.order();
      if (detail && !requests.value.some(row => row.id === detail.requestId && this.canRead(row))) this.clearDetail();
      this.supportReady.set(true);
    } catch (error) {
      if (this.isAccessDenied(error)) {
        this.denyOperatorAccess();
      } else {
        this.clearOperatorContext();
        this.problem.set('No se pudo confirmar la operación. Actualiza la lista antes de volver a intentarlo.');
      }
    } finally { this.busy.set(false); }
  }

  private denyOperatorAccess(): void {
    this.clearOperatorContext();
    this.problem.set('La identidad de operador no tiene acceso a esta operación.');
  }

  private clearOperatorContext(): void {
    this.notice.set('');
    this.clearDetail();
    this.operator.set('');
    this.supportReady.set(false);
    this.requests.set([]);
    this.onboardingResult.set(null);
    this.onboardingSummary.set(null);
    this.operationsSummary.set(null);
    this.runtimeHealth.set(null);
    this.incidents.set(null);
    this.pendingIncident = null;
    this.incidentComponent = '';
    this.confirmResolution.set(null);
    this.incidentProblem.set('');
    this.incidentNotice.set('');
    this.onboardingSearch.set('');
    this.provisioningFilter.set('');
    this.onlyPendingReview.set(false);
    this.tenant = '';
    this.workspace = '';
    this.salesOrder = '';
  }

  protected useCompanyForSupport(entry: Onboarding): void {
    if (!entry.tenantId || !entry.workspaceId || !this.supportReady() || this.busy()) return;
    this.tenant = entry.tenantId;
    this.workspace = entry.workspaceId;
    this.salesOrder = '';
  }

  protected async openIncident() {
    const component = this.incidentComponent;
    if (!component || !this.availableIncidentComponents().includes(component)) return;
    if (this.pendingIncident?.component !== component) {
      this.pendingIncident = { id: crypto.randomUUID(), component };
    }
    if (await this.changeIncident('', this.pendingIncident, 'Incidencia abierta.')) {
      this.pendingIncident = null;
      this.incidentComponent = '';
    }
  }

  protected async resolveIncident(incident: ServiceIncident) {
    if (this.confirmResolution() !== incident.id) return;
    if (await this.changeIncident('/' + encodeURIComponent(incident.id) + '/resolution', undefined, 'Incidencia resuelta.')) {
      this.confirmResolution.set(null);
    }
  }

  private async changeIncident(path: string, body: object | undefined, notice: string): Promise<boolean> {
    if (this.incidentBusy() || this.busy() || !this.incidents()) return false;
    this.incidentBusy.set(true);
    this.incidentProblem.set('');
    this.incidentNotice.set('');
    try {
      await this.json(consoleApi + '/service-incidents' + path, 'POST', body);
    } catch (error) {
      if (this.isAccessDenied(error)) {
        this.denyOperatorAccess();
      } else if (error instanceof Error && ['404', '409'].includes(error.message)) {
        this.incidentBusy.set(false);
        await this.run();
        this.incidentProblem.set('El estado cambió. Revisa la lista actualizada.');
      } else {
        this.incidentProblem.set('No se pudo confirmar el cambio. Puedes volver a intentarlo.');
      }
      return false;
    } finally {
      this.incidentBusy.set(false);
    }
    await this.run();
    if (this.operator()) this.incidentNotice.set(notice);
    return true;
  }

  protected create() {
    if (!this.supportReady() || !Number.isInteger(this.minutes) || this.minutes < 1 || this.minutes > 60) return;
    void this.run(async () => {
      await this.json(consoleApi + '/support-requests', 'POST', {
        tenantId: this.tenant.trim(), workspaceId: this.workspace.trim(), salesOrderId: this.salesOrder.trim(),
        expiresAt: new Date(Date.now() + this.minutes * 60_000).toISOString(),
      });
      this.salesOrder = '';
      this.notice.set('Solicitud registrada. El Company Owner puede revisarla en su espacio.');
    });
  }
  protected update(row: Support, action: 'approval' | 'revocation') {
    void this.run(async () => {
      await this.json(consoleApi + '/support-requests/' + encodeURIComponent(row.id) + '/' + action, 'POST');
      this.notice.set(action === 'approval' ? 'Aprobación registrada.' : 'Acceso revocado.');
    });
  }
  protected view(row: Support) {
    void this.run(async () => {
      const generation = this.detailGeneration;
      const detail = await this.json<Order>(consoleApi + '/support-requests/' + encodeURIComponent(row.id) + '/sales-order');
      if (generation === this.detailGeneration && !document.hidden && this.canRead(row)) {
        this.nextReviewAt = Date.now() + 5000;
        this.order.set({requestId: row.id, detail});
      }
    });
  }
}
