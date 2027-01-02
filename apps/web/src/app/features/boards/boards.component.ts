import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { BoardEntry } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { DialogComponent } from '../files/dialog.component';

/** All boards that somebody can open: their own, and those of their workspaces. */
@Component({
  selector: 'app-boards',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, DialogComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <h1>Boards</h1>
        <button type="button" class="btn btn-primary" (click)="begin()"><dainas-icon name="plus" [size]="18" /> New board</button>
      </div>
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button></div> }
      @for (g of groups(); track g.id) {
        <section class="surface-card">
          <h2 [id]="'space-' + g.id">{{ g.name }}</h2>
          <ul [attr.aria-labelledby]="'space-' + g.id">
            @for (b of g.boards; track b.id) { <li><a [routerLink]="['/boards', b.id]"><dainas-icon name="board" [size]="18" /><strong>{{ b.name }}</strong><small>{{ b.cards === 1 ? '1 card' : b.cards + ' cards' }}</small></a></li> }
          </ul>
        </section>
      } @empty {
        @if (!error()) { <p class="surface-card" role="status">{{ boards() ? 'No boards yet. A board has lists with cards: what is to be done, what is being done, and what is done.' : 'Loading…' }}</p> }
      }
    </div>
    @if (open()) {
      <app-dialog heading="New board" [locked]="busy()" [unsaved]="unsaved" (closed)="open.set(false)">
        <form (ngSubmit)="create()">
          <div class="form-field">
            <label for="board-name">Name</label>
            <input id="board-name" name="name" type="text" class="form-input" maxlength="100" autocomplete="off" autofocus required [(ngModel)]="name" />
          </div>
          <div class="form-field">
            <label for="board-place">For whom</label>
            <select id="board-place" name="place" class="form-input" [(ngModel)]="place">
              <option value="">Only me</option>
              @for (s of teams(); track s.id) { <option [value]="s.id">Everybody in {{ s.name }}</option> }
            </select>
            @if (!teams().length) { <small class="field-hint">In a workspace, its owners and managers can make a board for everybody.</small> }
          </div>
          @if (wrong()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ wrong() }}</span></div> }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="open.set(false)">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy()">Create</button>
          </div>
        </form>
      </app-dialog>
    }
  `,
  styles: [`
    section { padding: 1rem; }
    h2 { margin: 0 0 0.4rem; font-size: 1rem; }
    ul { list-style: none; margin: 0; padding: 0; }
    a { display: flex; align-items: center; gap: 0.6rem; min-height: 44px; color: var(--dainas-text-primary); text-decoration: none; }
    a:hover strong { text-decoration: underline; }
    a dainas-icon { color: var(--dainas-text-muted); }
    strong { min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
    small { margin-left: auto; flex-shrink: 0; color: var(--dainas-text-secondary); }
  `]
})
export class BoardsComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  readonly boards = signal<BoardEntry[] | null>(null);
  readonly error = signal<string | null>(null);
  readonly open = signal(false);
  readonly busy = signal(false);
  readonly wrong = signal<string | null>(null);
  readonly teams = computed(() => this.state.spaces().filter((s) => s.kind !== 'personal' && s.role !== 'member'));
  readonly groups = computed(() => {
    const groups: Array<{ id: string; name: string; boards: BoardEntry[] }> = [];
    for (const b of this.boards() ?? []) {
      if (groups.at(-1)?.id !== b.space.id) groups.push({ id: b.space.id, name: b.space.kind === 'personal' ? 'Only for you' : b.space.name, boards: [] });
      groups.at(-1)!.boards.push(b);
    }
    return groups;
  });
  name = '';
  place = '';
  readonly unsaved = (): boolean => this.name.trim() !== '';

  constructor() {
    void this.load();
  }
  async load(): Promise<void> {
    try {
      this.boards.set(await this.state.client.listBoards());
      this.error.set(null);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }
  begin(): void {
    this.name = '';
    const here = this.state.workspaceId();
    this.place = this.teams().some((s) => s.id === here) ? here! : '';
    this.wrong.set(null);
    this.open.set(true);
  }
  async create(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.wrong.set(null);
    try {
      const { id } = await this.state.client.createBoard({ name: this.name, ...(this.place ? { spaceId: this.place } : {}) });
      this.open.set(false);
      await this.router.navigate(['/boards', id]);
    } catch (err) {
      this.wrong.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
