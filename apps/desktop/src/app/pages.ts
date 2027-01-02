import { Component, computed, effect, ElementRef, inject, input, type OnDestroy, output, signal, untracked, viewChild } from '@angular/core';
import { DainasIconComponent, type IconName } from '@dainas/ui';
import { ask, copy, desktopInfo, quit, type DesktopInfo, type Folder, type Row, type Theme, type Tree, type TwoVersions } from './bridge';
import { StateService } from './state.service';
import { TreeComponent } from './tree.component';
import { did, host, initials, message, size, when } from './words';

const PAGE = `
  :host { display: flex; flex-direction: column; gap: 1rem; }
  header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; }
  .list { list-style: none; margin: 0; padding: 0; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-md); background: var(--dainas-bg-surface); }
  .list li { display: flex; align-items: center; gap: 0.85rem; padding: 0.75rem 1rem; }
  .list li + li { border-top: 1px solid var(--dainas-border-subtle); }
  .list .words { flex: 1; min-width: 0; display: flex; flex-direction: column; overflow-wrap: anywhere; }
`;

/** Two versions of one file: which one stays? */
@Component({
  selector: 'app-versions',
  standalone: true,
  imports: [DainasIconComponent],
  template: `
    <dialog #box class="dialog" aria-labelledby="versions-title" (close)="closed.emit()">
      @if (done(); as d) {
        <h2 id="versions-title">{{ d.both ? 'Both versions are kept' : 'Done' }}</h2>
        <p role="status">{{ d.both ? 'Nothing was overwritten. These two files are there:' : 'This file stays:' }}</p>
        <ul>
          @for (f of d.files; track f) {
            <li>{{ f }}</li>
          }
        </ul>
        @if (!d.both) {
          <p class="muted">The other version lies in the trash of this folder for 30 days.</p>
        }
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" (click)="open(d.files[0]!, true)">Open folder</button>
          <button type="button" class="btn btn-primary" (click)="box.close()">Close</button>
        </div>
      } @else {
        <h2 id="versions-title">{{ two().name }}</h2>
        <p>Changed in two places at once. Both versions are safe.</p>
        <div class="cards">
          @for (v of cards(); track v.title) {
            <section>
              <h3><dainas-icon name="filetext" [size]="18" />{{ v.title }}</h3>
              <dl>
                <dt>When</dt>
                <dd>{{ when(v.changed) }}</dd>
                <dt>Size</dt>
                <dd>{{ size(v.size) }}</dd>
              </dl>
              <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Open this version: ' + v.title" (click)="open(v.path)">Open this version</button>
            </section>
          }
        </div>
        <fieldset>
          <legend class="sr-only">Which version stays?</legend>
          <label class="check"><input type="radio" name="keep" (change)="keep.set('copy')" />Keep the version {{ from() }}</label>
          <label class="check"><input type="radio" name="keep" (change)="keep.set('original')" />Keep the version on the server</label>
          <label class="check"><input type="radio" name="keep" (change)="keep.set('both')" />Keep both, one of them as “conflicted copy”</label>
        </fieldset>
        <p class="muted">If one of the versions changes first, you will compare again.</p>
        @if (error(); as e) {
          <p class="notice" data-tone="error" role="alert"><dainas-icon name="info" /><span class="words">{{ e }}</span></p>
        }
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" (click)="box.close()">Decide later</button>
          <button type="button" class="btn btn-primary" [disabled]="!keep() || busy()" (click)="apply()">Apply</button>
        </div>
      }
    </dialog>
  `,
  styles: [
    `
      .dialog { width: min(680px, calc(100vw - 2rem)); }
      .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 1rem; margin: 1rem 0; }
      section { padding: 1rem; border: 1px solid var(--dainas-border-control); border-radius: var(--dainas-radius-md); }
      h3 { display: flex; align-items: center; gap: 0.5rem; margin: 0; font-size: 1rem; }
      dl { display: grid; grid-template-columns: 5rem 1fr; gap: 0.3rem; margin: 0.75rem 0; }
      dt { color: var(--dainas-text-muted); }
      dd { margin: 0; }
      fieldset { margin: 0 0 0.75rem; padding: 0; border: 0; }
      li { overflow-wrap: anywhere; }
    `
  ]
})
export class VersionsComponent {
  readonly folder = input.required<string>();
  readonly version = input.required<TwoVersions>();
  readonly closed = output<void>();
  protected readonly two = signal<TwoVersions>(null!);
  protected readonly keep = signal<'copy' | 'original' | 'both' | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly done = signal<{ both: boolean; files: string[] } | null>(null);
  protected readonly when = when;
  protected readonly size = size;
  protected readonly from = computed(() => (this.two().thisComputer ? 'on this computer' : `from ${this.two().device}`));
  protected readonly cards = computed(() => [
    { ...this.two().copy, title: this.two().thisComputer ? 'On this computer' : `From ${this.two().device}` },
    { ...this.two().original, title: 'On the server' }
  ]);
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');

