import { Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { NoteItem } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatTime, formatWhen } from '../../core/format';
import { parseMarkdown, tick } from '../../core/markdown';
import { AskComponent } from '../files/ask.component';
import { ShareDialogComponent } from '../files/share-dialog.component';
import { type Left, NotesService, type OpenNote, titleOf } from './notes.service';
import { SpansComponent } from './spans.component';

const AT_ONCE = 300;
const TOOLS = [
  { icon: 'bold', label: 'Bold', key: 'b' },
  { icon: 'italic', label: 'Italic', key: 'i' },
  { icon: 'list', label: 'List', key: null },
  { icon: 'tasks', label: 'Checklist', key: null },
  { icon: 'link', label: 'Link', key: 'k' }
] as const;
type Tool = (typeof TOOLS)[number]['icon'];

/** Notes are Markdown files, so every other program can read them too. Which one is open stands in the address. */
@Component({
  selector: 'app-notes',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, AskComponent, ShareDialogComponent, SpansComponent],
  template: `
    @for (d of lost(); track d.key) {
      <div class="alert-banner" data-tone="warning" role="alert">
        <span>What you wrote in “{{ title(d) }}” was not stored, and this note is gone or can only be read now. Your text: “{{ beginOf(d.text) }}”</span>
        <span class="line"><button type="button" class="btn btn-secondary btn-sm" [disabled]="making()" (click)="rescue(d)">Keep as a new note</button><button type="button" class="btn btn-secondary btn-sm" (click)="throwAway(d)">Discard</button></span>
      </div>
    }
    <div class="two-panes" [class.chosen]="id()">
      <div class="side">
        <div class="page-header">
          <h1>Notes</h1>
          <button type="button" class="btn btn-secondary square" aria-label="New note" [disabled]="making()" (click)="add()"><dainas-icon name="plus" [size]="18" /></button>
        </div>
        <input type="search" class="form-input" aria-label="Search titles" placeholder="Search titles" autocomplete="off" [ngModel]="words()" (ngModelChange)="words.set($event); most.set(atOnce)" />
        @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="retry()">Try again</button></div> }
        @if (incomplete()) { <div class="alert-banner" data-tone="warning"><span>There are more notes than can be shown here. All of them are in Files.</span></div> }
        @if (found().length) {
          <ul class="side-list" aria-label="Notes">
            @for (n of found().slice(0, most()); track n.id) {
              <li><a routerLink="/notes" [queryParams]="{ id: n.id }" [attr.aria-current]="n.id === id() ? 'true' : null" (click)="n.id === id() && !note() && open(n.id)"><strong>{{ title(n) }}</strong><small>{{ under(n) }}</small></a></li>
            }
            @if (found().length > most()) { <li><button type="button" class="btn btn-sm more" (click)="most.set(most() + atOnce)">Show more</button></li> }
          </ul>
        } @else if (!error()) {
          <p class="surface-card" role="status">{{ !notes() ? 'Loading…' : words() ? 'No title fits these words.' : 'No notes yet. Every note is a file in the folder “Notes”.' }}</p>
        }
      </div>

      <div class="main">
        @if (id()) { <div class="back"><a class="btn btn-secondary btn-sm" routerLink="/notes"><dainas-icon name="chevl" [size]="18" /> All notes</a></div> }
        @if (note(); as n) {
          <div class="bar surface-card">
            <div class="line">
              @if (!n.readOnly) {
                <div class="segment" role="group" aria-label="View">
                  <button type="button" [attr.aria-pressed]="!writing()" (click)="writing.set(false)">Read</button>
                  <button type="button" [attr.aria-pressed]="writing()" (click)="write()">Write</button>
                </div>
              }
              @if (writing()) {
                <div class="line tools" role="group" aria-label="Format">
                  @for (t of tools; track t.icon) { <button type="button" class="icon-button" [attr.aria-label]="t.label" [title]="t.label" (mousedown)="$event.preventDefault()" (click)="use(t.icon)"><dainas-icon [name]="t.icon" [size]="18" /></button> }
                </div>
              }
            </div>
            <div class="line">
              <span class="state" role="status">{{ status() }}</span>
              <button type="button" class="icon-button" [attr.aria-pressed]="entry()?.favourite ?? false" aria-label="Favourite" title="Favourite" (click)="star()"><dainas-icon name="star" [size]="18" [class.starred]="entry()?.favourite" /></button>
              @if (entry()?.space) {
                <button type="button" class="btn btn-secondary btn-sm" (click)="sharing.set(true)">Share</button>
                <button type="button" class="btn btn-secondary btn-sm" (click)="asking.set(true)">Delete</button>
              }
            </div>
          </div>
          @if (n.second()) {
            <div class="alert-banner" data-tone="warning" role="alert"><span>This note was changed somewhere else at the same time. Both are kept: the other one under its old name, and yours here.</span><a class="btn btn-secondary btn-sm" [routerLink]="['/files/conflicts', n.second()]">Compare</a></div>
          }
          @if (n.wrong(); as w) {
            <div class="alert-banner" data-tone="error" role="alert"><span>{{ n.state() === 'waiting' ? 'Not stored on the server yet. ' + (n.kept() ? 'Your text is kept in this browser, and it is tried again.' : 'It is tried again.') : 'This could not be stored. Your text is still here.' }} {{ n.kept() ? '' : 'This browser has no room to keep it: leave this page open until it is stored.' }} {{ w }}</span>
              @if (n.state() === 'failed') { <button type="button" class="btn btn-secondary btn-sm" [disabled]="making()" (click)="saveAsNew(n)">Keep as a new note</button> }
            </div>
          }
          @if (wrong()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ wrong() }}</span></div> }
          <article>
            @if (n.readOnly) { <h2 class="title" id="note-title" tabindex="-1">{{ title(n.item()) }}</h2> }
            @else { <h2 class="title"><input #titleField id="note-title" aria-label="Title" maxlength="200" autocomplete="off" [value]="title(n.item())" (change)="rename(n, titleField)" (keydown.enter)="titleField.blur(); write()" /></h2> }
            @if (writing()) {
              <textarea #area aria-label="Text of the note" spellcheck="true" [value]="n.text()" (input)="n.write(area.value)" (blur)="n.save()" (keydown)="onKey($event)"></textarea>
              <p class="page-subtitle">**bold**, _italic_, # heading, - list, - [ ] to do</p>
            } @else {
              @for (b of blocks(); track $index) {
                @switch (b.kind) {
                  @case ('heading') {
                    @if (b.level < 3) { <h3><app-spans [spans]="b.spans" /></h3> } @else { <h4><app-spans [spans]="b.spans" /></h4> }
                  }
                  @case ('text') { <p>@for (l of b.lines; track $index) { @if ($index) { <br /> }<app-spans [spans]="l" /> }</p> }
                  @case ('quote') { <blockquote>@for (l of b.lines; track $index) { @if ($index) { <br /> }<app-spans [spans]="l" /> }</blockquote> }
                  @case ('code') { <pre tabindex="0">{{ b.text }}</pre> }
                  @case ('line') { <hr /> }
                  @case ('list') {
                    <ul class="list" role="list">
                      @for (i of b.items; track $index) {
                        <li [style.margin-left.rem]="i.depth * 1.5">
                          @if (i.checked !== null) {
                            <label><input type="checkbox" [checked]="i.checked" [disabled]="n.readOnly" (change)="tick(n, i.line, $event)" /><app-spans [spans]="i.spans" [class.done]="i.checked" /></label>
                          } @else { <span class="mark" aria-hidden="true">{{ i.number === null ? '•' : i.number + '.' }}</span><app-spans [spans]="i.spans" /> }
                        </li>
                      }
                    </ul>
                  }
                }
              } @empty { <p class="page-subtitle">This note is empty.</p> }
            }
          </article>
        } @else {
          <p class="surface-card nobody" role="status">{{ wrong() ?? (id() ? 'Loading…' : 'Choose a note from the list.') }}@if (elsewhere()) { <a [routerLink]="['/item', id()]">Show it in Files</a> }</p>
        }
      </div>
    </div>
    @if (asking() && note()) { <app-ask [heading]="'Delete “' + title(note()!.item()) + '”?'" text="The note goes to the trash, where you can take it back." action="Delete" [work]="remove" (closed)="asking.set(false)" /> }
    @if (sharing() && note()) { <app-share-dialog [item]="note()!.item()" (closed)="sharing.set(false)" (changed)="load()" /> }
  `,
  styles: [`
    :host > .alert-banner { margin-bottom: 1rem; }
    h1, h2 { margin: 0; }
    .square { padding: 0.5rem; }
    .more { width: 100%; }
    .side-list li { content-visibility: auto; contain-intrinsic-size: auto 62px; }
    .side-list a { display: flex; flex-direction: column; gap: 0.15rem; padding: 0.7rem 1rem; color: var(--dainas-text-primary); font-size: 0.9rem; text-decoration: none; overflow-wrap: anywhere; }
    .side-list a:hover { background: var(--dainas-bg-hover); }
    .side-list a[aria-current] { background: var(--dainas-accent-tint); box-shadow: inset 3px 0 var(--dainas-accent); }
    small { color: var(--dainas-text-secondary); }
    .main { display: flex; flex-direction: column; gap: 1rem; min-width: 0; }
    .bar { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.5rem 1rem; padding: 0.5rem 0.75rem; }
    .line { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
    .tools { gap: 0.1rem; }
    .state { font-size: 0.85rem; color: var(--dainas-text-secondary); }
    .starred { color: var(--dainas-accent); }
    article { max-width: 760px; padding: 0.5rem 0.25rem; overflow-wrap: anywhere; line-height: 1.6; }
    .title { font-size: 1.75rem; line-height: 1.3; }
    .title:focus { outline: none; }
    .title input { width: 100%; padding: 0.1rem 0.4rem; margin-left: -0.4rem; border: 1px solid transparent; border-radius: var(--dainas-radius-sm); background: none; color: inherit; font: inherit; }
    .title input:hover { border-color: var(--dainas-border-subtle); }
    textarea { width: 100%; min-height: calc(100dvh - 360px); margin-top: 0.75rem; padding: 0.9rem; border: 1px solid var(--dainas-border-strong); border-radius: var(--dainas-radius-md); background: var(--dainas-bg-surface); color: var(--dainas-text-primary); font: inherit; line-height: 1.6; resize: vertical; }
    h3 { margin: 1.25rem 0 0.5rem; font-size: 1.15rem; }
    h4 { margin: 1rem 0 0.4rem; font-size: 1rem; }
    p { margin: 0.6rem 0; }
    .list { list-style: none; margin: 0.5rem 0; padding: 0; }
    .list li { display: flex; gap: 0.5rem; padding: 0.15rem 0; }
    .mark { min-width: 1.1rem; }
    .list label { display: flex; align-items: flex-start; gap: 0.5rem; cursor: pointer; }
    .list input { flex-shrink: 0; width: 20px; height: 20px; margin: 0.15rem 0 0; accent-color: var(--dainas-accent); }
    .done { color: var(--dainas-text-secondary); text-decoration: line-through; }
    blockquote { margin: 0.75rem 0; padding: 0.1rem 0 0.1rem 1rem; border-left: 3px solid var(--dainas-border-strong); color: var(--dainas-text-secondary); }
    pre { padding: 0.9rem; overflow-x: auto; border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-subtle); font-size: 0.875rem; overflow-wrap: normal; }
    hr { margin: 1.25rem 0; border: 0; border-top: 1px solid var(--dainas-border-subtle); }
    .back { display: none; }
    @media (max-width: 860px) {
      .back { display: block; }
      .nobody:not(:has(a)) { display: none; }
      .chosen .nobody { display: block; }
    }
  `]
})
export class NotesComponent {
  private readonly state = inject(CloudStateService);
  private readonly service = inject(NotesService);
  private readonly router = inject(Router);
  private readonly area = viewChild<ElementRef<HTMLTextAreaElement>>('area');
  readonly id = input<string>();
  readonly atOnce = AT_ONCE;
  readonly tools = TOOLS;
  readonly notes = signal<NoteItem[] | null>(null);
  readonly incomplete = signal(false);
  readonly words = signal('');
  readonly most = signal(AT_ONCE);
  readonly note = signal<OpenNote | null>(null);
  readonly writing = signal(false);
  readonly making = signal(false);
  readonly asking = signal(false);
  readonly sharing = signal(false);
  readonly elsewhere = signal(false);
  readonly error = signal<string | null>(null);
  readonly wrong = signal<string | null>(null);
  /** Texts from an earlier visit whose notes cannot be changed any more. */
  readonly lost = signal<Left[]>([]);
  private bringing = false;
  private request = 0;
  private loads = 0;
  private fresh: string | null = null;

