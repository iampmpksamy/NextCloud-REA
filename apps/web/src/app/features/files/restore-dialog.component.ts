import { Component, type OnInit, computed, inject, input, output, signal } from '@angular/core';
import type { FolderListing, TrashItem } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { DialogComponent } from './dialog.component';

/** Asks where something from the trash should go when it cannot go back to where it was. */
@Component({
  selector: 'app-restore-dialog',
  standalone: true,
  imports: [DainasIconComponent, DialogComponent],
  template: `
    <app-dialog [heading]="'Restore “' + item().name + '”'" [locked]="busy()" (closed)="closed.emit()">
      <p>{{ reason() }} It was in “{{ item().from }}”.</p>
      @if (target(); as t) {
        <p>To: <strong>{{ pathOf(t) }}</strong></p>
        <ul class="folders" aria-label="Folders">
          @if (t.path.length) {
            <li><button type="button" [disabled]="busy()" (click)="browse(t.path.at(-2)?.id ?? null)"><dainas-icon name="arrowl" [size]="18" /> Up</button></li>
          }
          @for (f of folders(); track f.id) {
            <li><button type="button" [disabled]="busy()" (click)="browse(f.id)"><dainas-icon name="folder" [size]="18" /> {{ f.name }}</button></li>
          } @empty {
            <li class="none">No folders inside.</li>
          }
        </ul>
      } @else if (!error()) {
        <p role="status">Loading…</p>
      }
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
      <div class="dialog-actions">
        <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="closed.emit()">Cancel</button>
        <button type="button" class="btn btn-primary" [disabled]="busy() || !target()" (click)="restore()">Restore here</button>
      </div>
    </app-dialog>
  `,
  styles: [`
    .folders { list-style: none; margin: 0.5rem 0; padding: 0; max-height: 40vh; overflow-y: auto; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-sm); }
    .folders button { display: flex; align-items: center; gap: 0.6rem; width: 100%; min-height: 44px; padding: 0 0.8rem; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .folders button:hover { background: var(--dainas-bg-hover); }
    .folders .none { padding: 0.8rem; color: var(--dainas-text-muted); }
  `]
})
export class RestoreDialogComponent implements OnInit {
  private readonly state = inject(CloudStateService);
  readonly item = input.required<TrashItem>();
  readonly reason = input.required<string>();
  readonly space = input.required<string | null>();
  readonly closed = output<void>();
  /** The text is for the page. */
  readonly restored = output<string>();

  readonly target = signal<FolderListing | null>(null);
  readonly folders = computed(() => (this.target()?.items ?? []).filter((i) => i.kind === 'folder'));
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  private request = 0;

  ngOnInit(): void {
    void this.browse(null);
  }

  pathOf(listing: FolderListing): string {
    return [listing.space?.kind === 'personal' ? 'My files' : (listing.space?.name ?? 'Workspace'), ...listing.path.map((p) => p.name)].join(' / ');
  }

  async browse(id: string | null): Promise<void> {
    const request = (this.request += 1);
    this.target.set(null); // Nothing can go to a place that is not shown
    this.error.set(null);
    try {
      const listing = await this.state.client.listFolder(id, this.space());
      if (request === this.request) this.target.set(listing);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    }
  }

  async restore(): Promise<void> {
    const t = this.target();
    if (!t || this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      const back = await this.state.client.restoreItem(this.item().id, t.path.at(-1)?.id ?? null);
      this.restored.emit(`“${this.item().name}” is restored to “${this.pathOf(t)}”${back.name === this.item().name ? '' : ` as “${back.name}”`}.`);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