  constructor() {
    // What is shown stays the same while somebody reads it
    const first = effect(() => {
      if (untracked(this.two) === null) this.two.set(this.version());
      first.destroy();
    });
    effect(() => {
      const box = this.box().nativeElement;
      if (!box.open) box.showModal();
    });
  }

  protected async open(path: string, around = false): Promise<void> {
    await ask('open', { id: this.folder(), path, around }).catch((e: unknown) => this.error.set(message(e)));
  }

  protected async apply(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    const two = this.two();
    try {
      const keep = this.keep()!;
      await ask('decide', { id: this.folder(), version: two.id, keep, seen: [two.copy.mark, two.original.mark] });
      this.done.set({ both: keep === 'both', files: keep === 'both' ? [two.original.path, two.copy.path] : [two.original.path] });
    } catch (e) {
      const now = (await ask<TwoVersions[]>('versions', { id: this.folder() }).catch(() => [])).find((v) => v.id === two.id);
      if (now) this.two.set(now);
      this.error.set(message(e));
    } finally {
      this.busy.set(false);
    }
  }
}

@Component({
  selector: 'app-files',
  standalone: true,
  imports: [DainasIconComponent],
  template: `
    <header>
      <nav aria-label="Where you are">
        <button type="button" class="link" (click)="go(null)">Files</button>
        @for (s of way(); track s.id; let last = $last) {
          <dainas-icon name="chevr" [size]="14" />
          <button type="button" class="link" [attr.aria-current]="last ? 'page' : null" (click)="go(s.id)">{{ s.name }}</button>
        }
      </nav>
      <form class="actions" role="search" (submit)="search($event)">
        <input class="form-input search" name="words" type="search" aria-label="Search in the web app" placeholder="Search in the web app" />
        <button type="button" class="btn btn-secondary" (click)="openFolder()"><dainas-icon name="folderopen" [size]="18" />Open folder</button>
      </form>
    </header>
    <h1 class="sr-only">Files</h1>
    @if (rows().length) {
      <table>
        <thead>
          <tr><th>Name</th><th>Status</th><th>Size</th><th>Changed</th><th><span class="sr-only">Actions</span></th></tr>
        </thead>
        <tbody>
          @for (r of rows(); track r.id ?? r.name; let i = $index) {
            @let last = i >= rows().length - 3;
            <tr>
              <td>
                <span class="name">
                  <dainas-icon [name]="r.folder ? 'folder' : 'file'" [size]="18" />
                  @if (r.folder && r.id) {
                    <button type="button" class="link plain" (click)="go(r.id)">{{ r.name }}</button>
                  } @else if (r.path) {
                    <button type="button" class="link plain" (click)="open(r)">{{ r.name }}</button>
                  } @else {
                    <span>{{ r.name }}</span>
                  }
                </span>
              </td>
              <td>
                <span class="status" [class.warn]="r.status === 'two'"><dainas-icon [name]="STATUS[r.status].icon" [size]="16" />{{ STATUS[r.status].text }}</span>
              </td>
              <td>{{ r.folder && !r.id ? '' : size(r.size) }}</td>
              <td>{{ when(r.changed) }}</td>
              <td class="more" (keydown)="menu() === r.id && keys($event)">
                @if (r.id) {
                  <button type="button" class="link" [id]="'more-' + r.id" aria-haspopup="menu" [attr.aria-expanded]="menu() === r.id" [attr.aria-label]="'Actions for ' + r.name" (click)="toggle(r.id, $event)"><dainas-icon name="more" [size]="18" /></button>
                  @if (menu() === r.id) {
                    <div role="menu" [class.up]="last && rows().length > 5" [attr.aria-label]="'Actions for ' + r.name" (focusout)="left($event)">
                      <button type="button" role="menuitem" (click)="page(r, 'share')">Share (in web)</button>
                      <button type="button" role="menuitem" (click)="copyLink(r)">Copy link</button>
                      @if (!r.folder) { <button type="button" role="menuitem" (click)="page(r, 'versions')">Versions (in web)</button> }
                      <button type="button" role="menuitem" (click)="page(r, 'open')">Open on the web</button>
                      @if (onDemand() && r.path && (r.folder || r.status === 'same')) { <button type="button" role="menuitem" (click)="free(r)">Free up space</button> }
                    </div>
                  }
                }
              </td>
            </tr>
          }
        </tbody>
      </table>
      <p class="muted" role="status">{{ said() }}</p>
    } @else if (loaded()) {
      <p class="muted">This folder is empty. Whatever you put into it here or on another device appears in both places.</p>
    }
  `,
  styles: [
    PAGE,
    `
      nav { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; }
      nav [aria-current] { color: var(--dainas-text-primary); }
      .search { width: 16rem; }
      table { width: 100%; border-collapse: separate; border-spacing: 0; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-md); background: var(--dainas-bg-surface); }
      th { padding: 0.6rem 1rem; background: var(--dainas-bg-subtle); color: var(--dainas-text-secondary); font-size: 0.8rem; text-align: left; }
      td { padding: 0.65rem 1rem; border-top: 1px solid var(--dainas-border-subtle); font-size: 0.9rem; }
      th:not(:first-child), td:not(:first-child) { white-space: nowrap; }
      .name, .status { display: flex; align-items: center; gap: 0.6rem; overflow-wrap: anywhere; }
      .name dainas-icon { color: var(--dainas-accent); }
      .status { gap: 0.4rem; color: var(--dainas-text-muted); }
      .warn { color: var(--dainas-warning); }
      .plain { color: inherit; font-weight: 400; }
      td.more { position: relative; width: 1%; padding: 0.2rem 0.6rem; }
      .more > button { display: grid; place-items: center; min-width: 32px; min-height: 32px; }
      [role='menu'] { position: absolute; top: 100%; right: 0.6rem; z-index: 1; display: flex; flex-direction: column; min-width: 12rem; padding: 0.3rem; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-md); background: var(--dainas-bg-surface); box-shadow: 0 6px 20px rgb(0 0 0 / 0.18); }
      [role='menu'].up { top: auto; bottom: 100%; }
      [role='menuitem'] { padding: 0.5rem 0.7rem; border: 0; border-radius: var(--dainas-radius-sm); background: none; color: var(--dainas-text-primary); font: inherit; text-align: left; cursor: pointer; }
      [role='menuitem']:hover, [role='menuitem']:focus { background: var(--dainas-bg-subtle); }
    `
  ]
})
export class FilesComponent implements OnDestroy {
  private readonly state = inject(StateService);
  protected readonly STATUS: Record<Row['status'], { text: string; icon: IconName }> = {
    same: { text: 'Synced', icon: 'check' },
    away: { text: 'Online only', icon: 'server' },
    passing: { text: 'Syncing', icon: 'refresh' },
    waits: { text: 'Waiting', icon: 'refresh' },
    two: { text: 'Two versions', icon: 'copy' },
    serverOnly: { text: 'On the server only', icon: 'server' },
    hereOnly: { text: 'Only here so far', icon: 'monitor' }
  };
  protected readonly when = when;
  protected readonly size = size;
  protected readonly onDemand = computed(() => this.state.folder()?.onDemand === true);
  protected readonly rows = signal<Row[]>([]);
  protected readonly way = signal<Array<{ id: string; name: string }>>([]);
  protected readonly loaded = signal(false);
  private readonly at = signal<string | null>(null);
  private last = '';

