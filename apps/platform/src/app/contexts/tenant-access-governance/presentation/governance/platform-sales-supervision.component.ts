import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NexaTenantAccessGovernanceApi, type SalesSupervision, type WorkspaceMembershipResponse } from "@nexa/api";
import { NexaButton, NexaStatusChip, NexaSurface } from "nexa-ui";
import { firstValueFrom, forkJoin } from "rxjs";
import { PlatformSessionStore, type PlatformSessionLease } from "../../application/public-api";

@Component({
  selector: "platform-sales-supervision",
  imports: [NexaButton, NexaStatusChip, NexaSurface],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: "./platform-sales-supervision.component.html",
  styleUrl: "./platform-sales-supervision.component.scss",
})
export class PlatformSalesSupervisionComponent {
  private readonly api = inject(NexaTenantAccessGovernanceApi);
  private readonly session = inject(PlatformSessionStore);
  private readonly destroy = inject(DestroyRef);
  private readonly memberships = signal<readonly WorkspaceMembershipResponse[]>([]);
  private readonly assignments = signal<readonly SalesSupervision[]>([]);
  private lease: PlatformSessionLease | null = null;
  protected readonly draft = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly working = signal(false);
  protected readonly ready = signal(false);
  protected readonly error = signal("");
  protected readonly notice = signal("");
  protected readonly supervisors = computed(() => this.memberships().filter(member => activeRole(member, "BUSINESS_OPERATIONS_MANAGER")));
  protected readonly sellers = computed(() => {
    const assignments = new Map(this.assignments().map(entry => [entry.salesMembershipId, entry]));
    const sellers = this.memberships().filter(member => activeRole(member, "SALES"));
    const activeSellers = new Set(sellers.map(member => member.id));
    return [
      ...sellers.map(member => ({
        id: member.id, name: member.displayName, active: true, assignment: assignments.get(member.id),
      })),
      ...this.assignments().filter(entry => !activeSellers.has(entry.salesMembershipId)).map(entry => ({
        id: entry.salesMembershipId, name: entry.salesDisplayName, active: false, assignment: entry,
      })),
    ].sort((left, right) => left.name.localeCompare(right.name, "es"));
  });

  constructor() {
    effect(() => {
      const lease = this.session.captureSessionLease();
      untracked(() => {
        if (lease && this.lease && this.session.isSessionLeaseCurrent(this.lease)) return;
        this.lease = lease;
        this.memberships.set([]);
        this.assignments.set([]);
        this.draft.set(new Map());
        this.ready.set(false);
        this.working.set(false);
        this.notice.set("");
        this.error.set("");
        if (lease) void this.refresh();
      });
    });
  }

  protected change(id: string, event: Event): void {
    if (!this.working() && event.target instanceof HTMLSelectElement) {
      const value = event.target.value;
      this.draft.update(entries => new Map(entries).set(id, value));
    }
  }

  protected refresh(): Promise<void> {
    return this.run();
  }

  protected save(id: string): Promise<void> {
    const seller = this.sellers().find(row => row.id === id);
    const target = this.draft().get(id);
    if (!seller || target === undefined || !this.ready()) return Promise.resolve();
    if (!target && seller.assignment) {
      return this.run(() => firstValueFrom(this.api.revokeSalesSupervisor(id).pipe(takeUntilDestroyed(this.destroy))), "Asignación retirada.");
    }
    if (!seller.active || !this.supervisors().some(member => member.id === target && member.id !== id)) return Promise.resolve();
    return this.run(() => firstValueFrom(this.api.assignSalesSupervisor(id, target).pipe(takeUntilDestroyed(this.destroy))), "Asignación guardada.");
  }

  private async run(command?: () => Promise<void>, success = ""): Promise<void> {
    const lease = this.lease;
    if (!lease || !this.current(lease) || this.working()) return;
    this.working.set(true);
    this.ready.set(false);
    this.error.set("");
    this.notice.set("");
    try {
      await command?.();
      if (!this.current(lease)) return;
      const current = await firstValueFrom(forkJoin({
        memberships: this.api.listMemberships(),
        assignments: this.api.listSalesSupervision(),
      }).pipe(takeUntilDestroyed(this.destroy)));
      if (!this.current(lease)) return;
      if (current.memberships.some(member => member.workspaceId !== lease.scope.workspaceId)) {
        throw new Error("Membership outside active workspace");
      }
      this.memberships.set(current.memberships);
      this.assignments.set(current.assignments);
      this.draft.set(new Map());
      this.ready.set(true);
      this.notice.set(success);
    } catch {
      if (this.current(lease)) this.error.set("No se pudo confirmar el equipo comercial. Actualiza para consultar las asignaciones vigentes.");
    } finally {
      if (this.current(lease)) this.working.set(false);
    }
  }

  private current(lease: PlatformSessionLease): boolean {
    return !this.destroy.destroyed && this.lease === lease && this.session.isSessionLeaseCurrent(lease);
  }
}

function activeRole(member: WorkspaceMembershipResponse, role: string): boolean {
  return member.membershipType === "INTERNAL" && member.status === "ACTIVE" &&
    member.roles.some(value => value.toUpperCase() === role);
}
