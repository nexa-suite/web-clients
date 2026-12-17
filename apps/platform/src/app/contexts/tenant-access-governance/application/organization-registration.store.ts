import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { NexaApiError, type RegistrationSnapshot } from '@nexa/api';
import {
  OrganizationRegistrationPort, REGISTRATION_TERMS_PUBLICATION,
} from './organization-registration.port';

type PendingRegistrationCommand = Readonly<{
  step: number | 'submit';
  values: Readonly<Record<string, unknown>>;
  etag: string;
  key: string;
}>;

/** Holds resume authority and exact command retries in memory. */
@Injectable()
export class OrganizationRegistrationStore {
  private readonly api = inject(OrganizationRegistrationPort);
  readonly terms = inject(REGISTRATION_TERMS_PUBLICATION);
  private resumeToken: string | null = null;
  private etag = '';
  private pending: PendingRegistrationCommand | null = null;
  private readonly snapshot = signal<RegistrationSnapshot | null>(null);
  private readonly slugConflict = signal('');
  readonly draft = computed(() => this.snapshot()?.draft ?? null);
  readonly busy = signal(false);
  readonly creationUnknown = signal(false);
  readonly accessUnavailable = signal(false);
  readonly stale = signal(false);
  readonly message = signal('');
  readonly error = signal('');
  readonly workspaceSlugError = this.slugConflict.asReadonly();
  readonly unknownOutcome = signal(false);
  readonly step = signal(1);
  readonly editable = computed(() => this.draft()?.status === 'DRAFT' && !this.busy() && !this.unknownOutcome() && !this.stale());
  readonly hasPublishedTerms = computed(() => Boolean(this.terms?.text?.trim() && this.terms?.version?.trim()));

  async create(): Promise<void> {
    if (this.busy() || this.draft() || this.creationUnknown() || this.accessUnavailable()) return;
    await this.run(async () => {
      const result = await firstValueFrom(this.api.create());
      if (!result.draft.resumeToken) throw new Error('Missing resume authority.');
      this.resumeToken = result.draft.resumeToken;
      this.accept(result);
      this.step.set(1);
      this.message.set('Borrador creado. Completa los datos de tu empresa.');
    }, false, true);
  }

  createResumeFile(): string | null {
    const registrationId = this.draft()?.registrationId;
    if (!registrationId || !this.resumeToken) return null;
    return JSON.stringify({ registrationId, resumeToken: this.resumeToken });
  }

  async resume(registrationId: string, resumeToken: string): Promise<boolean> {
    if (this.busy() || this.draft() || !registrationId || !resumeToken) return false;
    await this.run(async () => {
      const result = await firstValueFrom(this.api.read(registrationId, resumeToken));
      if (result.draft.registrationId !== registrationId.toLowerCase()) throw new Error('Registration identifier mismatch.');
      this.resumeToken = resumeToken;
      this.accept(result);
      this.step.set(Math.min(6, result.draft.lastCompletedStep + 1));
      this.creationUnknown.set(false);
      this.accessUnavailable.set(false);
      this.stale.set(false);
      this.message.set(result.draft.status === 'DRAFT' ? 'Borrador recuperado.' : 'Estado de la solicitud recuperado.');
    });
    return this.draft() !== null;
  }

  navigate(step: number): void {
    if (this.busy() || this.unknownOutcome() || this.stale()) return;
    const current = this.draft();
    if (current && step >= 1 && step <= Math.min(6, current.lastCompletedStep + 1)) {
      if (step !== this.step()) this.clearWorkspaceSlugError();
      this.step.set(step);
      this.error.set('');
    }
  }

  clearWorkspaceSlugError(): void {
    this.slugConflict.set('');
  }

  async save(step: number, values: Readonly<Record<string, unknown>>): Promise<void> {
    if (!this.editable() || !this.resumeToken || this.pending) return;
    if (step === 6 && (!this.hasPublishedTerms() ||
        values['termsVersion'] !== this.terms?.version || values['termsAccepted'] !== true)) return;
    if (step === 2) this.clearWorkspaceSlugError();
    this.pending = Object.freeze({ step, values: Object.freeze({ ...values }), etag: this.etag, key: crypto.randomUUID() });
    await this.executePending();
  }

  async submit(): Promise<void> {
    const draft = this.draft();
    const accepted = draft?.data['step6'];
    if (!this.editable() || !this.resumeToken || this.pending || !this.hasPublishedTerms() ||
        accepted?.['termsVersion'] !== this.terms?.version ||
        accepted?.['termsAccepted'] !== true || draft?.lastCompletedStep !== 6) return;
    this.pending = Object.freeze({ step: 'submit', values: {}, etag: this.etag, key: crypto.randomUUID() });
    await this.executePending();
  }

