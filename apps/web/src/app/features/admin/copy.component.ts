import { Component, type OnDestroy, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { CopyChange, CopyDetails, Job } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatFull } from '../../core/format';
import { patiently } from '../../core/jobs';

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const WHAT: Record<CopyChange['what'], string> = { new: 'New', changed: 'Changed', moved: 'Moved or renamed' };

/** A backup beside the running server, or the server as it was before one replaced it. */
@Component({
  selector: 'app-copy',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    <div class="page-stack">
      <div>
        <a routerLink="/admin/backup">Back to Backup</a>
        <h1>{{ title() }}</h1>
        <p class="page-subtitle">{{ side === 'copy' ? 'The server keeps running. This copy is separate.' : 'Kept after it was replaced. Nobody can open it until you put it back.' }}</p>
      </div>
      <div aria-live="polite">
        @if (error()) {
          <div class="alert-banner" data-tone="error"><span>{{ error() }}</span></div>
        }
        @if (job(); as j) {
          <div class="alert-banner" data-tone="warning"><span>{{ doing[j.kind] ?? 'Working' }}{{ j.progress ? ': ' + j.progress : '…' }}{{ j.kind === 'replace' ? ' You will be asked to sign in again.' : '' }}</span></div>
        } @else if (copy()?.state === 'ready' && copy()!.missing) {
          <div class="alert-banner" data-tone="error"><span>{{ files(copy()!.missing) }} of this state cannot be opened: damaged {{ side === 'copy' ? 'both in the backup and on the server' : 'or missing on the disk' }}. {{ copy()!.consequences?.missingFiles?.join(', ') }}</span></div>
        } @else if (copy()?.state === 'ready' && side === 'copy') {
          <div class="alert-banner" data-tone="success"><span>Check passed: {{ files(copy()!.files) }}, every checksum matches, the database opens. Checked {{ when(copy()!.madeAt!) }}.{{ copy()!.repaired ? ' ' + files(copy()!.repaired) + ' on the server were damaged and are repaired now.' : '' }}</span></div>
        } @else if (copy() && copy()!.state !== 'ready') {
          <div class="alert-banner" data-tone="error"><span>This was interrupted. {{ copy()!.state === 'making' ? 'Start the same restore again to go on, or delete the copy.' : 'Delete it once more.' }}</span></div>
        }
      </div>
      @if (copy(); as c) {
        @if (c.state === 'ready') {
          <div class="card-grid">
            <section class="surface-card"><h2>Files</h2><p class="big">{{ c.files }}</p><p class="page-subtitle">{{ bytes(c.bytes) }}</p></section>
            <section class="surface-card"><h2>People</h2><p class="big">{{ c.people }}</p><p class="page-subtitle">At that time</p></section>
            @if (side === 'copy') {
              <section class="surface-card"><h2>Took</h2><p class="big">{{ duration(c.seconds) }}</p><p class="page-subtitle">From the backup disk</p></section>
            }
          </div>
          @if (c.consequences; as k) {
            <section class="surface-card stack">
              <h2>Before you replace the server</h2>
              @if (k.changes) {
                <p>Changes made after {{ when(c.backupFrom) }} would be gone: {{ changesText(k.changes) }}{{ k.changedBy ? ' by ' + people(k.changedBy) : '' }}. Look at the list and tell them first.</p>
              } @else {
                <p>No file was added or changed since.</p>
              }
              @if (k.returning) {
                <p>{{ files(k.returning) }} that {{ k.returning === 1 ? 'was' : 'were' }} deleted since come back.</p>
              }
              @if (c.missingOnServer) {
                <p>{{ files(c.missingOnServer) }} of the running server cannot be opened even now, and would be missing if you put it back later.</p>
              }
              @if (k.trash.added) {
                <p>{{ k.trash.added === 1 ? 'One item' : k.trash.added + ' items' }} in the trash {{ k.trash.added === 1 ? 'was' : 'were' }} added since and would be gone too.</p>
              }
              @if (k.trash.returning) {
                <p>The trash of that time comes back, with {{ k.trash.returning === 1 ? 'one item' : k.trash.returning + ' items' }}. It is kept for another 30 days.</p>
              }
              @if (k.links) {
                <p>{{ k.links === 1 ? 'One public link ends.' : k.links + ' public links end.' }} Other shares stay as they are now.</p>
              }
              @for (r of k.sharedAgain; track $index) {
                <div class="alert-banner" data-tone="warning"><span>“{{ r.item }}” is shared with {{ r.people.join(', ') }}. {{ files(r.files) }} in it {{ r.files === 1 ? 'is' : 'are' }} not there for them now, and would be readable again.</span></div>
              }
              @for (r of k.newReaders; track $index) {
                <div class="alert-banner" data-tone="warning"><span>{{ files(r.files) }} come{{ r.files === 1 ? 's' : '' }} back into "{{ r.space }}", also as earlier content or in the trash, where {{ r.people.join(', ') }} can read {{ r.files === 1 ? 'it' : 'them' }} now. At that time they could not.</span></div>
              }
              @for (w of k.workspaces; track $index) {
                <p>The deleted workspace "{{ w.name }}" comes back. {{ w.owners.length ? 'Owner: ' + w.owners.join(', ') + '.' : 'Nobody who owned it is left, so you become its owner.' }} Other members have to be invited again.</p>
              }
              @if (k.removedPeople.length) {
                <p>Files of removed people come back: {{ k.removedPeople.join(', ') }}. Their accounts stay disabled.</p>
              }
              <p>Everybody has to sign in again on every device. Uploads that are running stop.</p>
              <div class="alert-banner" data-tone="success"><span>People, passwords and rights stay as they are now.{{ withdrawn() ? ' Withdrawn rights stay withdrawn: ' + withdrawn() + '.' : '' }}</span></div>
              <p class="page-subtitle">{{ side === 'copy' ? 'The replaced server is kept until you delete it.' : 'The present state is kept in its place, until you delete it.' }}</p>
              @if (k.changes) {
                <div class="buttons">
                  <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="toggleList()">{{ list() ? 'Hide the list' : 'Show ' + (k.changes === 1 ? 'the change' : 'the ' + k.changes + ' changes') }}</button>
                  @if (list()) {
                    <button type="button" class="btn btn-secondary" (click)="download()">Download the list</button>
                  }
                </div>
              }
              @if (list(); as l) {
                <ul class="rows changes" aria-label="Changes since the backup">
                  @for (one of l.items.slice(0, 200); track $index) {
                    <li><div class="text"><strong>{{ one.path }}</strong><small>{{ what[one.what] }} · {{ one.person ?? 'Unknown' }}{{ one.space ? ' · ' + one.space : '' }} · {{ when(one.at) }}</small></div></li>
                  }
                </ul>
                @if (l.total > 200) {
                  <p class="page-subtitle">The first 200 of {{ l.total }}. {{ l.total > l.items.length ? 'The download has the first ' + l.items.length + '.' : 'The download has all.' }}</p>
                }
              }
            </section>
          }
          <form class="surface-card stack" (ngSubmit)="replace()">
            @if (side === 'copy' && replacedExists()) {
              <p>The server that was replaced last time is still kept. <a routerLink="/admin/backup/restores/replaced">Delete it first</a>, then this copy can replace the server.</p>
            } @else {
              <div class="form-field">
                <label for="server-name">Type the server name to confirm</label>
                <input id="server-name" name="server-name" type="text" class="form-input" autocomplete="off" spellcheck="false" [(ngModel)]="typed" aria-describedby="server-name-hint" />
                <span class="field-hint" id="server-name-hint">{{ c.serverName }}</span>
              </div>
            }
            @if (side === 'copy' && c.missing) {
              <label class="check"><input type="checkbox" name="accept-missing" [(ngModel)]="acceptMissing" /> I know that {{ files(c.missing) }} cannot be opened afterwards</label>
            }
            <div class="buttons">
              <button type="submit" class="btn btn-danger" [disabled]="blocked() || (side === 'copy' && c.missing > 0 && !acceptMissing) || typed.trim().toLowerCase() !== c.serverName.toLowerCase() || (side === 'copy' && replacedExists())">{{ side === 'copy' ? 'Replace the server' : 'Put it back' }}</button>
              <a routerLink="/admin/backup" class="btn btn-secondary">{{ side === 'copy' ? 'Keep only as a copy' : 'Keep it for now' }}</a>
              @if (!deleting()) {
                <button type="button" class="btn btn-secondary" [disabled]="blocked()" (click)="deleting.set(true)">{{ side === 'copy' ? 'Delete the copy' : 'Delete it' }}</button>
              }
            </div>
          </form>
        }
        @if (deleting() || c.state !== 'ready') {
          <section class="surface-card stack">
            <p>{{ side === 'copy' ? 'The backup itself stays on the backup disk.' : 'Changes that exist only there are gone for good.' }}</p>
            <div class="buttons">
              <button type="button" class="btn btn-danger" [disabled]="blocked()" (click)="remove()">Delete now</button>
              @if (c.state === 'ready') {
                <button type="button" class="btn btn-secondary" (click)="deleting.set(false)">Cancel</button>
              }
            </div>
          </section>
        }
      }
    </div>
  `,
  styles: [`
    .buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }
    .stack p { margin: 0; }
    .card-grid h2 { margin: 0; font-size: 0.85rem; color: var(--dainas-text-secondary); }
    .big { margin: 0.2rem 0; font-size: 1.2rem; font-weight: 700; }
    .changes { max-height: 24rem; overflow: auto; }
    .changes strong { overflow-wrap: anywhere; }
  `]
})
export class CopyComponent implements OnDestroy {
  private readonly cloud = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute).snapshot;
  readonly side = this.route.paramMap.get('id') === 'replaced' ? 'replaced' : 'copy';
  readonly copy = signal<CopyDetails | null>(null);
  readonly job = signal<Job | null>(null);
  readonly list = signal<{ items: CopyChange[]; total: number } | null>(null);
  readonly replacedExists = signal(false);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly deleting = signal(false);
  readonly blocked = computed(() => this.busy() || this.job() !== null);
  readonly title = computed(() => {
    const from = this.copy()?.backupFrom;
    if (this.side === 'replaced') return from ? `The server until ${formatFull(from)}` : 'The replaced server';
    return from ? `Restored copy of ${formatFull(from)}` : 'Restored copy';
  });
  readonly withdrawn = computed(() => {
    const w = this.copy()?.consequences?.withdrawn;
    if (!w) return '';
    return [
      w.disabled && count(w.disabled, 'disabled account'),
      w.removed && count(w.removed, 'removed account'),
      w.administrators && count(w.administrators, 'former administrator'),
      w.passwords && count(w.passwords, 'changed password'),
      w.memberships && count(w.memberships, 'ended membership')
    ].filter(Boolean).join(', ');
  });
  readonly doing: Record<string, string> = { copy: 'The backup is being restored into a copy', test_copy: 'The restore is being tested', delete_copy: 'Deleting', replace: 'The server is being replaced.' };
  readonly what = WHAT;
  readonly when = formatFull;
  readonly bytes = formatBytes;
  readonly files = (n: number) => count(n, 'file');
  readonly people = (n: number) => count(n, 'person', 'people');
  readonly changesText = (n: number) => count(n, 'file or folder', 'files and folders');
  typed = '';
  acceptMissing = false;
  private left = false;

  constructor() {
    const id = this.route.queryParamMap.get('job');
    void this.run(() => (id ? this.follow(id) : this.load()));
  }

  ngOnDestroy(): void {
    this.left = true;
  }

  duration(seconds: number): string {
    return seconds < 90 ? count(seconds, 'second') : seconds < 5400 ? count(Math.round(seconds / 60), 'minute') : count(Math.round(seconds / 360) / 10, 'hour');
  }

  private async load(): Promise<void> {
    const [copy, overview] = await Promise.all([this.cloud.client.getCopy(this.side), this.cloud.client.getBackups()]);
    this.copy.set(copy);
    this.replacedExists.set(overview.replaced !== null);
    if (copy.running && !this.left) await this.follow(copy.running.id);
  }

  /** When the server is replaced, the sign-in ends on the way. The dialog asks for it, then this goes on. */
  private async follow(id: string): Promise<void> {
    while (!this.left) {
      const now = await patiently(() => this.cloud.client.getJob(id), () => this.left);
      if (now.state === 'queued' || now.state === 'running') {
        this.job.set(now);
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      this.job.set(null);
      if (now.kind === 'replace' && now.state === 'done') {
        await this.cloud.refreshAccount();
        await this.router.navigateByUrl('/admin/backup');
        return;
      }
      if (now.state === 'failed') this.error.set(now.error);
      if (now.kind === 'delete_copy' && now.state === 'done') {
        await this.router.navigateByUrl('/admin/backup');
        return;
      }
      await this.load().catch((err: unknown) => {
        // After a failure there may be no copy any more. The reason is on the page.
        if (!(err instanceof CloudApiError && err.code === 'NOT_FOUND' && now.state === 'failed')) throw err;
        this.copy.set(null);
      });
      return;
    }
  }

  toggleList(): Promise<void> {
    return this.run(async () => this.list.set(this.list() ? null : await this.cloud.client.getCopyChanges(this.side)));
  }

  download(): void {
    // A spreadsheet would run a cell that begins like a formula
    const cell = (text: string) => `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
    const lines = this.list()!.items.map((c) => [c.person ?? '', c.space ?? '', c.path, WHAT[c.what], c.at].map(cell).join(','));
    const url = URL.createObjectURL(new Blob([['Person,Workspace,Path,Change,Time', ...lines].join('\r\n')], { type: 'text/csv' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: 'changes-since-the-backup.csv' });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  replace(): Promise<void> {
    return this.run(async () => this.follow((await this.cloud.client.replaceServer(this.side, { confirm: this.typed, madeAt: this.copy()!.madeAt, acceptMissing: this.acceptMissing ? this.copy()!.missing : 0 })).id));
  }

  remove(): Promise<void> {
    return this.run(async () => {
      const job = await this.cloud.client.deleteCopy(this.side, this.copy()!.madeAt);
      this.deleting.set(false);
      await this.follow(job.id);
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
    } catch (err) {
      this.error.set(this.cloud.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
