import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { type Collection, COLLECTION_COLOURS, type CollectionColour, type CollectionKind } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { DialogComponent } from '../files/dialog.component';

/** Names, colours and deleting of calendars or address books. */
@Component({
  selector: 'app-collections-dialog',
  standalone: true,
  imports: [FormsModule, DialogComponent],
  template: `
    <app-dialog [heading]="step() === 'list' ? (isCalendar() ? 'Calendars' : 'Address books') : step() === 'remove' ? 'Delete “' + chosen()!.name + '”?' : chosen() ? 'Change “' + chosen()!.name + '”' : isCalendar() ? 'New calendar' : 'New address book'" [locked]="busy()" (closed)="closed.emit()">
      @if (step() === 'list') {
        <ul>
          @for (c of all(); track c.id) {
            <li [attr.data-colour]="c.colour">
              @if (isCalendar()) { <span class="dot"></span> }
              <span class="text"><strong>{{ c.name }}</strong><small>{{ c.space.kind === 'personal' ? 'Only you' : 'Everybody in ' + c.space.name }}, {{ c.items }} {{ c.items === 1 ? 'entry' : 'entries' }}</small></span>
              @if (c.canManage) {
                <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Change ' + c.name" (click)="begin(c, 'edit')">Change</button>
                <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Delete ' + c.name" (click)="begin(c, 'remove')">Delete</button>
              }
            </li>
          }
        </ul>
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" (click)="closed.emit()">Close</button>
          <button type="button" class="btn btn-primary" (click)="begin(null, 'edit')">{{ isCalendar() ? 'New calendar' : 'New address book' }}</button>
        </div>
      } @else {
        <form (ngSubmit)="go()">
          @if (step() === 'remove') {
            <p>{{ chosen()!.items === 1 ? 'The entry' : 'All ' + chosen()!.items + ' entries' }} inside will be gone, here and in every app that is connected. There is no trash for this.</p>
          } @else {
            <div class="form-field">
              <label for="collection-name">Name</label>
              <input id="collection-name" name="name" type="text" class="form-input" maxlength="100" autocomplete="off" required [(ngModel)]="name" />
            </div>
            @if (isCalendar()) {
              <fieldset>
                <legend>Colour</legend>
                @for (c of colours; track c) { <label class="check" [attr.data-colour]="c"><input type="radio" name="colour" [value]="c" [(ngModel)]="colour" /> <span class="dot"></span>{{ c }}</label> }
              </fieldset>
            }
            @if (!chosen() && spaces().length > 1) {
              <div class="form-field">
                <label for="collection-space">Who can use it?</label>
                <select id="collection-space" name="space" class="form-input" [(ngModel)]="spaceId">
                  @for (s of spaces(); track s.id) { <option [value]="s.id">{{ s.kind === 'personal' ? 'Only you' : 'Everybody in ' + s.name }}</option> }
                </select>
              </div>
            }
          }
          @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="step.set('list')">Back</button>
            <button type="submit" class="btn" [class.btn-primary]="step() === 'edit'" [class.btn-danger]="step() === 'remove'" [disabled]="busy()">{{ step() === 'remove' ? 'Delete' : chosen() ? 'Save' : 'Create' }}</button>
          </div>
        </form>
      }
    </app-dialog>
  `,
  styles: [`
    ul { list-style: none; margin: 0; padding: 0; }
    li { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; padding: 0.6rem 0; }
    li + li { border-top: 1px solid var(--dainas-border-subtle); }
    .text { display: flex; flex-direction: column; flex: 1 1 10rem; min-width: 0; overflow-wrap: anywhere; }
    small { color: var(--dainas-text-muted); }
    .dot { flex-shrink: 0; width: 12px; height: 12px; border-radius: 3px; background: var(--tone); }
    fieldset { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; margin: 0; padding: 0; border: 0; }
    legend { padding: 0; font-size: 0.85rem; font-weight: 600; }
  `]
})
export class CollectionsDialogComponent {
  private readonly state = inject(CloudStateService);
  readonly kind = input.required<CollectionKind>();
  readonly all = input.required<Collection[]>();
  readonly closed = output<void>();
  readonly changed = output<void>();
  readonly colours = COLLECTION_COLOURS;
  readonly isCalendar = computed(() => this.kind() === 'calendars');
  /** Those in which this person may make one. */
  readonly spaces = computed(() => this.state.spaces().filter((s) => s.kind === 'personal' || s.role === 'owner' || s.role === 'manager'));
  readonly step = signal<'list' | 'edit' | 'remove'>('list');
  readonly chosen = signal<Collection | null>(null);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  name = '';
  colour: CollectionColour = 'blue';
  spaceId = '';

  begin(c: Collection | null, step: 'edit' | 'remove'): void {
    this.chosen.set(c);
    this.name = c?.name ?? '';
    this.colour = c?.colour ?? COLLECTION_COLOURS.find((x) => !this.all().some((o) => o.colour === x)) ?? 'blue';
    this.spaceId = this.spaces().find((s) => s.kind === 'personal')?.id ?? '';
    this.error.set(null);
    this.step.set(step);
  }

  async go(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    const [client, c, kind] = [this.state.client, this.chosen(), this.kind()];
    try {
      if (this.step() === 'remove') await client.removeCollection(kind, c!.id);
      else if (c) await client.changeCollection(kind, c.id, { name: this.name, colour: this.colour });
      else await client.createCollection(kind, { name: this.name, colour: this.colour, ...(this.spaceId ? { spaceId: this.spaceId } : {}) });
      this.changed.emit();
      this.step.set('list');
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
