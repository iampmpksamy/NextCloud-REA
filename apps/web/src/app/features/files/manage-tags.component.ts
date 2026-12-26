import { Component, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Tag } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { DialogComponent } from './dialog.component';

/** Renames and deletes tags, for everybody who uses them. */
@Component({
  selector: 'app-manage-tags',
  standalone: true,
  imports: [FormsModule, DialogComponent],
  template: `
    <app-dialog heading="Manage tags" (closed)="closed.emit()">
      <p>Deleting a tag keeps the files. In a workspace, only owners and managers can change tags.</p>
      <ul>
        @for (t of tags(); track t.id) {
          <li>
            @if (editing() === t.id) {
              <form (ngSubmit)="rename(t)">
                <input class="form-input" name="tagName" [attr.aria-label]="'New name for ' + t.name" [id]="'name-' + t.id" maxlength="100" autocomplete="off" [(ngModel)]="name" />
                <button type="submit" class="btn btn-primary btn-sm" [disabled]="busy()">Save</button>
                <button type="button" class="btn btn-secondary btn-sm" (click)="editing.set(null); focus('rename-' + t.id)">Cancel</button>
              </form>
            } @else if (deleting() === t.id) {
              <span class="text">Delete “{{ t.name }}”{{ t.items ? ' from ' + (t.items === 1 ? 'one item' : t.items + ' items') : '' }}?</span>
              <button type="button" class="btn btn-danger btn-sm" [disabled]="busy()" (click)="remove(t)">Delete tag</button>
              <button type="button" class="btn btn-secondary btn-sm" [id]="'keep-' + t.id" (click)="deleting.set(null); focus('delete-' + t.id)">Keep</button>
            } @else {
              <span class="text">{{ t.name }}<small>{{ t.space.kind === 'personal' ? 'My files' : t.space.name }}, {{ t.items === 1 ? '1 item' : t.items + ' items' }}</small></span>
              @if (t.canManage) {
                <button type="button" class="btn btn-secondary btn-sm" [id]="'rename-' + t.id" [attr.aria-label]="'Rename ' + t.name" (click)="edit(t)">Rename</button>
                <button type="button" class="btn btn-secondary btn-sm" [id]="'delete-' + t.id" [attr.aria-label]="'Delete ' + t.name" (click)="editing.set(null); deleting.set(t.id); focus('keep-' + t.id)">Delete</button>
              }
            }
          </li>
        } @empty { <li>{{ failed() ? 'The tags could not be loaded.' : 'There are no tags yet. Select a file and choose “Tags”.' }}</li> }
      </ul>
      <div aria-live="polite">@if (error()) { <div class="alert-banner" data-tone="error"><span>{{ error() }}</span></div> }</div>
      <div class="dialog-actions"><button type="button" id="tags-done" class="btn btn-primary" (click)="closed.emit()">Done</button></div>
    </app-dialog>
  `,
  styles: [`
    ul { list-style: none; margin: 0.75rem 0 0; padding: 0; max-height: 50vh; overflow-y: auto; }
    li { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; padding: 0.5rem 0; border-top: 1px solid var(--dainas-border-subtle); }
    .text { flex: 1 1 8rem; min-width: 0; overflow-wrap: anywhere; }
    small { display: block; color: var(--dainas-text-muted); }
    form { display: flex; flex-flow: row wrap; gap: 0.5rem; flex: 1; }
    form input { flex: 1 1 8rem; width: auto; }
  `]
})
export class ManageTagsComponent {
  private readonly state = inject(CloudStateService);
  readonly tags = input.required<Tag[]>();
  readonly failed = input(false);
  readonly closed = output<void>();
  readonly changed = output<void>();
  readonly editing = signal<string | null>(null);
  readonly deleting = signal<string | null>(null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  name = '';

  edit(t: Tag): void {
    this.name = t.name;
    this.deleting.set(null);
    this.editing.set(t.id);
    this.focus(`name-${t.id}`);
  }

  /** What was pressed is gone. */
  focus(id: string): void {
    setTimeout(() => document.getElementById(id)?.focus());
  }

  rename(t: Tag): Promise<void> {
    return this.run(() => this.state.client.renameTag(t.id, this.name), `rename-${t.id}`);
  }

  remove(t: Tag): Promise<void> {
    return this.run(() => this.state.client.deleteTag(t.id), 'tags-done');
  }

  private async run(work: () => Promise<unknown>, then: string): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await work();
      this.editing.set(null);
      this.deleting.set(null);
      this.changed.emit();
      this.focus(then);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
