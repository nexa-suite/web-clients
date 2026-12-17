import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EnvironmentInjector,
  EventEmitter,
  input,
  Output,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from "@angular/router";
import { NexaOrganizationProfileApi, organizationLogoSource, type OrganizationBrand, type SessionResponse } from "@nexa/api";
import { NexaButton, NexaLogo } from "nexa-ui";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { filter, map } from "rxjs";
import { NgTemplateOutlet } from "@angular/common";
import { authorizedWorkspaceAreas, type PlatformWorkspaceAreaLink } from "../core/platform-workspace-navigation";

@Component({
  selector: "platform-shell",
  standalone: true,
  imports: [NgTemplateOutlet, NexaButton, NexaLogo, RouterLink, RouterLinkActive, RouterOutlet],
  templateUrl: "./platform-shell.component.html",
  styleUrl: "./platform-shell.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "(window:resize)": "handleViewportResize()",
  },
})
export class PlatformShellComponent {
  readonly currentSession = input<SessionResponse | null>(null, { alias: "session" });
  protected get session() { return this.currentSession(); }

  @Output() readonly signOut = new EventEmitter<void>();

  private readonly router = inject(Router);
  protected readonly sectionTitle = toSignal(this.router.events.pipe(
    filter(event => event instanceof NavigationEnd),
    map(() => this.readSectionTitle()),
  ), { initialValue: this.readSectionTitle() });

  private readSectionTitle(): string {
    let route = this.router.routerState.snapshot.root;
    while (route.firstChild) route = route.firstChild;
    return route.title?.split("|")[0].trim() || "Workspace";
  }

  private readonly environmentInjector = inject(EnvironmentInjector);
  private readonly organization = inject(NexaOrganizationProfileApi);
  private readonly brand = signal<{ scope: string; value: OrganizationBrand } | null>(null);
  private readonly brandScope = computed(() => {
    const session = this.currentSession();
    return session?.tenant?.tenantId && session.workspace?.workspaceId && session.membership?.membershipId
      ? [session.tenant.tenantId, session.workspace.workspaceId, session.membership.membershipId].join(":")
      : null;
  });
  private readonly currentBrand = computed(() => {
    const brand = this.brand();
    return brand?.scope === this.brandScope() ? brand.value : null;
  });
  protected readonly workspaceLogo = computed(() => organizationLogoSource(this.currentBrand()));
  protected readonly organizationName = computed(() => this.currentBrand()?.displayName || this.tenantDisplayLabel);
  private previousFocus: HTMLElement | null = null;

  protected readonly sidebarDisplayMode = signal<"auto" | "expanded" | "compact">("auto");
  protected readonly compactByViewport = signal(false);
  protected readonly sidebarCompact = computed(() => {
    const mode = this.sidebarDisplayMode();
    return mode === "compact" || (mode === "auto" && this.compactByViewport());
  });
  protected readonly mobileNavOpen = signal(false);
  protected readonly currentUrl = signal(this.normalizeRoutePath(this.router.url));
  protected readonly mobileNavTrigger =
    viewChild<ElementRef<HTMLButtonElement>>("mobileNavTrigger");
  protected readonly drawerDialog =
    viewChild<ElementRef<HTMLDialogElement>>("drawerDialog");
  protected readonly drawerClose =
    viewChild<ElementRef<HTMLButtonElement>>("drawerClose");

