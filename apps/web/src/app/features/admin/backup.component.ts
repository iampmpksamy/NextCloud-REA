import { Component, type OnDestroy, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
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
          <a routerLink="/admin/backup/settings" class="btn btn-secondary">Disk and recovery key</a>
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
          } @else if (b.lastError) {
            <div class="alert-banner" data-tone="error"><span>The last backup did not work. {{ b.lastError }}</span></div>
          }
          @if (b.late) {
            <div class="alert-banner" data-tone="error"><span>There has been no complete backup for more than two days.</span></div>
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
            <section class="surface-card"><h2>Last full check</h2><p class="big">{{ lastCheck() ? when(lastCheck()!) : 'None yet' }}</p><p class="page-subtitle">Once a week every file is read again</p></section>
          </div>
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
                }
              </li>
            } @empty {
              <li class="none">No backups on this disk yet.</li>
            }
          </ul>
          <p class="page-subtitle">The newest of the last 7 days, 4 weeks and 12 months stay. Older ones are removed.</p>
        }
        <section class="surface-card stack">
          <h2>If this machine is lost</h2>
          <p>Install 6DAiNAS Cloud on another one, connect the backup disk, and choose "Restore from a backup" on its first page. You need the recovery key.</p>
          <p class="page-subtitle">Going back to an earlier state on this running server comes later.</p>
        </section>
      }
    </div>
  `,
  styles: [`
    .buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }
    .card-grid h2 { margin: 0; font-size: 0.85rem; color: var(--dainas-text-secondary); }
    .big { margin: 0.2rem 0; font-size: 1.2rem; font-weight: 700; }
  `]
})
export class BackupComponent implements OnDestroy {
  private readonly cloud = inject(CloudStateService);
  readonly state = signal<BackupOverview | null>(null);
  readonly error = signal<string | null>(null);
  readonly busy = signal(false);
  readonly ready = computed(() => Boolean(this.state()?.disk && this.state()?.key?.confirmed));
  readonly running = computed(() => Boolean(this.state()?.running));
  readonly lastCheck = computed(() => this.state()?.backups.map((b) => b.checkedAt).filter((c) => c !== null).sort().at(-1) ?? null);
  readonly what: Record<string, string> = { create: 'Backing up', check: 'Reading a backup again', use_disk: 'Looking at the disk' };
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

  private async ask(action: () => Promise<unknown>): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
      this.busy.set(false);
      await this.follow();
    } catch (err) {
      this.error.set(this.cloud.errorText(err));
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