  constructor() {
    effect(() => {
      const f = this.state.folder();
      const at = this.at();
      if (!f) return;
      // Not for each piece of a large file
      const now = JSON.stringify([f.id, at, f.state, f.lastChange, f.passing?.path, f.waiting, f.problems.length]);
      if (now === this.last) return;
      if (this.last && JSON.parse(this.last)[0] !== f.id && at) {
        this.last = '';
        untracked(() => this.at.set(null));
        return;
      }
      this.last = now;
      void this.load(f.id, at);
    });
  }

  /** A file comes or goes here without any change of the folder, so nobody tells it. */
  private readonly again = setInterval(() => {
    const f = this.state.folder();
    const rows = this.rows();
    const shown = rows.filter((r) => r.path && !r.folder && (r.status === 'same' || r.status === 'away'));
    if (!f || !this.onDemand() || document.hidden || !shown.length) return;
    ask<boolean[]>('away', { id: f.id, paths: shown.map((r) => r.path) }).then((away) => {
      if (this.rows() !== rows || shown.every((r, i) => (r.status === 'away') === away[i])) return;
      const now = new Map(shown.map((r, i) => [r.id, away[i] ? 'away' as const : 'same' as const]));
      this.rows.set(rows.map((r) => ({ ...r, status: now.get(r.id) ?? r.status })));
    }, () => undefined);
  }, 3000);