  readonly found = computed(() => {
    const plain = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const words = plain(this.words()).split(/\s+/).filter(Boolean);
    const all = (this.notes() ?? []).filter((n) => words.every((w) => plain(titleOf(n.name)).includes(w)));
    return [...all.filter((n) => n.favourite), ...all.filter((n) => !n.favourite)];
  });
  readonly entry = computed(() => this.notes()?.find((n) => n.id === this.note()?.item().id));
  readonly blocks = computed(() => parseMarkdown(this.note()?.text() ?? ''));
  readonly status = computed(() => {
    const n = this.note()!;
    if (n.readOnly) return 'You can only read this note';
    const at = n.storedAt();
    return { stored: at ? `Saved ${formatTime(at)}` : 'Saved', changed: 'Not saved yet', storing: 'Saving…', waiting: 'Not saved yet', failed: 'Not saved' }[n.state()];
  });

  constructor() {
    void this.load();
    effect(() => {
      const id = this.id();
      untracked(() => void this.choose(id));
    });
    // Saved, renamed, or kept beside another one
    effect(() => {
      if (!this.service.changed()) return;
      untracked(() => {
        void this.load();
        const n = this.note();
        if (n && n.item().id !== this.id() && n.second() === n.item().id) void this.router.navigate(['/notes'], { queryParams: { id: n.item().id }, replaceUrl: true });
      });
    });
    const look = () => {
      if (document.visibilityState !== 'visible') return;
      void this.load();
      if (this.id() && !this.note()?.open) void this.open(this.id()!, true);
    };
    document.addEventListener('visibilitychange', look);
    window.addEventListener('online', look);
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', look);
      window.removeEventListener('online', look);
      void this.note()?.save();
    });
  }

  async load(): Promise<void> {
    const load = (this.loads += 1);
    try {
      const { items, incomplete } = await this.state.client.listNotes();
      if (load !== this.loads) return;
      this.notes.set(items);
      this.incomplete.set(incomplete);
      this.error.set(null);
      void this.saveLeft();
    } catch (err) {
      if (load === this.loads) this.error.set(this.state.errorText(err));
    }
  }
  async retry(): Promise<void> {
    await this.load();
    if (this.id() && !this.note()) await this.open(this.id()!);
  }
  /** From an earlier visit that ended before everything was stored. What has no place any more is shown. */
  private async saveLeft(): Promise<void> {
    if (this.bringing) return;
    this.bringing = true;
    try {
      const lost: Left[] = [];
      for (const d of await this.service.left()) {
        const entry = this.notes()?.find((x) => x.id === d.id);
        // Beyond the end of the list it may be there all the same
        const home = await this.service.bringHome(d, entry ? !entry.readOnly : this.incomplete()).catch((err: unknown) => (err instanceof CloudApiError && [403, 404].includes(err.statusCode) ? false : null));
        if (home === false) lost.push(d);
      }
      this.lost.set(lost);
      const n = this.id() && this.service.openNote(this.id()!);
      if (n && this.note() !== n && this.note()?.item().id === this.id()) this.note.set(n);
    } finally {
      this.bringing = false;
    }
  }
  private async choose(id: string | undefined): Promise<void> {
    const before = this.note();
    if (before && before.item().id === id) return;
    void before?.save();
    this.note.set(null);
    this.wrong.set(null);
    this.elsewhere.set(false);
    this.sharing.set(false);
    this.writing.set(false);
    this.request += 1;
    if (id) await this.open(id);
  }
  async open(id: string, again = false): Promise<void> {
    const request = (this.request += 1);
    try {
      // Whether it may be changed is known from the list
      if (!this.notes()) await this.load();
      if (request !== this.request) return;
      if (!this.notes()) {
        this.wrong.set('This note can be shown when the list has been loaded.');
        return;
      }
      if (!again || !this.note()) this.wrong.set(null);
      const entry = this.notes()?.find((n) => n.id === id);
      const isNew = this.fresh === id;
      const note = await this.service.load(id, entry ? entry.readOnly : !isNew);
      if (request !== this.request) return;
      if (!note) {
        this.note.set(null);
        this.elsewhere.set(true);
        this.wrong.set('This file is too long for a note, or it is no plain text.');
        return;
      }
      this.note.set(note);
      if (again) return;
      this.fresh = null;
      this.writing.set(isNew);
      setTimeout(() => {
        const field = document.getElementById('note-title');
        if (isNew) (field as HTMLInputElement | null)?.select();
        else if (field?.tabIndex === -1) field.focus({ preventScroll: true });
      });
    } catch (err) {
      // What is shown stays, except if it is really gone
      const gone = err instanceof CloudApiError && [403, 404].includes(err.statusCode);
      if (request === this.request && (gone || !this.note())) {
        this.note.set(null);
        this.wrong.set(this.state.errorText(err));
      }
    }
  }

  title(n: { name: string }): string {
    return titleOf(n.name);
  }
  under(n: NoteItem): string {
    return [formatWhen(n.modifiedAt), n.by ? `from ${n.by}` : n.space?.kind === 'personal' ? '' : n.space?.name, n.favourite ? 'favourite' : ''].filter(Boolean).join(', ');
  }

  async add(): Promise<void> {
    await this.make(() => this.service.create());
  }
  async saveAsNew(n: OpenNote): Promise<void> {
    await this.make(async () => {
      const text = n.text();
      const item = await this.service.create(titleOf(n.item().name), n.fileOf(text));
      const next = await this.service.load(item.id, false);
      // What was written in the meantime goes along
      if (next && n.text() !== text) next.write(n.text());
      if (next && this.note() === n) this.note.set(next);
      this.service.drop(n.item().id);
      return item;
    });
  }
  beginOf(text: string): string {
    const line = text.replace(/\s+/g, ' ').trim();
    return line.length > 120 ? `${line.slice(0, 120)}…` : line;
  }
  async rescue(d: Left): Promise<void> {
    await this.make(async () => {
      const item = await this.service.create(titleOf(d.name), new File([d.text], d.name, { type: 'text/markdown' }));
      this.throwAway(d);
      return item;
    });
  }
  throwAway(d: Left): void {
    this.service.discard(d);
    this.lost.update((all) => all.filter((x) => x.key !== d.key));
  }
  private async make(work: () => Promise<{ id: string }>): Promise<void> {
    this.making.set(true);
    this.wrong.set(null);
    try {
      const { id } = await work();
      this.fresh = this.note()?.item().id === id ? null : id;
      await this.load();
      await this.router.navigate(['/notes'], { queryParams: { id } });
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.making.set(false);
    }
  }
  async rename(n: OpenNote, field: HTMLInputElement): Promise<void> {
    this.wrong.set(null);
    try {
      await n.rename(field.value.trim());
    } catch (err) {
      // The title stays as it was typed, so that it can be put right
      this.wrong.set(`The title was not changed. ${this.state.errorText(err).replace(/^name: /, '')}`);
      return;
    }
    field.value = titleOf(n.item().name);
  }
  async star(): Promise<void> {
    const e = this.entry();
    if (!e) return;
    try {
      await this.state.client.setFavourite(e.id, !e.favourite);
      await this.load();
    } catch (err) {
      this.wrong.set(this.state.errorText(err));
    }
  }
  readonly remove = async (): Promise<string | null> => {
    const n = this.note()!;
    try {
      await n.save();
      await this.state.client.trashItem(n.item().id);
      this.service.drop(n.item().id);
      // First the question closes
      setTimeout(() => void this.router.navigate(['/notes']).then(() => this.load()));
      return null;
    } catch (err) {
      return this.state.errorText(err);
    }
  };

  // ── Writing ──

  write(): void {
    this.writing.set(true);
    setTimeout(() => this.area()?.nativeElement.focus());
  }
  tick(n: OpenNote, line: number, event: Event): void {
    n.write(tick(n.text(), line, (event.target as HTMLInputElement).checked));
  }
  onKey(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      const key = event.key.toLowerCase();
      const tool = TOOLS.find((t) => t.key === key);
      if (!tool && key !== 's') return;
      event.preventDefault();
      if (tool) this.use(tool.icon);
      else void this.note()?.save();
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey) this.goOn(event);
  }
  /** The next line of a list begins like the one before. An empty one ends the list. */
  private goOn(event: KeyboardEvent): void {
    const { nativeElement: a } = this.area()!;
    const at = a.selectionStart;
    if (at !== a.selectionEnd) return;
    const from = a.value.lastIndexOf('\n', at - 1) + 1;
    const m = /^(\s*)([-*+]|(\d{1,8})([.)]))\s(\[[ xX]\]\s)?/.exec(a.value.slice(from, at));
    if (!m) return;
    event.preventDefault();
    if (from + m[0].length === at) this.put(from, at, '\n');
    else this.put(at, at, `\n${m[1]}${m[3] ? Number(m[3]) + 1 + m[4]! : m[2]} ${m[5] ? '[ ] ' : ''}`);
  }
  use(tool: Tool): void {
    const a = this.area()?.nativeElement;
    if (!a) return;
    a.focus();
    const [from, to] = [a.selectionStart, a.selectionEnd];
    const chosen = a.value.slice(from, to);
    if (tool === 'bold' || tool === 'italic') {
      const mark = tool === 'bold' ? '**' : '_';
      if (a.value.slice(from - mark.length, from) === mark && a.value.slice(to, to + mark.length) === mark) {
        this.put(from - mark.length, to + mark.length, chosen);
        a.setSelectionRange(from - mark.length, to - mark.length);
      } else {
        this.put(from, to, mark + chosen + mark);
        a.setSelectionRange(from + mark.length, to + mark.length);
      }
      return;
    }
    if (tool === 'link') {
      const isAddress = /^https?:\/\/\S+$/.test(chosen);
      const words = isAddress ? 'text' : chosen || 'text';
      const address = isAddress ? chosen : 'https://';
      this.put(from, to, `[${words}](${address})`);
      if (isAddress || !chosen) a.setSelectionRange(from + 1, from + 1 + words.length);
      else a.setSelectionRange(from + words.length + 3, from + words.length + 3 + address.length);
      return;
    }
    const begin = a.value.lastIndexOf('\n', from - 1) + 1;
    const next = a.value.indexOf('\n', to);
    const end = next < 0 ? a.value.length : next;
    const mark = tool === 'tasks' ? '- [ ] ' : '- ';
    const lines = a.value.slice(begin, end).split('\n');
    const has = tool === 'tasks' ? /^(\s*)[-*+] \[[ xX]\] / : /^(\s*)[-*+] (?!\[[ xX]\] )/;
    const all = lines.every((l) => has.test(l));
    this.put(begin, end, lines.map((l) => (all ? l.replace(has, '$1') : l.replace(/^(\s*)(?:[-*+] (?:\[[ xX]\] )?)?/, `$1${mark}`))).join('\n'));
  }
  /** As if it was typed, so that undoing works. */
  private put(from: number, to: number, text: string): void {
    const a = this.area()!.nativeElement;
    a.setSelectionRange(from, to);
    const done = text ? document.execCommand('insertText', false, text) : from === to || document.execCommand('delete');
    if (!done) {
      a.setRangeText(text, from, to, 'end');
      this.note()?.write(a.value);
    }
  }
}
