import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { FileItem, TagRef } from '@dainas/shared-types';
import { CloudApiError } from '@dainas/cloud-sdk';
import { CloudStateService } from '../../core/cloud-state.service';
import { DialogComponent } from './dialog.component';

type Mark = 'all' | 'some' | 'none';
const same = (a: { name: string }, b: { name: string }) => a.name.toLowerCase() === b.name.toLowerCase();

/** Which tags the chosen items have. Nothing changes before "Save". */
@Component({
  selector: 'app-tag-dialog',
  standalone: true,
  imports: [FormsModule, DialogComponent],
  template: `
    <app-dialog [heading]="chosen().length === 1 ? 'Tags of ' + chosen()[0]!.name : 'Tags of ' + chosen().length + ' items'" [locked]="busy()" (closed)="closed.emit()">
      @if (inWorkspace()) { <p>Everybody in this workspace sees them.</p> }
      <form (ngSubmit)="add()">
        <div class="form-field">
          <label for="new-tag">New tag</label>
          <div class="line">
            <input id="new-tag" name="newTag" class="form-input" autocomplete="off" maxlength="100" [(ngModel)]="name" />
            <button type="submit" class="btn btn-secondary">Add</button>
          </div>
        </div>
      </form>
      @if (known(); as all) {
        <fieldset>
          <legend class="sr-only">Tags</legend>
          @for (t of all; track t.id) {
            <label class="check"><input type="checkbox" [checked]="markOf(t.id) === 'all'" [indeterminate]="markOf(t.id) === 'some'" (change)="toggle(t.id)" /> {{ t.name }}</label>
          } @empty { <p>There are no tags here yet. Type a name above, for example “Invoice”.</p> }
        </fieldset>
      } @else if (!error()) { <p role="status">Loading…</p> }
      <div aria-live="polite">@if (error()) { <div class="alert-banner" data-tone="error"><span>{{ error() }}</span></div> }</div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="closed.emit()">Cancel</button>
        <button type="button" class="btn btn-primary" [disabled]="busy() || !known()" (click)="save()">Save</button>
      </div>
    </app-dialog>
  `,
  styles: [`
    fieldset { max-height: 40vh; overflow-y: auto; margin: 0.9rem 0 0; padding: 0; border: 0; }
    .line { display: flex; gap: 0.5rem; }
    .check { min-height: 36px; overflow-wrap: anywhere; }
    .check input { width: 18px; height: 18px; flex-shrink: 0; accent-color: var(--dainas-accent); }
  `]
})
export class TagDialogComponent {
  private readonly state = inject(CloudStateService);
  readonly chosen = input.required<FileItem[]>();
  /** Null: the personal files. */
  readonly space = input.required<string | null>();
  readonly closed = output<void>();
  readonly changed = output<void>();
  readonly inWorkspace = computed(() => this.space() !== null);

  /** Those that are only typed so far have their name as ID. */
  readonly known = signal<TagRef[] | null>(null);
  private readonly wanted = signal(new Map<string, boolean>());
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  name = '';

  constructor() {
    this.load().catch((err: unknown) => this.error.set(this.state.errorText(err)));
  }

  /** What was typed meanwhile stays. */
  private async load(): Promise<void> {
    const all = (await this.state.client.listTags()).filter((t) => (this.space() ? t.space.id === this.space() : t.space.kind === 'personal'));
    const typed = (this.known() ?? []).filter((t) => t.id === t.name);
    this.known.set([...typed.filter((t) => !all.some((x) => same(x, t))), ...all]);
    this.wanted.update((now) => new Map([...now].map(([id, on]): [string, boolean] => [all.find((x) => typed.some((t) => t.id === id && same(x, t)))?.id ?? id, on])));
  }

  /** How many of the chosen items have each tag. */
  private readonly counts = computed(() => {
    const counts = new Map<string, number>();
    for (const item of this.chosen()) for (const t of item.tags ?? []) counts.set(t.id, (counts.get(t.id) ?? 0) + 1);
    return counts;
  });

  markOf(id: string): Mark {
    const wanted = this.wanted().get(id);
    if (wanted !== undefined) return wanted ? 'all' : 'none';
    const n = this.counts().get(id) ?? 0;
    return n === 0 ? 'none' : n === this.chosen().length ? 'all' : 'some';
  }

  toggle(id: string): void {
    const on = this.markOf(id) !== 'all';
    this.wanted.update((now) => new Map(now).set(id, on));
  }

  add(): void {
    const name = this.name.trim().replace(/\s+/g, ' ').normalize('NFC');
    if (!name) return;
    const there = this.known()?.find((t) => same(t, { name }));
    if (!there) this.known.update((all) => [{ id: name, name }, ...(all ?? [])]);
    this.wanted.update((now) => new Map(now).set(there?.id ?? name, true));
    this.name = '';
  }

  async save(): Promise<void> {
    this.add(); // Typed, but the button beside it was not pressed
    this.busy.set(true);
    this.error.set(null);
    const { client } = this.state;
    const space = this.space();
    try {
      for (const tag of this.known()!.filter((t) => t.id === t.name && this.wanted().get(t.id))) {
        const made = await client.createTag({ ...(space ? { spaceId: space } : {}), name: tag.name }).catch((err: unknown) => {
          // Somebody else was faster
          if (err instanceof CloudApiError && err.code === 'TAG_EXISTS') return (err.details as { existing: TagRef }).existing;
          throw err;
        });
        this.known.update((all) => all!.map((t) => (t.id === tag.id ? made : t)));
        this.wanted.update((now) => new Map([...now].map(([id, on]): [string, boolean] => [id === tag.id ? made.id : id, on])));
      }
      const [add, remove] = [true, false].map((on) => [...this.wanted()].filter(([id, w]) => w === on && this.known()!.some((t) => t.id === id && t.id !== t.name)).map(([id]) => id));
      const ids = this.chosen().map((i) => i.id);
      if (add!.length || remove!.length) await client.assignTags({ ids, add: add!, remove: remove! });
      this.changed.emit();
      this.closed.emit();
    } catch (err) {
      this.error.set(this.state.errorText(err));
      this.changed.emit(); // With many items, some may have been changed already
      // A tag that is gone would be refused again and again
      if (err instanceof CloudApiError && err.statusCode === 404) await this.load().catch(() => undefined);
    } finally {
      this.busy.set(false);
    }
  }
}
