import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { RouterLink } from "@angular/router";
import { NexaStatusChip, NexaSurface } from "nexa-ui";

import type { PlatformWorkspaceAreaLink } from "../../../../core/platform-workspace-navigation";

@Component({
  selector: "platform-workspace-areas",
  standalone: true,
  imports: [NexaStatusChip, NexaSurface, RouterLink],
  template: `
    <nexa-surface
      class="workspace-areas-panel"
      [class.workspace-areas-panel--collapsible]="collapsible() && areas().length > 0"
      data-testid="authorized-workspace-areas"
    >
      @if (collapsible() && areas().length > 0) {
        <details class="workspace-areas-disclosure">
          <summary class="workspace-areas-disclosure__summary">
            <span class="workspace-areas-disclosure__title">
              <i class="pi pi-chevron-right workspace-areas-disclosure__chevron" aria-hidden="true"></i>
              <span>Explorar todos los módulos del espacio</span>
            </span>
            <nexa-status-chip tone="success" emphasis="subtle">
              {{ areas().length }} available
            </nexa-status-chip>
          </summary>

          <div class="workspace-areas-grid workspace-areas-grid--disclosed">
            @for (area of areas(); track area.id) {
              <a class="workspace-area-card" [routerLink]="area.route">
                <span class="workspace-area-card__icon" aria-hidden="true">
                  <i class="pi {{ area.icon }}"></i>
                </span>
                <span class="workspace-area-card__body">
                  <span class="workspace-area-card__category">{{
                    area.category
                  }}</span>
                  <strong>{{ area.label }}</strong>
                  <span>{{ area.description }}</span>
                </span>
                <i
                  class="pi pi-arrow-right workspace-area-card__arrow"
                  aria-hidden="true"
                ></i>
              </a>
            }
          </div>
        </details>
      } @else {
        <div class="workspace-areas-panel__heading">
          <div>
            <h2>Workspace areas</h2>
          </div>
          <nexa-status-chip
            [tone]="areas().length > 0 ? 'success' : 'neutral'"
            emphasis="subtle"
          >
            {{ areas().length }} available
          </nexa-status-chip>
        </div>

        @if (areas().length > 0) {
          <div class="workspace-areas-grid">
            @for (area of areas(); track area.id) {
              <a class="workspace-area-card" [routerLink]="area.route">
                <span class="workspace-area-card__icon" aria-hidden="true">
                  <i class="pi {{ area.icon }}"></i>
                </span>
                <span class="workspace-area-card__body">
                  <span class="workspace-area-card__category">{{
                    area.category
                  }}</span>
                  <strong>{{ area.label }}</strong>
                  <span>{{ area.description }}</span>
                </span>
                <i
                  class="pi pi-arrow-right workspace-area-card__arrow"
                  aria-hidden="true"
                ></i>
              </a>
            }
          </div>
        } @else {
          <div
            class="workspace-empty-state"
            data-testid="platform-empty-workspace-state"
          >
            <span class="workspace-empty-state__icon" aria-hidden="true">
              <i class="pi pi-compass"></i>
            </span>
            <div class="workspace-empty-state__copy">
              <h3>No operational areas are enabled for this membership yet</h3>
              <p>
                This active context does not currently grant Platform module
                permissions. Select another eligible business context below if you
                belong to another workspace, or contact your Company Owner or
                Tenant Administrator to assign permissions.
              </p>
            </div>
          </div>
        }
      }
    </nexa-surface>
  `,
  styleUrl: "./platform-active-context.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PlatformWorkspaceAreasComponent {
  readonly areas = input.required<readonly PlatformWorkspaceAreaLink[]>();
  readonly collapsible = input(false);
}