  constructor() {
    this.afterRender(() => this.syncViewportMode());
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      takeUntilDestroyed(),
    ).subscribe(event => {
      this.currentUrl.set(this.normalizeRoutePath(event.urlAfterRedirects || event.url));
      if (this.mobileNavOpen()) {
        this.closeMobileNav(false);
      }
    });
    effect(onCleanup => {
      const scope = this.brandScope();
      this.organization.brandRevision();
      this.brand.set(null);
      if (!scope) return;
      const subscription = this.organization.brand().subscribe({
        next: value => { if (this.brandScope() === scope) this.brand.set({ scope, value }); },
        error: () => {},
      });
      onCleanup(() => subscription.unsubscribe());
    });
  }

  protected get identityLabel(): string | null {
    const displayName = this.session?.user?.displayName?.trim();
    const email = this.session?.user?.email?.trim();

    return displayName || email || null;
  }

  protected get tenantDisplayLabel(): string | null {
    return this.namedContextLabel(
      this.session?.tenant?.tenantName?.trim(),
      this.session?.tenant?.tenantSlug?.trim(),
    );
  }

  protected get workspaceDisplayLabel(): string | null {
    return this.namedContextLabel(
      this.session?.workspace?.workspaceName?.trim(),
      this.session?.workspace?.workspaceSlug?.trim(),
    );
  }

  protected get workspaceInitials(): string {
    const source =
      this.session?.tenant?.tenantName?.trim() ||
      this.session?.tenant?.tenantSlug?.trim() ||
      this.session?.workspace?.workspaceName?.trim() ||
      "NX";
    return source.slice(0, 2).toUpperCase();
  }

  protected get contextLabel(): string | null {
    const contextParts: string[] = [];

    const tenantLabel = this.tenantDisplayLabel;
    const workspaceLabel = this.workspaceDisplayLabel;
    if (tenantLabel) contextParts.push(`Tenant: ${tenantLabel}`);
    if (workspaceLabel) contextParts.push(`Workspace: ${workspaceLabel}`);

    return contextParts.length > 0 ? contextParts.join(" · ") : null;
  }

  protected readonly navigationGroups = computed(() => {
    const areas = authorizedWorkspaceAreas(this.currentSession());
    return Array.from(new Set(areas.map(area => area.category)), label => ({
      label, areas: areas.filter(area => area.category === label),
    }));
  });

  protected isAreaActive(area: PlatformWorkspaceAreaLink): boolean {
    const normalizedUrl = this.currentUrl();
    const areaRoute = this.normalizeRoutePath(area.route);
    if (!this.matchesRoutePrefix(normalizedUrl, areaRoute)) {
      return false;
    }
    return !authorizedWorkspaceAreas(this.currentSession()).some(other => {
      const otherRoute = this.normalizeRoutePath(other.route);
      return (
        otherRoute.length > areaRoute.length &&
        this.matchesRoutePrefix(normalizedUrl, otherRoute)
      );
    });
  }

  protected toggleSidebarCompact(): void {
    this.sidebarDisplayMode.set(
      this.sidebarCompact() ? "expanded" : "compact",
    );
  }

  protected openMobileNav(): void {
    const activeElement = typeof document !== "undefined" ? document.activeElement : null;
    this.previousFocus =
      activeElement instanceof HTMLElement && activeElement !== document.body
        ? activeElement
        : (this.mobileNavTrigger()?.nativeElement ?? null);
    this.mobileNavOpen.set(true);
    this.afterRender(() => {
      if (!this.mobileNavOpen()) return;
      const dialog = this.drawerDialog()?.nativeElement;
      if (dialog && !dialog.open && typeof dialog.showModal === "function") {
        dialog.showModal();
      }
      this.drawerClose()?.nativeElement.focus();
    });
  }

  protected closeMobileNav(restoreFocus = true): void {
    if (!this.mobileNavOpen()) return;
    const dialog = this.drawerDialog()?.nativeElement;
    if (dialog?.open && typeof dialog.close === "function") {
      dialog.close();
    }
    this.mobileNavOpen.set(false);
    const focusTarget = this.previousFocus;
    this.previousFocus = null;
    if (!restoreFocus) return;
    this.afterRender(() => {
      if (focusTarget?.isConnected) {
        focusTarget.focus();
        return;
      }
      const fallback =
        this.mobileNavTrigger()?.nativeElement ??
        (typeof document !== "undefined"
          ? document.querySelector<HTMLElement>('[data-testid="platform-mobile-nav-trigger"]')
          : null);
      fallback?.focus();
    });
  }

  protected cancelMobileNav(event: Event): void {
    event.preventDefault();
    this.closeMobileNav(true);
  }

  protected handleViewportResize(): void {
    this.syncViewportMode();
    if (
      this.mobileNavOpen() &&
      typeof window !== "undefined" &&
      window.innerWidth > 900
    ) {
      this.closeMobileNav(false);
    }
  }

  private syncViewportMode(): void {
    if (typeof window === "undefined") return;
    const width = window.innerWidth;
    const compact = width > 900 && width <= 1100;
    if (compact !== this.compactByViewport()) {
      this.compactByViewport.set(compact);
    }
  }

  private afterRender(callback: () => void): void {
    afterNextRender(callback, { injector: this.environmentInjector });
  }

  private normalizeRoutePath(url: string): string {
    const [pathOnly] = url.split(/[?#]/, 1);
    const trimmed = pathOnly?.trim() || "/";
    if (trimmed.length > 1 && trimmed.endsWith("/")) {
      return trimmed.slice(0, -1);
    }
    return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  }

  private matchesRoutePrefix(normalizedUrl: string, areaRoute: string): boolean {
    if (areaRoute === "/") return normalizedUrl === "/";
    return normalizedUrl === areaRoute || normalizedUrl.startsWith(`${areaRoute}/`);
  }

  private namedContextLabel(
    name: string | undefined,
    slug: string | undefined,
  ): string | null {
    if (name && slug && name !== slug) return `${name} (${slug})`;
    return name || slug || null;
  }
}
