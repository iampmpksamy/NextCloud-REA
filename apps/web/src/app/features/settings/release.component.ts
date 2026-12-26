import { Component, inject, signal } from '@angular/core';
import type { RoadmapItem } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-release',
  standalone: true,
  imports: [StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div>
        <h1>Release status</h1>
        <p class="page-subtitle">What works today and what comes next.</p>
      </div>
      <ul class="surface-card rows">
        @for (item of items(); track item.id) {
          <li>
            <div class="text">
              <strong>{{ item.title }}</strong>
              <small>{{ item.summary }}</small>
            </div>
            <dainas-status-badge [tone]="item.status === 'done' ? 'success' : item.status === 'active' ? 'accent' : 'neutral'">
              {{ item.status === 'done' ? 'Done' : item.status === 'active' ? 'In progress' : 'Planned' }}
            </dainas-status-badge>
          </li>
        } @empty {
          <li class="none">{{ failed() ? 'This could not be loaded.' : 'Loading…' }}</li>
        }
      </ul>
    </div>
  `
})
export class ReleaseComponent {
  readonly items = signal<RoadmapItem[]>([]);
  readonly failed = signal(false);

  constructor() {
    void inject(CloudStateService).client.getRoadmap().then((items) => this.items.set(items), () => this.failed.set(true));
  }
}
