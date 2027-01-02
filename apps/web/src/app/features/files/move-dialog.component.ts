import { Component, DestroyRef, computed, inject, input, type OnInit, output, signal } from '@angular/core';
import type { BatchResult, FileItem, FolderListing, Taken } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { TransfersService } from '../../core/transfers.service';
import { DialogComponent } from './dialog.component';

export const items = (n: number) => (n === 1 ? '1 item' : `${n} items`);

/** Where to move or copy something. Asks before anything is replaced. */
@Component({
  selector: 'app-move-dialog',
  standalone: true,
  imports: [DainasIconComponent, DialogComponent],
  template: `
    <app-dialog [heading]="heading()" [locked]="busy()" (closed)="close()">
      @if (failures().length) {
        <div class="alert-banner" data-tone="error" role="alert">
          <div>
            <strong>{{ failures().length === chosen().length ? 'Nothing was ' + done() + '.' : count(failures().length) + ' could not be ' + done() + '.' }}</strong>
            <ul>
              @for (f of failures().slice(0, 5); track f.id) { <li>{{ nameOf(f.id) }}: {{ f.error!.message }}</li> }
              @if (failures().length > 5) { <li>and {{ failures().length - 5 }} more</li> }
            </ul>
          </div>
        </div>
        <div class="dialog-actions"><button type="button" class="btn btn-primary" (click)="close()">Close</button></div>
      } @else if (clashing().length) {
        <p>{{ clashing().length === 1 ? '“' + nameOf(clashing()[0]!) + '” is already there.' : 'These names are already used there:' }}</p>
        @if (clashing().length > 1) {
          <ul class="names">
            @for (id of clashing().slice(0, 5); track id) { <li>{{ nameOf(id) }}</li> }
            @if (clashing().length > 5) { <li>and {{ clashing().length - 5 }} more</li> }
          </ul>
        }
        <p>If you replace, what is there now goes to the trash, also a whole folder.</p>
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="settle(null)">Skip</button>
          <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="settle('replace')">Replace</button>
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="settle('number')">Keep both</button>
        </div>
      } @else {
        @if (!copyOnly()) {
          <div class="ways" role="group" aria-label="What to do">
            <button type="button" [disabled]="busy()" [attr.aria-pressed]="!copying()" (click)="choose(false)">Move</button>
            <button type="button" [disabled]="busy()" [attr.aria-pressed]="copying()" (click)="choose(true)">Copy</button>
          </div>
        }
        @if (target(); as t) {
          <p>To: <strong>{{ pathText(t) }}</strong></p>
          <ul class="move-list">
            @if (t.path.length > (t.share ? 1 : 0)) {
              <li><button type="button" [disabled]="busy()" (click)="browse(t.space?.id ?? null, t.path.at(-2)?.id ?? null)"><dainas-icon name="arrowl" [size]="18" /> Up</button></li>
            } @else if (canLeave()) {
              <li><button type="button" [disabled]="busy()" (click)="chooseSpace()"><dainas-icon name="arrowl" [size]="18" /> Other spaces</button></li>
            }
            @for (f of folders(); track f.id) {
              <li><button type="button" [disabled]="busy()" (click)="browse(t.space?.id ?? null, f.id)"><dainas-icon name="folder" [size]="18" /> {{ f.name }}</button></li>
            } @empty {
              <li class="none">No folders inside.</li>
            }
          </ul>
          @if (t.space && t.space.id !== from().space?.id) {
            @if (copying()) {
              @if (t.space.kind !== 'personal') { <p>Everybody in “{{ t.space.name }}” will see the copy. Older versions stay with the original.</p> }
            } @else {
              <p>{{ from().space?.kind === 'personal' ? 'Everybody in “' + t.space.name + '” will be able to change it, and see its older versions.' : 'The other members of “' + from().space?.name + '” will no longer see it.' }}</p>
            }
          }
        } @else if (choosing()) {
          <ul class="move-list">
            @for (s of state.spaces(); track s.id) {
              <li><button type="button" (click)="browse(s.id, null)"><dainas-icon [name]="s.kind === 'personal' ? 'user' : 'users'" [size]="18" /> {{ s.kind === 'personal' ? 'My files' : s.name }}</button></li>
            }
          </ul>
        } @else if (!error()) {
          <p>Loading…</p>
        }
        @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
        <div class="dialog-actions">
          @if (busy()) { <span role="status">{{ chosen().length > 100 ? progress() + ' of ' + chosen().length : 'Working…' }}</span> }
          <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="close()">Cancel</button>
          <button type="button" class="btn btn-primary" [disabled]="busy() || !target() || (sameFolder() && !copying())" (click)="start()">{{ copying() ? 'Copy here' : 'Move here' }}</button>
        </div>
      }
    </app-dialog>
  `,
  styles: [`
    .ways { display: inline-flex; padding: 4px; margin-bottom: 0.75rem; border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-subtle); }
    .ways button { min-height: 32px; padding: 0 0.9rem; border: 0; border-radius: calc(var(--dainas-radius-sm) - 2px); background: none; color: var(--dainas-text-secondary); font: inherit; font-weight: 600; cursor: pointer; }
    .ways button[aria-pressed='true'] { background: var(--dainas-bg-surface); color: var(--dainas-text-primary); box-shadow: var(--dainas-shadow-sm); }
    .names, .alert-banner ul { margin: 0.4rem 0; padding-left: 1.2rem; overflow-wrap: anywhere; }
    .move-list { list-style: none; margin: 0.5rem 0; padding: 0; max-height: 40vh; overflow-y: auto; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-sm); }
    .move-list button { display: flex; align-items: center; gap: 0.6rem; width: 100%; min-height: 44px; padding: 0 0.8rem; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .move-list button:hover { background: var(--dainas-bg-hover); }
    .move-list .none { padding: 0.8rem; color: var(--dainas-text-muted); }
    .dialog-actions { align-items: center; }
  `]
})
export class MoveDialogComponent implements OnInit {
  readonly state = inject(CloudStateService);
  private readonly transfers = inject(TransfersService);
  readonly chosen = input.required<FileItem[]>();
  /** The folder they lie in now. */
  readonly from = input.required<FolderListing>();
  /** For what was shared for viewing, or is locked. */
  readonly copyOnly = input(false);
  readonly closed = output<void>();
  /** Something has happened: the list has to be read again. The text is for the page. */
  readonly changed = output<string>();