  async retry(): Promise<void> {
    if (!this.busy() && this.pending) await this.executePending();
  }

  async refresh(): Promise<void> {
    const draft = this.draft();
    const token = this.resumeToken;
    if (!draft || !token || this.busy()) return;
    await this.run(async () => {
      const result = await firstValueFrom(this.api.read(draft.registrationId, token));
      if (result.etag === this.etag && result.draft.status === draft.status) {
        if (this.stale()) {
          this.error.set('Aún no se pudo actualizar la versión del borrador. Vuelve a consultar el estado.');
        } else {
          this.message.set('El borrador guardado está al día.');
        }
        return;
      }
      this.clearWorkspaceSlugError();
      this.accept(result);
      // A read cannot prove whether a pending step executed. Preserve its exact retry.
      if (this.draft()?.status !== 'DRAFT') {
        this.pending = null;
        this.unknownOutcome.set(false);
      }
      this.stale.set(false);
      this.message.set('Estado actualizado.');
    });
  }

  private async executePending(): Promise<void> {
    const pending = this.pending;
    const draft = this.draft();
    const token = this.resumeToken;
    if (!pending || !draft || !token || this.busy()) return;
    await this.run(async () => {
      const result = await firstValueFrom(pending.step === 'submit'
        ? this.api.submit(draft.registrationId, token, pending.etag, pending.key)
        : this.api.save(draft.registrationId, token, pending.step, pending.values, pending.etag, pending.key));
      this.accept(result);
      this.pending = null;
      this.unknownOutcome.set(false);
      if (pending.step !== 'submit') this.step.set(Math.min(6, pending.step + 1));
      this.message.set(pending.step === 'submit'
        ? 'Solicitud enviada. La activación requiere revisión de Nexa y no otorga acceso inmediato.'
        : pending.step === 6
          ? 'Aceptación de términos guardada. Ya puedes solicitar la activación.'
          : 'Paso guardado. Puedes continuar o revisar tus datos.');
    }, true);
  }

  private accept(result: RegistrationSnapshot): void {
    this.etag = result.etag;
    // Credentials are never exposed through the signal read by presentation.
    this.snapshot.set({ ...result, draft: { ...result.draft, resumeToken: undefined } });
  }

  private async run(action: () => Promise<void>, command = false, creating = false): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.message.set('');
    try {
      await action();
    } catch (cause) {
      const uncertain = !(cause instanceof NexaApiError) ||
        ['network', 'timeout', 'server', 'unknown'].includes(cause.kind) ||
        (cause.status !== null && cause.status >= 200 && cause.status < 300);
      if (creating && uncertain) {
        this.creationUnknown.set(true);
        this.error.set('No se confirmó la creación del borrador ni se recibió su acceso. No podemos recuperar ni repetir esta creación de forma segura desde esta página.');
      } else if (command && uncertain) {
        this.unknownOutcome.set(true);
        this.error.set('No se confirmó el resultado. Recupera el mismo envío antes de cambiar los datos.');
      } else {
        const pendingStep = this.pending?.step;
        if (command) { this.pending = null; this.unknownOutcome.set(false); }
        const denied = cause instanceof NexaApiError &&
          ['not-found', 'forbidden', 'unauthenticated'].includes(cause.kind);
        if (denied && this.draft()) {
          this.snapshot.set(null);
          this.resumeToken = null;
          this.etag = '';
          this.pending = null;
          this.unknownOutcome.set(false);
          this.stale.set(false);
          this.clearWorkspaceSlugError();
          this.accessUnavailable.set(true);
        }
        const code = cause instanceof NexaApiError ? cause.problem?.code : null;
        if (code === 'REGISTRATION_SLUG_CONFLICT' && pendingStep === 2 && command) {
          this.slugConflict.set('Este identificador ya está registrado. Elige otro para continuar.');
          return;
        }
        const conflict = code === 'DRAFT_VERSION_CONFLICT' || code === 'DRAFT_NOT_EDITABLE' ||
          (cause instanceof NexaApiError && cause.kind === 'precondition');
        if (conflict) this.stale.set(true);
        this.error.set(conflict
          ? 'El borrador cambió. Actualiza el estado antes de volver a guardar.'
          : cause instanceof NexaApiError && ['not-found', 'forbidden', 'unauthenticated'].includes(cause.kind)
            ? 'No se pudo autorizar el acceso a este borrador.'
            : 'No se pudo completar la operación. Revisa los datos y vuelve a intentarlo.');
      }
    } finally {
      this.busy.set(false);
    }
  }
}
