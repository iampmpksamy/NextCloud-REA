import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { TrashItem } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { DialogComponent } from './dialog.component';
import { RestoreDialogComponent } from './restore-dialog.component';

@Component({
  selector: 'app-trash',
  standalone: true,
  imports: [FormsModule, DainasIconComponent, DialogComponent, RestoreDialogComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>{{ space() ? 'Trash of ' + (state.space()?.name ?? 'the workspace') : 'Trash' }}</h1>
          <p class="page-subtitle">Items are deleted for good 30 days after they arrive here. Until then they use storage{{ total() ? ': ' + bytes(total()) + ' now' : '' }}.</p>
        </div>
        @if (mayDelete()) {
          <button type="button" class="btn btn-secondary" [disabled]="!items().length" (click)="ask(null)">Empty trash</button>
        }
      </div>
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      <ul class="surface-card rows">
        @for (item of items(); track item.id) {
          <li>
            <dainas-icon [name]="item.kind === 'folder' ? 'folder' : 'file'" />
            <div class="text">
              <strong>{{ item.name }}</strong>
              <small>From {{ item.from }} · {{ bytes(item.bytes) }}</small>
              <small>Deleted {{ when(item.trashedAt) }}{{ by(item) }} · {{ left(item) }}</small>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Restore ' + item.name" (click)="restore(item)">Restore</button>
            @if (mayDelete()) {
              <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Delete ' + item.name + ' for good'" (click)="ask(item)">Delete</button>
            }
          </li>
        } @empty {
          <li class="none">{{ loaded() ? 'The trash is empty.' : failed() ? 'The trash could not be loaded.' : 'Loading…' }}</li>
        }
      </ul>
    </div>
    @if (placing(); as p) {
      <app-restore-dialog [item]="p.item" [reason]="p.reason" [space]="space() ?? null" (closed)="placing.set(null)" (restored)="placed($event)" />
    }
    @if (asking(); as a) {
      <app-dialog [heading]="a.item ? 'Delete for good?' : 'Empty the trash?'" (closed)="asking.set(null)">
        <form (ngSubmit)="confirm()">
          <p>
            {{ a.item ? '“' + a.item.name + '”' : items().length === 1 ? '1 item' : items().length + ' items' }}{{ a.item?.before?.items ? ' and ' + (a.item!.before.items === 1 ? 'one item that was' : a.item!.before.items + ' items that were') + ' deleted from it before' : '' }}{{ size(a.item) ? ', ' + bytes(size(a.item)) + ',' : '' }}
            will be deleted for good. This cannot be undone.
          </p>
          <div class="form-field">
            <label for="confirm-word">Type DELETE to confirm</label>
            <input id="confirm-word" name="word" class="form-input" autocomplete="off" [(ngModel)]="word" />
          </div>
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" (click)="asking.set(null)">Cancel</button>
            <button type="submit" class="btn btn-danger" [disabled]="word !== 'DELETE'">Delete for good</button>
          </div>
        </form>
      </app-dialog>
    }
  `
})
export class TrashComponent {
  readonly state = inject(CloudStateService);
  /** From the address; missing for the personal space. */
  readonly space = input<string>();
  readonly mayDelete = computed(() => this.state.space()?.role !== 'member');
  readonly items = signal<TrashItem[]>([]);
  readonly loaded = signal(false);
  readonly failed = signal(false);
  /** Its folder is gone, so somebody has to choose another one. */
  readonly placing = signal<{ item: TrashItem; reason: string } | null>(null);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  /** Remembers the space it was opened for: the address may change while the question is open. */
  readonly asking = signal<{ item: TrashItem | null; space: string | null } | null>(null);
  word = '';
  readonly when = formatWhen;
  readonly bytes = formatBytes;
  readonly total = computed(() => this.items().reduce((sum, i) => sum + i.bytes, 0));

  /** What becomes free. */
  size(item: TrashItem | null): number {
    return item ? item.bytes + item.before.bytes : this.total();
  }

  by(item: TrashItem): string {
    if (!item.trashedBy) return '';
    return ` by ${item.trashedBy.id === this.state.user()?.id ? 'you' : item.trashedBy.displayName}`;
  }

  left(item: TrashItem): string {
    const days = Math.ceil((Date.parse(item.until) - Date.now()) / 86_400_000);
    return days <= 1 ? 'less than a day left' : `${days} days left`;
  }

  constructor() {
    effect(() => {
      const space = this.space() ?? null;
      untracked(() => {
        this.state.workspaceId.set(space);
        this.asking.set(null);
        this.items.set([]);
        this.loaded.set(false);
        this.failed.set(false);
        this.placing.set(null);
        this.message.set(null);
        void this.load();
      });
    });
  }

  private async load(): Promise<void> {
    const wanted = this.space();
    const stillHere = () => wanted === this.space();
    try {
      const items = await this.state.client.listTrash(wanted ?? null);
      if (!stillHere()) return;
      this.items.set(items);
      this.loaded.set(true);
      this.failed.set(false);
    } catch (err) {
      if (!stillHere()) return;
      this.failed.set(true);
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    }
  }

  ask(item: TrashItem | null): void {
    this.word = '';
    this.asking.set({ item, space: this.space() ?? null });
  }

  restore(item: TrashItem): Promise<void> {
    return this.run(async () => {
      const back = await this.state.client.restoreItem(item.id).catch((err: unknown) => {
        if (!(err instanceof CloudApiError) || !['FOLDER_GONE', 'TOO_DEEP'].includes(err.code)) throw err;
        this.placing.set({ item, reason: err.message });
      });
      if (!back) return null;
      return back.name === item.name ? `“${item.name}” is restored.` : `“${item.name}” is restored as “${back.name}”.`;
    });
  }

  placed(text: string): void {
    this.placing.set(null);
    this.message.set({ tone: 'success', text });
    void this.load();
  }

  async confirm(): Promise<void> {
    const asked = this.asking();
    this.asking.set(null);
    if (!asked) return;
    const { item, space } = asked;
    await this.run(async () => {
      const { deleted } = item ? await this.state.client.deleteForGood(item.id) : await this.state.client.emptyTrash(space);
      await this.state.refreshAccount().catch(() => undefined); // It is deleted all the same
      return deleted === 1 ? '1 item deleted for good.' : `${deleted} items deleted for good.`;
    });
  }

  private async run(action: () => Promise<string | null>): Promise<void> {
    try {
      const text = await action();
      this.message.set(text ? { tone: 'success', text } : null);
    } catch (err) {
      this.message.set({ tone: 'error', text: this.state.errorText(err) });
    }
    await this.load();
  }
}