  readonly copying = signal(false);
  readonly target = signal<FolderListing | null>(null);
  readonly choosing = signal(false);
  readonly busy = signal(false);
  readonly progress = signal(0);
  readonly error = signal<string | null>(null);
  readonly clashing = signal<string[]>([]);
  /** Where everything goes from the first click on, also after the question. */
  private goal: FolderListing | null = null;
  /** What has the name now, for each item: only that may be replaced. */
  private readonly existing = new Map<string, string>();
  readonly failures = signal<BatchResult[]>([]);
  private finished = 0;
  private request = 0;
  private gone = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
  }

  readonly count = items;
  readonly done = computed(() => (this.copying() ? 'copied' : 'moved'));
  readonly heading = computed(() => {
    const verb = this.copying() ? 'Copy' : 'Move';
    return this.chosen().length === 1 ? `${verb} “${this.chosen()[0]!.name}”` : `${verb} ${items(this.chosen().length)}`;
  });
  /** A folder can go neither into itself nor into one that is moved with it. */
  readonly folders = computed(() => (this.target()?.items ?? []).filter((i) => i.kind === 'folder' && !this.chosen().some((c) => c.id === i.id)));
  readonly sameFolder = computed(() => this.target()?.space?.id === this.from().space?.id && (this.target()?.path.at(-1)?.id ?? null) === (this.from().path.at(-1)?.id ?? null));
  /** Members of a workspace cannot take files away from the others. */
  readonly canLeave = computed(() => (this.copying() ? this.state.spaces().length > 1 || this.from().share !== null : this.state.spaces().length > 1 && this.from().space !== null && this.from().space?.role !== 'member'));

  ngOnInit(): void {
    if (this.copyOnly()) {
      this.copying.set(true);
      if (this.from().share?.rights === 'view') return this.chooseSpace();
    }
    void this.browse(this.from().space?.id ?? null, this.from().path.at(-1)?.id ?? null);
  }

  nameOf(id: string): string {
    return this.chosen().find((i) => i.id === id)?.name ?? '';
  }

  pathText(listing: FolderListing): string {
    const space = listing.space?.kind === 'personal' ? 'My files' : (listing.space?.name ?? 'Shared');
    return [space, ...listing.path.map((p) => p.name)].join(' / ');
  }

  choose(copying: boolean): void {
    this.copying.set(copying);
    // A place that is fine for a copy can be out of reach for a move
    if (!copying && this.target()?.space?.id !== this.from().space?.id && !this.canLeave()) void this.browse(this.from().space?.id ?? null, this.from().path.at(-1)?.id ?? null);
  }

  chooseSpace(): void {
    this.request += 1;
    this.target.set(null);
    this.choosing.set(true);
  }

  async browse(spaceId: string | null, id: string | null): Promise<void> {
    const request = (this.request += 1);
    this.target.set(null); // Nothing can go to a place that is not shown
    this.choosing.set(false);
    this.error.set(null);
    try {
      const listing = await this.state.client.listFolder(id, id && !spaceId ? null : spaceId);
      if (request === this.request) this.target.set(listing);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    }
  }

  start(): void {
    this.goal = this.target();
    void this.run(this.chosen().map((i) => i.id), 'ask');
  }

  settle(how: Exclude<Taken, 'ask'> | null): void {
    const ids = this.clashing();
    if (!how) this.end();
    else void this.run(ids, how);
  }

  private async run(ids: string[], taken: Taken): Promise<void> {
    const t = this.goal!;
    const spaceId = t.space?.id;
    this.busy.set(true);
    this.error.set(null);
    this.progress.set(0);
    try {
      const results = await this.state.client.batch(
        { action: this.copying() ? 'copy' : 'move', ids, parentId: t.path.at(-1)?.id ?? null, ...(spaceId ? { spaceId } : {}), taken, ...(taken === 'replace' ? { replaces: Object.fromEntries(ids.filter((id) => this.existing.has(id)).map((id) => [id, this.existing.get(id)!])) } : {}) },
        (n) => this.progress.set(n)
      );
      this.finished += results.filter((r) => !r.error).length;
      this.wrong.push(...results.filter((r) => r.error && r.error.code !== 'NAME_TAKEN'));
      for (const r of results) if (r.error?.existing) this.existing.set(r.id, r.error.existing);
      this.clashing.set(results.filter((r) => r.error?.code === 'NAME_TAKEN').map((r) => r.id));
      if (!this.clashing().length) this.end();
    } catch (err) {
      this.clashing.set([]);
      this.error.set(this.state.errorText(err));
      this.tell(); // Some may be done already
    } finally {
      this.busy.set(false);
    }
  }
  private readonly wrong: BatchResult[] = [];

  private end(): void {
    this.clashing.set([]);
    this.tell();
    if (this.wrong.length) this.failures.set(this.wrong);
    else this.close();
  }

  private tell(): void {
    void this.state.refreshAccount().catch(() => undefined);
    const t = this.goal!;
    if (this.gone) {
      // The page went elsewhere meanwhile, and may show one of the two folders now
      for (const place of [this.from(), t]) if (place.space) this.transfers.arrived.set({ spaceId: place.space.kind === 'personal' ? null : place.space.id, folderId: place.path.at(-1)?.id ?? null });
      return;
    }
    this.changed.emit(this.finished ? `${items(this.finished)} ${this.done()} to “${this.pathText(t).split(' / ').at(-1)!}”.` : '');
  }

  close(): void {
    if (this.gone) return;
    this.gone = true;
    this.closed.emit();
  }
}
