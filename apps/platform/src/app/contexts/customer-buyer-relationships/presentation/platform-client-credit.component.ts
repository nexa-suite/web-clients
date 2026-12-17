import { CurrencyPipe, DatePipe } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from "@angular/core";
import { NexaApiError, NexaReceivablesApi, type CreditExposureResponse } from "@nexa/api";
import { NexaButton } from "nexa-ui";
import { PlatformSessionStore, type PlatformSessionLease } from "../../tenant-access-governance/application/public-api";

interface CreditRequest {
  readonly accountId: string;
  readonly lease: PlatformSessionLease;
}

type CreditView =
  | { readonly status: "loading" | "empty" | "unavailable" | "error" }
  | { readonly status: "ready"; readonly credit: CreditExposureResponse };

@Component({
  selector: "platform-client-credit",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CurrencyPipe, DatePipe, NexaButton],
  template: `
    @if (view(); as result) {
      <section aria-labelledby="client-credit-title" [attr.aria-busy]="result.status === 'loading'">
        <h3 id="client-credit-title">Crédito del cliente</h3>
        @switch (result.status) {
          @case ("loading") {
            <p role="status">Consultando el crédito…</p>
          }
          @case ("empty") {
            <p role="status">Sin datos de crédito para esta cuenta.</p>
          }
          @case ("unavailable") {
            <p role="status">La consulta de crédito ya no está disponible para esta cuenta.</p>
          }
          @case ("error") {
            <p role="alert">No se pudo consultar el crédito.</p>
            <nexa-button variant="secondary" size="compact" (click)="refresh()">
              Reintentar consulta de crédito
            </nexa-button>
          }
          @case ("ready") {
            <p>{{ result.credit.active ? "Cuenta de crédito activa" : "Cuenta de crédito inactiva" }}</p>
            @if (result.credit.active && result.credit.creditEligible === false) {
              <p>El cliente no puede usar crédito en este momento.</p>
            }
            <dl>
              <div>
                <dt>Límite</dt>
                <dd>{{ result.credit.creditLimit | currency: result.credit.currency : "code" }}</dd>
              </div>
              <div>
                <dt>Disponible</dt>
                <dd>{{ result.credit.availableCredit | currency: result.credit.currency : "code" }}</dd>
              </div>
              <div>
                <dt>Reservado</dt>
                <dd>{{ result.credit.reservedExposure | currency: result.credit.currency : "code" }}</dd>
              </div>
              <div>
                <dt>Por cobrar</dt>
                <dd>{{ result.credit.outstandingReceivables | currency: result.credit.currency : "code" }}</dd>
              </div>
            </dl>
            <p>Consultado el <time [attr.datetime]="result.credit.asOf">{{ result.credit.asOf | date: "short" }}</time></p>
          }
        }
      </section>
    }
  `,
  styles: `
    section {
      padding: var(--nexa-space-4);
      margin-block: var(--nexa-space-4);
      color: var(--nexa-color-text-primary);
      background: var(--nexa-surface-inset);
      border-radius: var(--nexa-radius-control);
    }
    h3 { margin: 0; }
    dl {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 9rem), 1fr));
      gap: var(--nexa-space-3);
    }
    dt { color: var(--nexa-color-text-secondary); }
    dd { margin: var(--nexa-space-1) 0 0; font-weight: 600; }
  `,
})
export class PlatformClientCreditComponent {
  readonly accountId = input.required<string>();
  readonly salesOwnerId = input.required<string | null>();

  private readonly api = inject(NexaReceivablesApi);
  private readonly sessions = inject(PlatformSessionStore);
  private readonly retry = signal(0);
  private readonly snapshot = signal<{ request: CreditRequest; view: CreditView } | null>(null);
  private readonly request = computed<CreditRequest | null>(() => {
    const state = this.sessions.state();
    if (state.status !== "authenticated") return null;
    const membership = state.session.membership;
    if (!membership?.roles?.includes("SALES") || !membership.permissions?.includes("client.read")) return null;
    const lease = this.sessions.captureSessionLease();
    return lease && lease.scope.membershipId === this.salesOwnerId()
      ? { accountId: this.accountId(), lease }
      : null;
  });

  protected readonly view = computed<CreditView | null>(() => {
    const request = this.request();
    if (!request || !this.sessions.isSessionLeaseCurrent(request.lease)) return null;
    const snapshot = this.snapshot();
    return snapshot?.request === request ? snapshot.view : { status: "loading" };
  });

  constructor() {
    effect((onCleanup) => {
      const request = this.request();
      this.retry();
      if (!request) {
        this.snapshot.set(null);
        return;
      }
      const present = (view: CreditView) => {
        if (this.request() === request && this.sessions.isSessionLeaseCurrent(request.lease)) {
          this.snapshot.set({ request, view });
        }
      };
      present({ status: "loading" });
      const subscription = this.api.creditForAccount(request.accountId).subscribe({
        next: (credit) => {
          if (!credit) present({ status: "empty" });
          else if (credit.clientAccountId === request.accountId) present({ status: "ready", credit });
          else present({ status: "error" });
        },
        error: (error: unknown) => {
          if (error instanceof NexaApiError) {
            if (error.kind === "unauthenticated") this.sessions.expireSessionIfCurrent(request.lease);
            if (error.problem?.code === "ACCESS_CONTEXT_INVALID") this.sessions.invalidateContextIfCurrent(request.lease);
            if (error.kind === "forbidden" || error.kind === "not-found") {
              present({ status: "unavailable" });
              return;
            }
          }
          present({ status: "error" });
        },
      });
      onCleanup(() => subscription.unsubscribe());
    });
  }

  protected refresh(): void {
    this.retry.update((attempt) => attempt + 1);
  }
}