  ngOnDestroy(): void {
    clearInterval(this.again);
  }

  private async load(id: string, folder: string | null): Promise<void> {
    try {
      const got = await ask<{ way: Array<{ id: string; name: string }>; rows: Row[] }>('files', { id, folder });
      if (folder !== this.at() || id !== this.state.folder()?.id) return;
      this.way.set(got.way);
      this.rows.set(got.rows);
      this.loaded.set(true);
    } catch (e) {
      if (folder) this.at.set(null); // It was deleted while somebody looked into it
      else this.state.error.set(message(e));
    }
  }

  // ── The same actions as in the menus of file managers ──

  protected readonly menu = signal<string | null>(null);
  protected readonly said = signal('');

  protected toggle(id: string, e: Event): void {
    this.said.set('');
    this.menu.update((now) => (now === id ? null : id));
    const cell = (e.currentTarget as HTMLElement).parentElement!;
    setTimeout(() => cell.querySelector<HTMLElement>('[role=menuitem]')?.focus());
  }

  private close(): void {
    const id = this.menu();
    this.menu.set(null);
    document.getElementById(`more-${id}`)?.focus();
  }

  protected keys(e: KeyboardEvent): void {
    const all = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role=menuitem]')];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 + all.length, Home: 0, End: all.length - 1 }[e.key];
    if (e.key === 'Escape') this.close();
    else if (to === undefined || !all.length) return;
    else all[to % all.length]!.focus();
    e.preventDefault();
  }

  protected left(e: FocusEvent): void {
    const to = e.relatedTarget as HTMLElement | null;
    // The button itself closes it when it is pressed again
    if (!(e.currentTarget as HTMLElement).contains(to) && to?.id !== `more-${this.menu()}`) this.menu.set(null);
  }

  protected page(r: Row, show: 'share' | 'versions' | 'open'): void {
    this.close();
    void this.state.do('item_page', { id: this.state.folder()!.id, item: r.id, show });
  }

  protected async copyLink(r: Row): Promise<void> {
    this.close();
    const link = await this.state.do<string>('item_page', { id: this.state.folder()!.id, item: r.id, show: 'link' });
    if (!link) return;
    await copy(link).then(
      () => this.said.set(`The link to ${r.name} is copied.`),
      (e: unknown) => this.state.error.set(message(e))
    );
  }

  protected async free(r: Row): Promise<void> {
    this.close();
    const said = await this.state.do<string>('free', { id: this.state.folder()!.id, path: r.path });
    if (!said) return;
    this.said.set(said);
    void this.load(this.state.folder()!.id, this.at());
  }

  protected go(id: string | null): void {
    this.menu.set(null);
    this.at.set(id);
  }

  protected open(r: Row): void {
    void this.state.do('open', { id: this.state.folder()!.id, path: r.path });
  }

  protected openFolder(): void {
    const names = this.way().map((s) => s.name);
    const known = this.rows().find((r) => r.path);
    const path = known ? known.path!.split('/').slice(0, -1).join('/') : names.join('/');
    void this.state.do('open', { id: this.state.folder()!.id, path, around: false });
  }

  protected search(e: Event): void {
    e.preventDefault();
    const search = String(new FormData(e.target as HTMLFormElement).get('words') ?? '').trim();
    void this.state.do('open_web', { id: this.state.folder()!.id, search: search || undefined });
  }
}

