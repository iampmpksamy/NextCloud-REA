import { Component, DestroyRef, Injector, afterNextRender, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { Board, BoardCard, BoardList, ChangeCard } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatDate } from '../../core/format';
import { dateOf, keyOf } from '../calendar/dates';
import { DialogComponent } from '../files/dialog.component';

/** How often an open page asks for what others have changed */
const ASK = 15_000;

type Open =
  | { kind: 'card'; card: BoardCard | null; notes: string }
  /** `from`: what was open before, and is again after "Back" */
  | { kind: 'remove-card'; card: BoardCard; from: Open }
  | { kind: 'move'; card: BoardCard }
  | { kind: 'list'; list: BoardList | null }
  | { kind: 'remove-list'; list: BoardList; from: Open }
  | { kind: 'board' }
  | { kind: 'remove-board'; from: Open };
const HEADINGS = { card: 'Card', 'remove-card': 'Delete card', move: 'Move card', list: 'List', 'remove-list': 'Delete list', board: 'Board', 'remove-board': 'Delete board' };

/** One board. Cards go to another place with the mouse, with Shift and an arrow key, or with the button on them. */
@Component({
  selector: 'app-board',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, DialogComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div class="heading">
          <a routerLink="/boards" class="btn btn-secondary btn-sm" aria-label="All boards"><dainas-icon name="arrowl" [size]="18" /></a>
          <div>
            <h1>{{ board()?.name ?? 'Board' }}</h1>
            @if (board(); as b) { <p class="page-subtitle">{{ b.space.kind === 'personal' ? 'Only for you' : 'For everybody in ' + b.space.name }}</p> }
          </div>
        </div>
        @if (board(); as b) {
          <div class="tools">
            @if (b.canManage) { <button type="button" class="btn btn-secondary" (click)="beginBoard()">Rename or delete</button> }
            <button type="button" class="btn btn-secondary" (click)="beginList(null)">Add list</button>
            <button type="button" class="btn btn-primary" [disabled]="!b.lists.length" (click)="beginCard(b.lists[0]!)"><dainas-icon name="plus" [size]="18" /> Add card</button>
          </div>
        }
      </div>
      <p class="hidden" aria-live="polite">{{ said() }}</p>
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button></div> }
      @if (board(); as b) {
        <p class="hidden" id="how">Shift and an arrow key move the card.</p>
        <div class="lists">
          @for (l of b.lists; track l.id) {
            <section class="list" [class.over]="target()?.list === l.id" [attr.aria-labelledby]="'list-' + l.id" (dragover)="over($event, l)" (drop)="drop($event)">
              <header>
                <h2 [id]="'list-' + l.id">{{ l.name }} <span class="count">{{ l.cards.length }}<span class="hidden"> {{ l.cards.length === 1 ? 'card' : 'cards' }}</span></span></h2>
                <button type="button" class="small" [attr.aria-label]="'Change the list ' + l.name" (click)="beginList(l)"><dainas-icon name="more" [size]="18" /></button>
              </header>
              <ul [attr.aria-labelledby]="'list-' + l.id">
                @for (c of l.cards; track c.id) {
                  <li class="card" [attr.data-card]="c.id" draggable="true" [class.dragged]="dragged() === c.id" [class.before]="target()?.before === c.id" (dragstart)="drag($event, c)" (dragend)="leave()">
                    <button type="button" class="open" [id]="'card-' + c.id" aria-describedby="how" aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight" [attr.aria-busy]="opening() === c.id" (click)="editCard(c)" (keydown)="key($event, c.id)">{{ c.title }}@if (c.hasNotes) { <dainas-icon name="note" [size]="14" /><span class="hidden"> has notes</span> }</button>
                    <div class="foot">
                      @if (c.label) { <span class="tag">{{ c.label }}</span> }
                      @if (c.due) { <span class="due" [class.late]="late(c, l)">{{ when(c.due) }}@if (late(c, l)) { <span class="hidden"> late</span> }</span> }
                      <span class="people">@for (p of peopleOf(c); track p.id) { <span class="who" role="img" [attr.aria-label]="p.name" [title]="p.name">{{ initials(p.name) }}</span> }</span>
                      <button type="button" class="small" [attr.aria-label]="'Move ' + c.title" (click)="beginMove(c, l)"><dainas-icon name="move" [size]="16" /></button>
                    </div>
                  </li>
                }
              </ul>
              <button type="button" class="add" [id]="'add-' + l.id" [attr.aria-label]="'Add card to ' + l.name" (click)="beginCard(l)"><dainas-icon name="plus" [size]="16" /> Add card</button>
            </section>
          } @empty { <p class="surface-card">This board has no lists. Add one first.</p> }
        </div>
      } @else if (!error()) { <p role="status">Loading…</p> }
    </div>

    @if (dialog(); as d) {
      <app-dialog [heading]="headings[d.kind]" [locked]="busy()" [unsaved]="unsaved" (closed)="dialog.set(null)">
        <form (ngSubmit)="save(d)">
          @switch (d.kind) {
            @case ('card') {
              <div class="form-field">
                <label for="card-title">Title</label>
                <input id="card-title" name="title" type="text" class="form-input" maxlength="300" autocomplete="off" autofocus required [(ngModel)]="title" />
              </div>
              <div class="field-pair">
                @if (!d.card) {
                  <div class="form-field">
                    <label for="card-list">List</label>
                    <select id="card-list" name="list" class="form-input" [(ngModel)]="list">@for (l of board()!.lists; track l.id) { <option [value]="l.id">{{ l.name }}</option> }</select>
                  </div>
                }
                <div class="form-field">
                  <label for="card-label">Label</label>
                  <input id="card-label" name="label" type="text" class="form-input" maxlength="30" autocomplete="off" list="labels" [(ngModel)]="label" />
                  <datalist id="labels">@for (l of labels(); track l) { <option [value]="l"></option> }</datalist>
                </div>
                <div class="form-field">
                  <label for="card-due">Due</label>
                  <input id="card-due" name="due" type="date" class="form-input" [(ngModel)]="due" />
                </div>
              </div>
              @if (board()!.people.length > 1) {
                <fieldset>
                  <legend>Who does it</legend>
                  @for (p of board()!.people; track p.id) { <label class="check"><input type="checkbox" [name]="'person-' + p.id" [checked]="people.includes(p.id)" (change)="choose(p.id)" /> {{ p.name }}</label> }
                </fieldset>
              }
              <div class="form-field">
                <label for="card-notes">Notes</label>
                <textarea id="card-notes" name="notes" class="form-input" rows="6" maxlength="20000" [(ngModel)]="notes"></textarea>
              </div>
            }
            @case ('remove-card') { <p>“{{ d.card.title }}” will be gone{{ board()!.space.kind === 'personal' ? '' : ' for everybody' }}. This cannot be undone.</p> }
            @case ('move') {
              <p>“{{ d.card.title }}”</p>
              <div class="form-field">
                <label for="move-list">To the list</label>
                <select id="move-list" name="list" class="form-input" autofocus [(ngModel)]="list" (ngModelChange)="before = ''">@for (l of board()!.lists; track l.id) { <option [value]="l.id">{{ l.name }}</option> }</select>
              </div>
              <div class="form-field">
                <label for="move-before">Place</label>
                <select id="move-before" name="before" class="form-input" [(ngModel)]="before">
                  @for (c of others(d.card.id); track c.id) { <option [value]="c.id">{{ $index + 1 }}, before “{{ c.title }}”</option> }
                  <option value="">At the end</option>
                </select>
              </div>
            }
            @case ('list') {
              <div class="form-field">
                <label for="list-name">Name</label>
                <input id="list-name" name="name" type="text" class="form-input" maxlength="100" autocomplete="off" autofocus required [(ngModel)]="name" />
              </div>
              @if (d.list) {
                <label class="check"><input type="checkbox" name="done" [(ngModel)]="done" /> What lies here is finished, so nothing in it is late</label>
                <div class="form-field">
                  <label for="list-before">Place</label>
                  <select id="list-before" name="before" class="form-input" [(ngModel)]="before">
                    @for (l of board()!.lists; track l.id) { @if (l.id !== d.list.id) { <option [value]="l.id">Before “{{ l.name }}”</option> } }
                    <option value="">At the end</option>
                  </select>
                </div>
              }
            }
            @case ('remove-list') { <p>“{{ d.list.name }}” will be gone{{ d.list.cards.length ? (d.list.cards.length === 1 ? ' with the card in it' : ' with the ' + d.list.cards.length + ' cards in it') : '' }}. This cannot be undone.</p> }
            @case ('board') {
              <div class="form-field">
                <label for="board-name">Name</label>
                <input id="board-name" name="name" type="text" class="form-input" maxlength="100" autocomplete="off" autofocus required [(ngModel)]="name" />
              </div>
            }
            @case ('remove-board') { <p>“{{ board()!.name }}” will be gone with all its lists and cards{{ board()!.space.kind === 'personal' ? '' : ', for everybody in ' + board()!.space.name }}. This cannot be undone.</p> }
          }
          @if (meanwhile()) {
            <div class="alert-banner" data-tone="warning" role="alert">
              <span>Somebody changed this card in the meantime. Nothing of yours is stored yet. The new state takes the place of what you typed.</span>
              <button type="button" class="btn btn-secondary btn-sm" [disabled]="busy()" (click)="again()">Show the new state</button>
              <button type="button" class="btn btn-secondary btn-sm" [disabled]="busy()" (click)="insist()">Save mine instead</button>
            </div>
          } @else if (wrong()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ wrong() }}</span></div> }
          <div class="dialog-actions">
            @if (d.kind === 'card' && d.card) { <button type="button" class="btn delete" [disabled]="busy()" (click)="doubt({ kind: 'remove-card', card: d.card, from: d })">Delete</button> }
            @if (d.kind === 'list' && d.list) { <button type="button" class="btn delete" [disabled]="busy()" (click)="doubt({ kind: 'remove-list', list: d.list, from: d })">Delete</button> }
            @if (d.kind === 'board') { <button type="button" class="btn delete" [disabled]="busy()" (click)="doubt({ kind: 'remove-board', from: d })">Delete</button> }
            <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="back(d)">{{ removing(d) ? 'Back' : 'Cancel' }}</button>
            @if (removing(d)) { <button type="submit" class="btn btn-danger" [disabled]="busy()">Delete</button> }
            @else { <button type="submit" class="btn btn-primary" [disabled]="busy()">{{ d.kind === 'move' ? 'Move' : (d.kind === 'card' && !d.card) || (d.kind === 'list' && !d.list) ? 'Add' : 'Save' }}</button> }
          </div>
        </form>
      </app-dialog>
    }
  `,
  styles: [`
    .heading { display: flex; align-items: center; gap: 0.75rem; min-width: 0; }
    .heading > div { min-width: 0; overflow-wrap: anywhere; }
    .tools { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    .lists { display: flex; align-items: flex-start; gap: 1rem; overflow-x: auto; padding-bottom: 0.75rem; }
    .list { flex: 1 0 min(260px, 85vw); max-width: 340px; display: flex; flex-direction: column; gap: 0.6rem; padding: 0.75rem; border-radius: var(--dainas-radius-md); background: var(--dainas-bg-hover); }
    .list.over { outline: 2px solid var(--dainas-accent); outline-offset: -2px; }
    header { display: flex; align-items: center; gap: 0.5rem; }
    h2 { flex: 1; min-width: 0; margin: 0; font-size: 1rem; overflow-wrap: anywhere; }
    .count { font-weight: 400; color: var(--dainas-text-secondary); }
    ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; min-height: 0.5rem; }
    .card { padding: 0.6rem 0.75rem; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-surface); cursor: grab; }
    .card.dragged { opacity: 0.5; }
    .card.before { box-shadow: 0 -3px 0 var(--dainas-accent); }
    .open { display: block; width: 100%; min-height: 28px; padding: 0; border: 0; background: none; color: var(--dainas-text-primary); font: inherit; font-size: 0.925rem; font-weight: 600; text-align: left; overflow-wrap: anywhere; cursor: pointer; }
    .open:hover { text-decoration: underline; }
    .open dainas-icon { vertical-align: -2px; margin-left: 0.3rem; color: var(--dainas-text-muted); }
    .foot { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; margin-top: 0.35rem; min-height: 28px; }
    .due { font-size: 0.8rem; color: var(--dainas-text-secondary); }
    .late { color: var(--dainas-danger); font-weight: 600; }
    .people { display: flex; flex-wrap: wrap; gap: 2px; margin-left: auto; }
    .who { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: var(--dainas-bg-hover); color: var(--dainas-text-primary); font-size: 0.65rem; font-weight: 700; }
    .small { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: var(--dainas-radius-sm); background: none; color: var(--dainas-text-secondary); cursor: pointer; }
    .small:hover, .add:hover { background: var(--dainas-bg-surface); color: var(--dainas-text-primary); }
    .add { display: flex; align-items: center; gap: 0.4rem; min-height: 36px; padding: 0 0.5rem; border: 0; border-radius: var(--dainas-radius-sm); background: none; color: var(--dainas-text-secondary); font: inherit; font-size: 0.875rem; font-weight: 600; cursor: pointer; }
    fieldset { margin: 0; padding: 0; border: 0; max-height: 11rem; overflow-y: auto; }
    legend { padding: 0; font-size: 0.85rem; font-weight: 600; }
    .hidden { position: absolute; width: 1px; height: 1px; margin: 0; overflow: hidden; clip-path: inset(50%); }
    .delete { margin-right: auto; background: none; color: var(--dainas-danger); }
    textarea { resize: vertical; }
  `]
})
export class BoardComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);
  readonly id = input.required<string>();
  readonly headings = HEADINGS;
  readonly board = signal<Board | null>(null);
  readonly error = signal<string | null>(null);
  readonly said = signal('');
  readonly opening = signal<string | null>(null);
  readonly dialog = signal<Open | null>(null);
  readonly busy = signal(false);
  readonly wrong = signal<string | null>(null);
  readonly meanwhile = signal(false);
  readonly dragged = signal<string | null>(null);
  readonly target = signal<{ list: string; before: string | null } | null>(null);
  readonly labels = computed(() => [...new Set((this.board()?.lists ?? []).flatMap((l) => l.cards.map((c) => c.label)).filter(Boolean))].sort((a, b) => a.localeCompare(b)));
  /** A board that is still on its way is older than one that came with a change */
  private request = 0;
  /** Changes of places, one after the other. Until the last one is stored, the page knows better than the server. */
  private moves: Promise<void> = Promise.resolve();
  private moving = 0;
  /** The error that is shown came from loading, so it goes when that works again. Others stay until something is done. */
  private notLoaded = false;
  private first = '';
  readonly unsaved = (): boolean => this.first !== this.typed();

  title = '';
  notes = '';
  label = '';
  due = '';
  people: string[] = [];
  list = '';
  before = '';
  name = '';
  done = false;

  constructor() {
    effect(() => {
      this.id();
      untracked(() => {
        this.board.set(null);
        this.dialog.set(null);
        void this.load();
      });
    });
    const look = () => void (document.visibilityState === 'visible' && !this.busy() && !this.moving && !this.dragged() && this.board() && this.load(true));
    const clock = setInterval(look, ASK);
    document.addEventListener('visibilitychange', look);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(clock);
      document.removeEventListener('visibilitychange', look);
    });
  }

  async load(quietly = false): Promise<void> {
    const request = (this.request += 1);
    try {
      const board = await this.state.client.getBoard(this.id(), this.board()?.state, quietly);
      if (request !== this.request) return;
      if (board) this.show(board);
      if (!quietly || this.notLoaded) this.error.set(null);
      this.notLoaded = false;
    } catch (err) {
      if (request !== this.request) return;
      if (err instanceof CloudApiError && err.code === 'NOT_FOUND') {
        // What was typed can still be copied
        if (this.dialog()) return void this.wrong.set(this.state.errorText(err));
        this.board.set(null);
      }
      this.notLoaded = true;
      this.error.set(this.state.errorText(err));
    }
  }
  private show(board: Board): void {
    this.request += 1;
    const focused = document.activeElement?.id;
    this.board.set(board);
    if (focused?.startsWith('card-')) this.focus(focused);
  }
  /** A card loses the focus when it goes to another place. The next key must already find it there. */
  private focus(id: string): void {
    afterNextRender({ write: () => void (document.activeElement === document.body && document.getElementById(id)?.focus()) }, { injector: this.injector });
  }

  // ── What stands on a card ──
  peopleOf(c: BoardCard): Board['people'] {
    return this.board()!.people.filter((p) => c.people.includes(p.id));
  }
  initials(name: string): string {
    return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => [...w][0]!.toUpperCase()).join('') || '?';
  }
  late(c: BoardCard, l: BoardList): boolean {
    return !l.done && c.due !== null && c.due < keyOf(new Date());
  }
  when(due: string): string {
    const today = keyOf(new Date());
    return due === today ? 'Today' : formatDate(dateOf(due), { day: 'numeric', month: 'short', ...(due.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
  }

  // ── Moving ──
  drag(event: DragEvent, c: BoardCard): void {
    event.dataTransfer!.effectAllowed = 'move';
    event.dataTransfer!.setData('text/plain', c.title);
    this.dragged.set(c.id);
  }
  over(event: DragEvent, l: BoardList): void {
    const card = this.dragged();
    if (!card) return; // A file, for example
    event.preventDefault();
    event.dataTransfer!.dropEffect = 'move';
    const all = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[data-card]')].filter((e) => e.dataset['card'] !== card);
    const below = all.find((e) => {
      const box = e.getBoundingClientRect();
      return event.clientY < box.top + box.height / 2;
    });
    const before = below?.dataset['card'] ?? null;
    const now = this.target();
    if (now?.list !== l.id || now.before !== before) this.target.set({ list: l.id, before });
  }
  drop(event: DragEvent): void {
    const [card, to] = [this.dragged(), this.target()];
    if (!card || !to) return;
    event.preventDefault();
    this.leave();
    void this.move(card, to.list, to.before);
  }
  leave(): void {
    this.dragged.set(null);
    this.target.set(null);
  }
  key(event: KeyboardEvent, id: string): void {
    if (!event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || !event.key.startsWith('Arrow')) return;
    event.preventDefault();
    // Not from the template: with quick keys that is a step behind
    const lists = this.board()!.lists;
    const l = lists.find((x) => x.cards.some((c) => c.id === id));
    if (!l) return;
    const at = l.cards.findIndex((c) => c.id === id);
    if (event.key === 'ArrowUp' && at > 0) void this.move(id, l.id, l.cards[at - 1]!.id);
    else if (event.key === 'ArrowDown' && at < l.cards.length - 1) void this.move(id, l.id, l.cards[at + 2]?.id ?? null);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const beside = lists[lists.indexOf(l) + (event.key === 'ArrowLeft' ? -1 : 1)];
      if (beside) void this.move(id, beside.id, beside.cards[at]?.id ?? null);
    }
  }
  /** Shown at once, and stored behind it. */
  private move(id: string, list: string, before: string | null): Promise<void> {
    const b = this.board()!;
    const from = b.lists.find((l) => l.cards.some((c) => c.id === id));
    const card = from?.cards.find((c) => c.id === id);
    const lost = (what: string) => {
      this.error.set(`This ${what} does not exist any more.`);
      return Promise.resolve();
    };
    if (!from || !card) return lost('card');
    const lists = b.lists.map((l) => ({ ...l, cards: l.cards.filter((c) => c.id !== id) }));
    const to = lists.find((l) => l.id === list);
    if (!to) return lost('list');
    const at = to.cards.findIndex((c) => c.id === before);
    to.cards.splice(at < 0 ? to.cards.length : at, 0, card);
    const place = to.cards.indexOf(card);
    if (from.id === list && from.cards.indexOf(card) === place) return Promise.resolve();
    // Without a mark: the server does not know this state, so nobody may ask whether it is still the newest
    this.show({ ...b, lists, state: '' });
    this.said.set(`“${card.title}” is in ${to.name} now, ${place + 1} of ${to.cards.length}.`);
    this.error.set(null);
    this.moving += 1;
    const board = this.id();
    this.moves = this.moves.then(async () => {
      let next: Board | null = null;
      let wrong: string | null = null;
      try {
        next = await this.state.client.moveCard(id, list, before);
      } catch (err) {
        wrong = this.state.errorText(err);
      }
      this.moving -= 1;
      if (board !== this.id()) return;
      if (next && !this.moving) this.show(next);
      if (!wrong) return;
      // Back to what is true
      const now = await this.state.client.getBoard(board).catch(() => null);
      if (board !== this.id()) return;
      if (now && !this.moving) this.show(now);
      this.said.set('');
      this.error.set(wrong);
    });
    return this.moves;
  }

  // ── Dialogs ──
  private typed(): string {
    return JSON.stringify([this.title, this.notes, this.label, this.due, this.people, this.list, this.name, this.done, this.before]);
  }
  private ask(d: Open): void {
    this.first = this.typed();
    this.doubt(d);
  }
  /** Before something is deleted. What was typed stays typed. */
  doubt(d: Open): void {
    this.wrong.set(null);
    this.meanwhile.set(false);
    this.dialog.set(d);
  }
  back(d: Open): void {
    if ('from' in d) this.doubt(d.from);
    else this.dialog.set(null);
  }
  beginCard(l: BoardList): void {
    [this.title, this.notes, this.label, this.due, this.people, this.list] = ['', '', '', '', [], l.id];
    this.ask({ kind: 'card', card: null, notes: '' });
  }
  async editCard(c: BoardCard): Promise<void> {
    if (this.opening()) return;
    this.opening.set(c.id);
    try {
      let card: BoardCard | undefined = c;
      let whole = await this.state.client.getCard(c.id);
      if (whole.version !== c.version) {
        await this.load();
        card = this.find(c.id);
        whole = await this.state.client.getCard(c.id);
      }
      if (!card || this.dialog()) return;
      if (whole.version !== card.version) return void this.error.set('Somebody is changing this card right now. Open it again in a moment.');
      this.fill(card, whole.notes);
    } catch (err) {
      await this.load();
      this.notLoaded = false;
      this.error.set(this.state.errorText(err));
    } finally {
      this.opening.set(null);
    }
  }
  private fill(card: BoardCard, notes: string): void {
    [this.title, this.notes, this.label, this.due, this.people] = [card.title, notes, card.label, card.due ?? '', card.people];
    this.ask({ kind: 'card', card, notes });
  }
  private find(id: string): BoardCard | undefined {
    return this.board()?.lists.flatMap((l) => l.cards).find((c) => c.id === id);
  }
  choose(id: string): void {
    this.people = this.people.includes(id) ? this.people.filter((p) => p !== id) : [...this.people, id];
  }
  beginMove(card: BoardCard, l: BoardList): void {
    [this.list, this.before] = [l.id, l.cards[l.cards.indexOf(card) + 1]?.id ?? ''];
    this.ask({ kind: 'move', card });
  }
  /** The cards of the chosen list, without the one that goes there. */
  others(id: string): BoardCard[] {
    return this.board()!.lists.find((l) => l.id === this.list)?.cards.filter((c) => c.id !== id) ?? [];
  }
  beginList(list: BoardList | null): void {
    const all = this.board()!.lists;
    [this.name, this.done, this.before] = [list?.name ?? '', list?.done ?? false, (list && all[all.indexOf(list) + 1]?.id) ?? ''];
    this.ask({ kind: 'list', list });
  }
  beginBoard(): void {
    this.name = this.board()!.name;
    this.ask({ kind: 'board' });
  }
  removing(d: Open): boolean {
    return d.kind.startsWith('remove');
  }

  /** Without those who have left the workspace since. */
  private chosen(): string[] {
    return this.people.filter((id) => this.board()!.people.some((p) => p.id === id));
  }
  /** Only what was changed here, so that what others have changed beside it stays. */
  private changes(card: BoardCard, notes: string): ChangeCard {
    const sameRow = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
    const people = this.chosen();
    return {
      version: card.version,
      ...(this.title === card.title ? {} : { title: this.title }),
      ...(this.notes === notes ? {} : { notes: this.notes }),
      ...(this.label === card.label ? {} : { label: this.label }),
      ...(this.due === (card.due ?? '') ? {} : { due: this.due || null }),
      ...(sameRow(people, card.people) ? {} : { people })
    };
  }
  async save(d: Open): Promise<void> {
    if (this.busy()) return;
    if (d.kind === 'move') {
      this.dialog.set(null);
      const moved = this.move(d.card.id, this.list, this.before || null);
      this.focus(`card-${d.card.id}`);
      return moved;
    }
    this.busy.set(true);
    this.wrong.set(null);
    this.meanwhile.set(false);
    const client = this.state.client;
    const id = this.id();
    const home = d.kind === 'remove-card' ? this.board()!.lists.find((l) => l.cards.some((c) => c.id === d.card.id)) : undefined;
    try {
      await this.moves;
      let next: Board | null = null;
      if (d.kind === 'card' && !d.card) next = await client.createCard(id, { list: this.list, title: this.title, notes: this.notes, label: this.label, due: this.due || null, people: this.chosen() });
      else if (d.kind === 'card') {
        const changes = this.changes(d.card!, d.notes);
        if (Object.keys(changes).length > 1) next = await client.changeCard(d.card!.id, changes);
      } else if (d.kind === 'remove-card') next = await client.removeCard(d.card);
      else if (d.kind === 'list' && !d.list) next = await client.createBoardList(id, this.name);
      else if (d.kind === 'list') {
        // As with a card: only what was changed here
        const [name, done, before] = (JSON.parse(this.first) as unknown[]).slice(-3) as [string, boolean, string];
        const changes = { ...(this.name === name ? {} : { name: this.name }), ...(this.done === done ? {} : { done: this.done }), ...(this.before === before ? {} : { before: this.before || null }) };
        if (Object.keys(changes).length) next = await client.changeBoardList(id, d.list!.id, changes);
      }
      else if (d.kind === 'remove-list') next = await client.removeBoardList(id, d.list);
      else if (d.kind === 'board') next = await client.renameBoard(id, this.name);
      else {
        await client.removeBoard(id);
        this.dialog.set(null);
        await this.router.navigate(['/boards']);
        return;
      }
      if (next && id === this.id()) this.show(next);
      this.dialog.set(null);
      if (next?.made) this.focus(`card-${next.made}`);
      else if (d.kind === 'remove-card' && home) this.focus(`add-${home.id}`);
    } catch (err) {
      if (err instanceof CloudApiError && err.code === 'CHANGED_MEANWHILE') {
        if (d.kind === 'card') this.meanwhile.set(true);
        else {
          // What would be deleted is not what was asked about
          this.dialog.set(null);
          await this.load();
          this.notLoaded = false;
          this.error.set(this.state.errorText(err));
        }
      } else this.wrong.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
  /** As it is stored now. */
  private async newest(): Promise<{ card: BoardCard; notes: string } | null> {
    const { card } = this.dialog() as Extract<Open, { kind: 'card' }>;
    this.busy.set(true); // So the dialog stays until it is known
    try {
      const [board, whole] = [await this.state.client.getBoard(this.id()), await this.state.client.getCard(card!.id)];
      this.show(board!);
      const now = this.find(card!.id);
      if (now && now.version === whole.version) return { card: now, notes: whole.notes };
      this.wrong.set('Somebody is changing this card right now. Try again in a moment.');
    } catch (err) {
      this.wrong.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
    this.meanwhile.set(false);
    return null;
  }
  async again(): Promise<void> {
    const now = await this.newest();
    if (now) this.fill(now.card, now.notes);
  }
  /** Over what somebody else has stored, after a word about it. */
  async insist(): Promise<void> {
    const d = this.dialog() as Extract<Open, { kind: 'card' }>;
    const mine = this.changes(d.card!, d.notes);
    const now = await this.newest();
    if (!now) return;
    // What was not touched here is taken over, so that it does not go back
    if (mine.title === undefined) this.title = now.card.title;
    if (mine.notes === undefined) this.notes = now.notes;
    if (mine.label === undefined) this.label = now.card.label;
    if (mine.due === undefined) this.due = now.card.due ?? '';
    if (mine.people === undefined) this.people = now.card.people;
    const next: Open = { kind: 'card', card: now.card, notes: now.notes };
    this.dialog.set(next);
    await this.save(next);
  }
}
