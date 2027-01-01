import { Component, type OnDestroy, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { BackupOverview, BackupSummary } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatFull } from '../../core/format';
import { whileRunning } from '../../core/jobs';

@Component({
  selector: 'app-backup',
  standalone: true,
  imports: [RouterLink, StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <h1>Backup and restore</h1>
        <div class="buttons">
          <a routerLink="/admin/backup/settings" class="btn btn-secondary">{{ state()?.place?.kind === 's3' ? 'Storage' : 'Disk' }} and recovery key</a>
          <button type="button" class="btn btn-primary" [disabled]="!ready() || running() || busy()" (click)="backUp()">Back up now</button>
        </div>
      </div>
      <div aria-live="polite">
        @if (error()) {
          <div class="alert-banner" data-tone="error"><span>{{ error() }}</span></div>
        }
        @if (state(); as b) {
          @if (b.running; as job) {
            <div class="alert-banner" data-tone="warning"><span>{{ what[job.kind] }}{{ job.progress ? ': ' + job.progress : '…' }}</span></div>
          }
          @if (b.problem) {
            <div class="alert-banner" data-tone="error"><span>{{ b.problem }}</span></div>
          } @else if (b.lastError && !b.running) {
            <div class="alert-banner" data-tone="error"><span>The last backup did not work. {{ b.lastError }}</span></div>
          }
        }
      </div>
      @if (state(); as b) {
        @if (!ready()) {
          <section class="surface-card stack narrow">
            <h2>There is no backup yet</h2>
            <p>You need another disk and a recovery key. Until then, a broken disk or a mistake can cost all files.</p>
            <div><a routerLink="/admin/backup/settings" class="btn btn-primary">Set up the backup</a></div>
          </section>
        } @else {
          <div class="card-grid">
            <section class="surface-card"><h2>Last good backup</h2><p class="big">{{ b.lastGood ? when(b.lastGood) : 'None yet' }}</p><p class="page-subtitle">Nothing unreadable, nothing damaged</p></section>
            <section class="surface-card"><h2>Next</h2><p class="big">{{ b.next ? when(b.next) : 'Only by hand' }}</p><p class="page-subtitle">{{ b.next ? 'Every day, encrypted with key ' + b.key?.number : 'The daily backup is off' }}</p></section>
            <section class="surface-card"><h2>Last restore test</h2><p class="big">{{ b.restoreTest ? when(b.restoreTest.at) : 'None yet' }}</p><p class="page-subtitle">{{ b.restoreTest ? (b.restoreTest.ok ? 'Passed. Repeated every month' : 'Did not work') : 'Runs by itself after a backup' }}</p></section>
          </div>
          @if (b.copy; as copy) {
            <div class="alert-banner beside" data-tone="warning"><span>{{ copy.state === 'ready' ? 'A backup was restored beside this server: ' + when(copy.backupFrom) + '.' : b.running ? 'A backup is being restored beside this server.' : 'A restored copy is not finished.' }}</span><a routerLink="/admin/backup/restores/copy">Look at the copy</a></div>
          }
          @if (b.replaced; as old) {
            <div class="alert-banner beside" data-tone="warning"><span>The server as it was until {{ when(old.at) }} is still kept, and needs space.</span><a routerLink="/admin/backup/restores/replaced">Look at it</a></div>
          }
          <ul class="surface-card rows" aria-label="Backups">
            @for (one of b.backups; track one.name) {
              <li>
                <div class="text">
                  <strong>{{ when(one.createdAt) }}</strong>
                  <small>{{ one.files === null ? 'Made with another key' : one.files + (one.files === 1 ? ' file, ' : ' files, ') + bytes(one.bytes ?? 0) }} · key {{ one.keyNumber }}{{ one.checkedAt ? ' · checked ' + when(one.checkedAt) : '' }}</small>
                </div>
                <dainas-status-badge [tone]="result(one).tone">{{ result(one).text }}</dainas-status-badge>
                @if (one.files !== null) {
                  <button type="button" class="btn btn-secondary btn-sm" [disabled]="running() || busy()" [attr.aria-label]="'Check the backup of ' + when(one.createdAt)" (click)="check(one)">Check</button>
                  <button type="button" class="btn btn-secondary btn-sm" [disabled]="running() || busy() || b.copy?.state === 'ready'" [attr.aria-label]="'Restore the backup of ' + when(one.createdAt)" (click)="restore(one)">Restore</button>
                }
              </li>
            } @empty {
              <li class="none">No backups here yet.</li>
            }
          </ul>
          <p class="page-subtitle">The newest of the last 7 days, 4 weeks and 12 months stay. Older ones are removed.</p>
        }
        @if (ready()) {
          <section class="surface-card stack">
            <h2>How a restore runs</h2>
            <p>1. The backup is restored into a separate copy and checked. The server keeps running.</p>
            <p>2. You see what would change. Only then can the copy replace the server, after you typed its name.</p>
            <p class="page-subtitle">People, passwords and rights stay as they are now. Only files go back.</p>
          </section>
        }
        <section class="surface-card stack">
          <h2>If this machine is lost</h2>
          <p>Install 6DAiNAS Cloud on another one, connect the backup disk or name the S3 storage there, and choose "Restore from a backup" on its first page. You need the recovery key.</p>
        </section>
      }
    </div>
  `,
  styles: [`
    .buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }
    .stack p { margin: 0; }
    .card-grid h2 { margin: 0; font-size: 0.85rem; color: var(--dainas-text-secondary); }
    .big { margin: 0.2rem 0; font-size: 1.2rem; font-weight: 700; }
    .beside { display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; justify-content: space-between; }
  `]
})
export class BackupComponent implements OnDestroy {
  private readonly cloud = inject(CloudStateService);
  private readonly router = inject(Router);
  readonly state = signal<BackupOverview | null>(null);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly ready = computed(() => Boolean(this.state()?.disk && this.state()?.key?.confirmed));
  readonly running = computed(() => Boolean(this.state()?.running));
  readonly what: Record<string, string> = { create: 'Backing up', check: 'Reading a backup again', use_disk: 'Looking at the place for backups', copy: 'Restoring into a copy', test_copy: 'Testing the restore', delete_copy: 'Deleting a copy', replace: 'Replacing the server' };
  readonly when = formatFull;
  readonly bytes = formatBytes;
  private left = false;

  constructor() {
    void this.follow();
  }

  ngOnDestroy(): void {
    this.left = true;
  }

  private async follow(): Promise<void> {
    try {
      await whileRunning(this.cloud.client, (b) => this.state.set(b), () => this.left);
    } catch (err) {
      this.error.set(this.cloud.errorText(err));
    }
  }

  backUp(): Promise<void> {
    return this.ask(() => this.cloud.client.startBackup());
  }

  check(b: BackupSummary): Promise<void> {
    return this.ask(() => this.cloud.client.checkBackup(b.name));
  }

  /** The page of the copy shows how far it is. */
  restore(b: BackupSummary): Promise<void> {
    return this.ask(async () => {
      const job = await this.cloud.client.startCopy(b.name);
      await this.router.navigate(['/admin/backup/restores/copy'], { queryParams: { job: job.id } });
    });
  }

  private async ask(action: () => Promise<unknown>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
      this.busy.set(false);
      await this.follow();
    } catch (err) {
      const text = this.cloud.errorText(err);
      this.error.set(text);
      // The worker has begun the same by itself: show how it goes on
      if (err instanceof CloudApiError && err.code === 'ALREADY_RUNNING') {
        await this.follow();
        if (this.error() === text) this.error.set(null);
      }
    } finally {
      this.busy.set(false);
    }
  }

  result(b: BackupSummary): { tone: 'success' | 'warning' | 'danger' | 'neutral'; text: string } {
    if (b.files === null) return { tone: 'neutral', text: 'Not known' };
    if (b.damaged) return { tone: 'danger', text: `${b.damaged} damaged` };
    if (b.unreadable) return { tone: 'danger', text: `${b.unreadable} unreadable` };
    return { tone: 'success', text: 'Complete' };
  }
}