@Component({
  selector: 'app-activity',
  standalone: true,
  imports: [DainasIconComponent, VersionsComponent],
  template: `
    @let f = folder();
    <header>
      <h1>Sync activity</h1>
      <div class="actions">
        @if (f.state === 'paused') {
          <button type="button" class="btn btn-secondary" (click)="run('go_on')"><dainas-icon name="play" [size]="18" />Go on</button>
        } @else if (f.state !== 'signedOut' && f.state !== 'stopped') {
          <button type="button" class="btn btn-secondary" (click)="run('pause')"><dainas-icon name="pause" [size]="18" />Pause</button>
          <button type="button" class="btn btn-secondary" (click)="run('go_on')"><dainas-icon name="refresh" [size]="18" />Sync now</button>
        }
      </div>
    </header>
    @if (needs()) {
      <h2>Needs you, {{ needs() }}</h2>
      <ul class="list needs">
        @for (v of two(); track v.id) {
          <li>
            <dainas-icon name="copy" />
            <span class="words"><strong>{{ v.name }}</strong><span class="muted">Changed {{ v.thisComputer ? 'here' : 'on ' + v.device }} and on the server.</span></span>
            <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Compare the versions of ' + v.name" (click)="comparing.set(v)">Compare</button>
          </li>
        }
        @for (p of f.problems; track p.path + p.text) {
          <li>
            <dainas-icon name="info" />
            <span class="words">
              @if (p.path) {
                <strong>{{ p.path }}</strong>
              }
              <span class="muted">{{ p.text }}</span>
            </span>
            @if (p.missing) {
              <button type="button" class="btn btn-primary btn-sm" (click)="missing(false)">Fetch them again</button>
              <button type="button" class="btn btn-danger btn-sm" (click)="missing(true)">Delete them on the server too</button>
            } @else {
              @if (p.path) {
                <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Show ' + p.path + ' in its folder'" (click)="show(p.path)">Show</button>
              }
              <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Try again: ' + (p.path || p.text)" (click)="run('try_again')">Try again</button>
            }
          </li>
        }
      </ul>
    }
    <h2>Now and recent</h2>
    @if (f.passing || f.recent.length) {
      <ul class="list">
        @if (f.passing; as p) {
          <li>
            <dainas-icon [name]="p.sending ? 'upload' : 'download'" />
            <span class="words">
              {{ p.path }}
              <progress [value]="p.done" [max]="p.total" [attr.aria-label]="p.path"></progress>
              <span class="muted">{{ p.sending ? 'Uploading' : 'Downloading' }} {{ size(p.done) }} of {{ size(p.total) }}{{ p.speed ? ', ' + size(p.speed) + '/s' : '' }}</span>
            </span>
          </li>
        }
        @for (r of f.recent; track $index) {
          <li>
            <dainas-icon name="check" />
            <span class="words">{{ r.path }}<span class="muted">{{ did(r.what) }}, {{ when(r.at) }}</span></span>
            <button type="button" class="icon-button" [attr.aria-label]="'Show ' + r.path + ' in its folder'" (click)="show(r.path)"><dainas-icon name="folderopen" /></button>
          </li>
        }
      </ul>
    } @else {
      <p class="muted">Nothing has changed since this app was started.</p>
    }
    @if (comparing(); as v) {
      <app-versions [folder]="f.id" [version]="v" (closed)="comparing.set(null)" />
    }
  `,
  styles: [PAGE, `
    .needs dainas-icon { color: var(--dainas-warning); }
    .list > li > dainas-icon { color: var(--dainas-accent); }
    .needs > li > dainas-icon { color: var(--dainas-warning); }
    progress { width: min(320px, 100%); height: 6px; margin: 0.3rem 0; accent-color: var(--dainas-accent); }
  `]
})
export class ActivityComponent {
  private readonly state = inject(StateService);
  protected readonly folder = computed(() => this.state.folder()!);
  protected readonly two = signal<TwoVersions[]>([]);
  protected readonly comparing = signal<TwoVersions | null>(null);
  protected readonly needs = computed(() => this.two().length + this.folder().problems.length);
  protected readonly size = size;
  protected readonly when = when;
  protected readonly did = did;

