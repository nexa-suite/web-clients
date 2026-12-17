import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  ElementRef,
  inject,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import {
  NavigationEnd,
  Router,
  RouterLink,
  RouterLinkActive,
  RouterOutlet,
} from "@angular/router";
import { DOCUMENT } from "@angular/common";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NexaOrganizationProfileApi, organizationLogoSource, type OrganizationBrand } from "@nexa/api";
import { NexaLogo, startForegroundRefresh } from "nexa-ui";
import { NEVER, filter, from, map, of } from "rxjs";
import { BuyerRequestSelectionStore } from "../contexts/sales-commitment/application/public-api";
import { PortalBuyerEligibilityService } from "../contexts/customer-buyer-relationships/application/public-api";
import { BuyerNotificationsStore } from "../contexts/notifications/application/public-api";
import { PortalSessionStore } from "../contexts/tenant-access-governance/application/public-api";
import {
  canAccessPortalFeature,
  PORTAL_ACCESS_RULES,
} from "../core/portal-access-policy";

const buyerDestinations = [
  { path: "/catalog", label: "Catalog", mobileLabel: "Catálogo", icon: "pi-box", rule: "catalog", primary: true },
  { path: "/requests", label: "My requests", mobileLabel: "Solicitudes", icon: "pi-inbox", rule: "purchaseRequests", primary: false },
  { path: "/orders", label: "My orders", mobileLabel: "Pedidos", icon: "pi-shopping-bag", rule: "orders", primary: true },
  { path: "/deliveries", label: "My deliveries", mobileLabel: "Entregas", icon: "pi-truck", rule: "deliveries", primary: false },
  { path: "/wallet", label: "My wallet", mobileLabel: "Billetera", icon: "pi-wallet", rule: "wallet", primary: false },
  { path: "/messages", label: "Messages", mobileLabel: "Mensajes", icon: "pi-comments", rule: "messagesRead", primary: false },
  { path: "/documents", label: "Documents", mobileLabel: "Documentos", icon: "pi-file", rule: "documents", primary: false },
] as const;

