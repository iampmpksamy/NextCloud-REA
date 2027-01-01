import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { TwoVersions } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatWhen } from '../../core/format';
import { placeOf } from '../../core/places';

/** All files that were changed in two places at once, in one's own files and workspaces. */
@Component({
  selector: 'app-conflicts',
  standalone: true,
  imports: [RouterLink, DainasIconComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Files with two versions</h1>
          <p class="page-subtitle">These files were changed in two places at once. Both versions are safe until you choose.</p>
        </div>
      </div>
      @if (error(); as text) {
        <div class="alert-banner" data-tone="error" role="alert"><span>{{ text }}</span> <button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button></div>
      } @else if (all(); as list) {
        @if (list.length) {
          <ul class="surface-card" aria-label="Files with two versions">
            @for (two of list; track two.id) {
              <li>
                <dainas-icon name="filetext" [size]="20" />
                <div class="text">
                  <strong>{{ two.name }}</strong>
                  <small>{{ place(two.original) }}. Second version from {{ two.device }}, {{ when(two.copy.modifiedAt) }}</small>
                </div>
                <a class="btn btn-secondary btn-sm" [routerLink]="['/files/conflicts', two.id]" [attr.aria-label]="'Compare the versions of ' + two.name">Compare</a>
              </li>
            }
          </ul>
          @if (total() > list.length) { <p class="page-subtitle">The newest {{ list.length }} of {{ total() }}. The others come when these are settled.</p> }
        } @else { <p class="surface-card" role="status">Nothing to decide. No file has two versions side by side.</p> }
      } @else { <p role="status">Loading…</p> }
    </div>
  `,
  styles: [`
    ul { list-style: none; margin: 0; }
    li { display: flex; align-items: center; gap: 0.7rem; padding: 0.6rem 0; }
    li + li { border-top: 1px solid var(--dainas-border-subtle); }
    dainas-icon { color: var(--dainas-accent); }
    .text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    small { display: block; color: var(--dainas-text-secondary); }
  `]
})
export class ConflictsComponent {
  private readonly state = inject(CloudStateService);
  readonly all = signal<TwoVersions[] | null>(null);
  readonly total = signal(0);
  readonly error = signal<string | null>(null);
  readonly when = (iso: string) => formatWhen(iso).replace(/^Today/, 'today');
  readonly place = placeOf;

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.error.set(null);
    try {
      const { items, total } = await this.state.client.listConflicts();
      this.total.set(total);
      this.all.set(items);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }
}