  constructor() {
    effect(() => {
      const f = this.folder();
      this.comparing();
      ask<TwoVersions[]>('versions', { id: f.id }).then((v) => f.id === this.folder().id && this.two.set(v), () => undefined);
    });
  }

  protected run(name: string): void {
    void this.state.do(name, { id: this.folder().id });
  }

  protected missing(remove: boolean): void {
    void this.state.do('missing', { id: this.folder().id, delete: remove });
  }

  protected show(path: string): void {
    void this.state.do('open', { id: this.folder().id, path, around: true });
  }
}

@Component({
  selector: 'app-folders',
  standalone: true,
  imports: [DainasIconComponent, TreeComponent],
  template: `
    <h1>Synced folders</h1>
    <p class="muted">Kept in {{ folder().id }}</p>
    @if (tree(); as t) {
      <app-tree [tree]="t" (changed)="out.set($event)" (demanded)="onDemand.set($event)" />
      @if (going().length) {
        <p class="notice" data-tone="warning">
          <dainas-icon name="info" />
          <span class="words">{{ going().join(', ') }} will be removed from this computer as soon as everything in it has been sent. It stays on the server.</span>
        </p>
      }
      <p class="notice"><dainas-icon name="info" /><span class="words">Folders without a tick are simply not shown on this computer.</span></p>
      <div class="actions end">
        <button type="button" class="btn btn-secondary" [disabled]="!touched()" (click)="load()">Cancel</button>
        <button type="button" class="btn btn-primary" [disabled]="!touched() && !fresh()" (click)="apply()">{{ fresh() ? 'Start syncing' : 'Apply' }}</button>
      </div>
      @if (applied()) {
        <p role="status">Saved. The folders are brought in line now.</p>
      }
    }
  `,
  styles: [PAGE]
})
export class FoldersComponent {
  private readonly state = inject(StateService);
  protected readonly folder = computed(() => this.state.folder()!);
  protected readonly tree = signal<Tree | null>(null);
  protected readonly out = signal<string[] | null>(null);
  protected readonly onDemand = signal<boolean | null>(null);
  protected readonly touched = computed(() => this.out() !== null || this.onDemand() !== null);
  protected readonly applied = signal(false);
  /** Connected, and closed before anybody had chosen. Without a change everything is wanted. */
  protected readonly fresh = computed(() => this.folder().state === 'new');
  /** Names of what is here now and is to go. */
  protected readonly going = computed(() => {
    const all = this.tree()?.folders ?? [];
    return (this.out() ?? []).map((id) => all.find((f) => f.id === id)).filter((f) => f?.here).map((f) => f!.name);
  });
  private readonly id = computed(() => this.folder().id);

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
  }

  protected async load(): Promise<void> {
    this.out.set(null);
    this.onDemand.set(null);
    this.applied.set(false);
    this.tree.set((await this.state.do<Tree>('folders', { id: this.id() })) ?? null);
  }

  protected async apply(): Promise<void> {
    await this.state.do('choose', { id: this.id(), out: this.out() ?? undefined, onDemand: this.onDemand() ?? undefined });
    if (this.state.error()) return;
    await this.load();
    this.applied.set(true);
  }
}

