import { Component, OnInit, inject } from '@angular/core';
import { DAINAS_ROADMAP_ITEMS } from '@dainas/cloud-sdk';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-roadmap',
  standalone: true,
  imports: [StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Ecosystem Roadmap (M01–M12)</h1>
          <p class="page-subtitle">
            Transparent release status. Future modules are explicitly deferred and never simulated.
          </p>
        </div>
      </div>

      <div class="card-grid">
        @for (item of items(); track item.id) {
          <article class="surface-card roadmap-card">
            <div class="rm-top">
              <span class="mono rm-id">{{ item.id }} · {{ item.targetRelease }}</span>
              <dainas-status-badge
                [tone]="item.status === 'active' ? 'success' : item.status === 'gated' ? 'warning' : 'neutral'"
              >
                {{ item.status }}
              </dainas-status-badge>
            </div>
            <h2>{{ item.title }}</h2>
            <p class="page-subtitle">{{ item.summary }}</p>
            @if (item.readOnlyNotice) {
              <p class="notice">{{ item.readOnlyNotice }}</p>
            }
          </article>
        }
      </div>
    </div>
  `,
  styles: [
    `
      .roadmap-card {
        display: flex;
        flex-direction: column;
        gap: 0.45rem;
      }
      .rm-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
      }
      .rm-id {
        font-size: 0.78rem;
        font-weight: 700;
        color: var(--dainas-accent);
      }
      .roadmap-card h2 {
        margin: 0;
        font-size: 1rem;
      }
      .notice {
        margin: 0.2rem 0 0;
        font-size: 0.78rem;
        color: var(--dainas-text-muted);
      }
    `
  ]
})
export class RoadmapComponent implements OnInit {
  private readonly state = inject(CloudStateService);

  ngOnInit(): void {
    void this.state.loadAiContract().catch(() => undefined);
  }

  items() {
    const live = this.state.roadmap();
    return live.length > 0 ? live : DAINAS_ROADMAP_ITEMS;
  }
}