@Component({
  selector: "portal-shell",
  standalone: true,
  imports: [NexaLogo, RouterLink, RouterLinkActive, RouterOutlet],
  templateUrl: "./portal-shell.component.html",
  styleUrl: "./portal-shell.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PortalShellComponent {
  protected readonly session = inject(PortalSessionStore);
  private readonly buyerEligibility = inject(PortalBuyerEligibilityService);
  protected readonly notifications = inject(BuyerNotificationsStore);
  private readonly router = inject(Router);
  private readonly organization = inject(NexaOrganizationProfileApi);
  private readonly brand = signal<{ scope: string; value: OrganizationBrand } | null>(null);
  private readonly brandScope = computed(() => {
    const state = this.session.state();
    if (state.status !== "authenticated") return null;
    const { tenant, workspace, membership } = state.session;
    return tenant?.tenantId && workspace?.workspaceId && membership?.membershipId
      ? [tenant.tenantId, workspace.workspaceId, membership.membershipId].join(":")
      : null;
  });
  private readonly currentBrand = computed(() => {
    const brand = this.brand();
    return brand?.scope === this.brandScope() ? brand.value : null;
  });
  protected readonly organizationName = computed(() => this.currentBrand()?.displayName || this.session.session()?.workspace?.workspaceName);
  protected readonly organizationLogo = computed(() => organizationLogoSource(this.currentBrand()));
  protected readonly selection = inject(BuyerRequestSelectionStore);
  protected readonly navigation = computed(() => {
    const current = this.session.state();
    return current.status === "authenticated"
      ? buyerDestinations.filter(item => canAccessPortalFeature(current.session, PORTAL_ACCESS_RULES[item.rule]))
      : [];
  });
  protected readonly primaryNavigation = computed(() => this.navigation().filter(item => item.primary));
  protected readonly moreNavigation = computed(() => this.navigation().filter(item => !item.primary));
  protected readonly moreOpen = signal(false);
  protected readonly currentUrl = signal(this.normalizeRoutePath(this.router.url));
  private readonly moreTrigger = viewChild<ElementRef<HTMLButtonElement>>("moreTrigger");
  private readonly moreDialog = viewChild<ElementRef<HTMLDialogElement>>("moreDialog");
  private previousFocus: HTMLElement | null = null;
  protected readonly activeMore = computed(() => {
    const url = this.currentUrl();
    return this.moreNavigation().some(
      item => url === item.path || url.startsWith(`${item.path}/`),
    );
  });
  private readonly mainContent =
    viewChild.required<ElementRef<HTMLElement>>("mainContent");
  protected readonly accountName = computed(() => {
    const account = this.buyerEligibility.currentAccount();
    const person = this.session.session()?.user;
    return (
      account?.commercialName ||
      account?.businessName ||
      person?.displayName ||
      "Buyer"
    );
  });

  protected readonly initials = computed(() => this.accountName().trim().split(/\s+/u)
    .slice(0, 2).map(word => Array.from(word)[0]).join("").toUpperCase());

  constructor() {
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      takeUntilDestroyed(),
    ).subscribe(event => {
      this.currentUrl.set(this.normalizeRoutePath(event.urlAfterRedirects || event.url));
      if (this.moreOpen()) {
        this.closeMore(false);
      }
    });
    effect(onCleanup => {
      const scope = this.brandScope();
      untracked(() => this.closeMore(false));
      this.brand.set(null);
      if (!scope) return;
      const subscription = this.organization.brand().subscribe({
        next: value => { if (this.brandScope() === scope) this.brand.set({ scope, value }); },
        error: () => {},
      });
      onCleanup(() => subscription.unsubscribe());
    });
    startForegroundRefresh({
      document: inject(DOCUMENT), destroyRef: inject(DestroyRef), stopWhen: NEVER,
      refresh: () => this.notifications.canRead() && !this.router.url.startsWith("/notifications")
        ? from(this.notifications.refreshCount()).pipe(map(() => true)) : of(true),
    });
    effect(() => {
      if (this.notifications.canRead() && this.session.captureSessionLease()) {
        untracked(() => void this.notifications.refreshCount());
      }
    });
  }

  protected skipToMainContent(event: MouseEvent): void {
    event.preventDefault();
    this.mainContent().nativeElement.focus();
  }

  protected openMore(): void {
    const dialog = this.moreDialog()?.nativeElement;
    if (!dialog || dialog.open || !this.moreNavigation().length) return;
    const activeElement = typeof document !== "undefined" ? document.activeElement : null;
    this.previousFocus =
      activeElement instanceof HTMLElement && activeElement !== document.body
        ? activeElement
        : (this.moreTrigger()?.nativeElement ?? null);
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    this.moreOpen.set(true);
  }

  protected closeMore(restoreFocus = true): void {
    const dialog = this.moreDialog()?.nativeElement;
    const wasOpen = Boolean(dialog?.open || this.moreOpen());
    if (dialog?.open) {
      if (typeof dialog.close === "function") {
        dialog.close();
      } else {
        dialog.removeAttribute("open");
      }
    }
    this.moreOpen.set(false);
    const focusTarget = this.previousFocus;
    this.previousFocus = null;
    if (!wasOpen || !restoreFocus) return;
    const target = focusTarget?.isConnected
      ? focusTarget
      : (this.moreTrigger()?.nativeElement ?? null);
    target?.focus();
  }

  protected cancelMore(event: Event): void {
    event.preventDefault();
    this.closeMore(true);
  }

  protected closeOnBackdrop(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.closeMore(true);
  }

  private normalizeRoutePath(url: string): string {
    const [pathOnly] = url.split(/[?#]/, 1);
    const trimmed = pathOnly?.trim() || "/";
    if (trimmed.length > 1 && trimmed.endsWith("/")) {
      return trimmed.slice(0, -1);
    }
    return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  }
}