@Component({
  selector: 'app-accounts',
  standalone: true,
  imports: [DainasIconComponent],
  template: `
    <header>
      <h1>Accounts</h1>
      <button type="button" class="btn btn-primary" (click)="state.adding.set(true)"><dainas-icon name="plus" [size]="18" />Add folder or account</button>
    </header>
    <ul class="list">
      @for (f of folders(); track f.id) {
        <li>
          <span class="avatar" aria-hidden="true">{{ initials(f.user) }}</span>
          <span class="words">
            <strong>{{ title(f) }}</strong>
            <span class="muted">{{ f.user }} at {{ host(f.server) }}, in {{ f.id }}</span>
            <span class="muted">This computer is called {{ f.device }}{{ f.since ? ', connected ' + when(f.since) : '' }}. Its key lies {{ f.keyRemembered ? state.state()!.system === 'windows' ? 'in the Credential Manager of Windows' : 'in the keyring of your desktop' : 'only in the memory: you sign in again after a restart' }}.</span>
          </span>
          @if (f.state === 'signedOut') {
            <button type="button" class="btn btn-primary btn-sm" (click)="again(f)">Sign in again</button>
          }
          <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Sign out ' + title(f)" (click)="leaving.set(f); box.showModal()">Sign out</button>
        </li>
      }
    </ul>
    <p class="notice"><dainas-icon name="info" /><span class="words">Signing out stops syncing. Files already on this computer stay.</span></p>
    <dialog #box class="dialog" aria-labelledby="out-title">
      <h2 id="out-title">Sign out {{ leaving() ? title(leaving()!) : '' }}?</h2>
      <p>The files in {{ leaving()?.id }} stay as they are, but nothing is kept in step any more. What was not sent yet is then only on this computer.</p>
      @if (leaving()?.onDemand) {
        <p>Files that are online only are not shown in this folder any more. They stay on the server.</p>
      }
      <div class="dialog-actions">
        <button type="button" class="btn btn-secondary" (click)="box.close()">Cancel</button>
        <button type="button" class="btn btn-danger" (click)="box.close(); signOut()">Sign out</button>
      </div>
    </dialog>
  `,
  styles: [PAGE, '.avatar { display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 40px; flex-shrink: 0; border-radius: 50%; background: var(--dainas-accent-tint); color: var(--dainas-accent); font-weight: 700; font-size: 0.85rem; }']
})
export class AccountsComponent {
  protected readonly state = inject(StateService);
  protected readonly folders = computed(() => this.state.state()!.folders);
  protected readonly leaving = signal<Folder | null>(null);
  protected readonly host = host;
  protected readonly initials = initials;
  protected readonly when = when;

  protected title(f: Folder): string {
    return f.kind === 'share' ? `${f.place}, shared with you` : f.place || 'My files';
  }

  protected async signOut(): Promise<void> {
    const done = await this.state.do<{ stillKnown: boolean }>('sign_out', { id: this.leaving()!.id });
    if (done?.stillKnown) this.state.error.set('Signed out here, but the server could not be told. Remove this computer in the browser: Settings, Security and devices.');
  }

  protected again(f: Folder): void {
    void this.state.do('sign_in_again', { id: f.id });
  }
}

@Component({
  selector: 'app-settings',
  standalone: true,
  template: `
    <h1>Settings</h1>
    <ul class="list">
      <li>
        <span class="words"><strong id="alone">Start when I sign in</strong><span class="muted">In the background, without this window.</span></span>
        <input type="checkbox" role="switch" aria-labelledby="alone" [checked]="state.state()!.startsAlone" (change)="alone($event)" />
      </li>
      <li>
        <span class="words">
          <strong id="metered">Pause large files on metered networks</strong>
          <span class="muted">Files over 10 MB wait for Wi-Fi or cable.{{ state.state()!.metered ? ' This network is metered now, as your system says.' : '' }}</span>
        </span>
        <input type="checkbox" role="switch" aria-labelledby="metered" [checked]="state.state()!.spareMetered" (change)="spare($event)" />
      </li>
      <li>
        <span class="words"><label for="limit"><strong>Upload limit</strong></label><span class="muted">For all folders and accounts together.</span></span>
        <select id="limit" class="form-input" (change)="limit($event)">
          @for (kb of limits(); track kb) {
            <option [value]="kb" [selected]="state.state()!.uploadLimit === kb">{{ kb ? size(kb * 1000) + ' in a second' : 'No limit' }}</option>
          }
        </select>
      </li>
      <li>
        <span class="words"><label for="theme"><strong>Theme</strong></label><span class="muted">Match system follows the colours of your desktop.</span></span>
        <select id="theme" class="form-input" [value]="state.state()!.theme" (change)="theme($event)">
          <option value="system" [selected]="state.state()!.theme === 'system'">Match system</option>
          <option value="light" [selected]="state.state()!.theme === 'light'">Light</option>
          <option value="dark" [selected]="state.state()!.theme === 'dark'">Dark</option>
        </select>
      </li>
      <li>
        <span class="words">
          <strong>Version {{ state.state()!.version }}</strong>
          @if (info(); as i) {
            <span class="muted">{{ i.package }} on {{ i.display }}{{ i.name ? ', ' + i.name : '' }}. A test version: keep another copy of your files.</span>
            @if (i.updated) { <span role="status">A newer version is installed. Quit, and open the app again to use it.</span> }
          }
        </span>
      </li>
      <li>
        <span class="words">
          <strong>Free software</strong>
          <span class="muted">Under the AGPL, version 3, without any warranty: you may use, change and pass it on. The libraries in it have licences of their own, and their texts come with the app.</span>
        </span>
        <button type="button" class="btn btn-secondary btn-sm" (click)="about('licence')">Licence</button>
        <button type="button" class="btn btn-secondary btn-sm" (click)="about('source')">Source code</button>
      </li>
      <li>
        <span class="words">
          <strong>Quit</strong>
          <span class="muted">Nothing is kept in step until you open the app again.{{ info() && !info()!.tray ? ' Your desktop shows no icons of programs in its bar, so closing the window keeps the app running unseen.' : '' }}</span>
        </span>
        <button type="button" class="btn btn-secondary btn-sm" (click)="quit()">Quit 6DAiNAS Cloud</button>
      </li>
    </ul>
  `,
  styles: [PAGE, 'select { width: auto; } [role=switch] { width: 22px; height: 22px; accent-color: var(--dainas-accent); }']
})
export class SettingsComponent {
  protected readonly state = inject(StateService);
  protected readonly info = signal<DesktopInfo | null>(null);
  protected readonly size = size;
  /** Also one that was written into the file by hand. */
  protected readonly limits = computed(() => [...new Set([0, 100, 250, 500, 1000, 2000, 5000, 10_000, this.state.state()!.uploadLimit])].sort((a, b) => a - b));
  protected readonly quit = quit;

  constructor() {
    desktopInfo().then((i) => this.info.set(i), () => undefined);
  }

  protected async alone(e: Event): Promise<void> {
    const box = e.target as HTMLInputElement;
    await this.state.do('set', { startsAlone: box.checked });
    if (this.state.error()) box.checked = !box.checked;
  }

  protected async spare(e: Event): Promise<void> {
    const box = e.target as HTMLInputElement;
    await this.state.do('set', { spareMetered: box.checked });
    if (this.state.error()) box.checked = !box.checked;
  }

  protected about(show: 'licence' | 'source'): void {
    void this.state.do('about', { show });
  }

  protected limit(e: Event): void {
    void this.state.do('set', { uploadLimit: Number((e.target as HTMLSelectElement).value) });
  }

  protected theme(e: Event): void {
    void this.state.setTheme((e.target as HTMLSelectElement).value as Theme);
  }
}
