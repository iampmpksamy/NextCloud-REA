import { Component, type OnDestroy, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { BackupOverview } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { whileRunning } from '../../core/jobs';

@Component({
  selector: 'app-backup-settings',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    <div class="page-stack narrow">
      <a routerLink="/admin/backup">Back to Backup</a>
      <h1>{{ s3() ? 'Storage' : 'Disk' }} and recovery key</h1>
      <div aria-live="polite">
        @if (message(); as m) {
          <div class="alert-banner" [attr.data-tone]="m.tone"><span>{{ m.text }}</span></div>
        }
      </div>
      @if (state(); as b) {
        <section class="surface-card stack">
          <h2>1. Backup {{ s3() ? 'storage' : 'disk' }}</h2>
          @if (s3()) {
            <p>S3 storage: <strong>{{ b.place?.label }}</strong>, as named in the file .env. The server encrypts everything before it sends it there.</p>
            <p>{{ b.disk ? 'A place for backups is chosen. If another one is named in .env, backups stop until you choose it here.' : 'The server writes, reads and deletes a small file there first.' }}</p>
            <p class="page-subtitle">Once a week the newest backup is read again, and once a month it is restored as a test. Some providers charge for reading.</p>
          } @else if (b.disk) {
            <p>A backup disk is chosen. If another one is connected, backups stop until you choose it here.</p>
          } @else {
            <p>Connect another disk to the server and name it in the file .env, as described in docs/INSTALL.md under "Backup". A second folder on the same disk does not help when that disk fails.</p>
          }
          @if (b.previous) {
            <label class="check"><input type="checkbox" name="continue-old" [(ngModel)]="continueOld" /> The old machine is gone for good: go on with its backups {{ s3() ? 'there' : 'on this disk' }}</label>
            <p class="page-subtitle">Leave this empty if you only try out a restore. This server then keeps its own backups, and those of the other one stay untouched.</p>
          }
          <div><button type="button" class="btn" [class.btn-primary]="!b.disk" [class.btn-secondary]="b.disk" [disabled]="busy()" (click)="useDisk()">{{ s3() ? 'Use this storage' : b.disk ? 'Use the connected disk' : 'Use this disk' }}</button></div>
        </section>
        <section class="surface-card stack">
          <h2>2. Recovery key</h2>
          @if (key(); as k) {
            <p>This is key number {{ k.number }}. <strong>It is shown only now.</strong> Backups are encrypted: without this key nobody can read them, and nobody can help you.</p>
            <p class="key mono" id="recovery-key">{{ k.key }}</p>
            <p>Write it down or print it, and keep it away from the server.</p>
            <form class="stack" (ngSubmit)="confirm()">
              <div class="form-field">
                <label for="last-group">Type the last group to show that you saved it</label>
                <input id="last-group" name="last-group" type="text" class="form-input" autocomplete="off" spellcheck="false" [(ngModel)]="lastGroup" required />
              </div>
              <div><button type="submit" class="btn btn-primary" [disabled]="busy()">I have saved it</button></div>
            </form>
          } @else {
            @if (b.key?.confirmed) {
              <p>Backups use key number {{ b.key?.number }}. A new key counts for new backups only. Keep the old key as long as you keep backups made with it.</p>
            } @else {
              <p>It opens your backups on another machine.</p>
            }
            <div><button type="button" class="btn" [class.btn-primary]="!b.key?.confirmed" [class.btn-secondary]="b.key?.confirmed" [disabled]="busy() || !b.disk" (click)="newKey()">{{ b.key?.confirmed ? 'Make a new key' : 'Make the recovery key' }}</button></div>
          }
        </section>
        <form class="surface-card stack" (ngSubmit)="save(true)">
          <h2>3. Every day</h2>
          <div class="form-field">
            <label for="backup-hour">Time</label>
            <select id="backup-hour" name="backup-hour" class="form-input" [(ngModel)]="hour" aria-describedby="backup-hour-hint">
              @for (h of hours; track h) {
                <option [ngValue]="h">{{ h < 10 ? '0' + h : h }}:00</option>
              }
            </select>
            <span class="field-hint" id="backup-hour-hint">Time zone {{ zone }}. If the server is off then, the backup runs when it is on again.</span>
          </div>
          <div class="buttons">
            <button type="submit" class="btn btn-primary" [disabled]="busy() || !b.disk || !b.key?.confirmed || key() !== null">{{ b.enabled ? 'Save' : 'Turn the daily backup on' }}</button>
            @if (b.enabled) {
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="save(false)">Turn it off</button>
            }
          </div>
        </form>
      }
    </div>
  `,
  styles: ['.key { font-size: 1.35rem; font-weight: 700; margin: 0; overflow-wrap: anywhere; } .buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }']
})
export class BackupSettingsComponent implements OnDestroy {
  private readonly cloud = inject(CloudStateService);
  readonly state = signal<BackupOverview | null>(null);
  readonly s3 = computed(() => this.state()?.place?.kind === 's3');
  readonly key = signal<{ number: number; key: string } | null>(null);
  readonly busy = signal(false);
  readonly message = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  readonly hours = Array.from({ length: 24 }, (_, h) => h);
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  hour = 2;
  lastGroup = '';
  continueOld = false;
  private left = false;

  constructor() {
    void this.run(async () => {
      this.state.set(await this.cloud.client.getBackups());
      this.hour = this.state()!.hour;
      this.zone = this.state()!.timeZone ?? this.zone;
      return null;
    });
  }

  ngOnDestroy(): void {
    this.left = true;
  }

  useDisk(): Promise<void> {
    return this.run(async () => {
      const job = await this.cloud.client.useBackupDisk(this.continueOld);
      for (;;) {
        await whileRunning(this.cloud.client, (b) => this.state.set(b), () => this.left);
        if (this.left) return null;
        const done = await this.cloud.client.getJob(job.id);
        if (done.state === 'failed') throw new JobError(done.error ?? 'This did not work.');
        if (done.state === 'done') break;
      }
      this.state.set(await this.cloud.client.getBackups());
      return `This ${this.s3() ? 'storage' : 'disk'} is used for backups now.`;
    });
  }

  newKey(): Promise<void> {
    return this.run(async () => {
      this.key.set(await this.cloud.client.newRecoveryKey());
      this.lastGroup = '';
      return null;
    });
  }

  confirm(): Promise<void> {
    return this.run(async () => {
      await this.cloud.client.confirmRecoveryKey(this.lastGroup);
      this.key.set(null);
      this.state.set(await this.cloud.client.getBackups());
      return 'The recovery key is confirmed.';
    });
  }

  save(enabled: boolean): Promise<void> {
    return this.run(async () => {
      this.state.set(await this.cloud.client.saveBackupSettings({ enabled, hour: this.hour, timeZone: this.zone }));
      return enabled ? 'The daily backup is on.' : 'The daily backup is off.';
    });
  }

  private async run(action: () => Promise<string | null>): Promise<void> {
    this.busy.set(true);
    this.message.set(null);
    try {
      const text = await action();
      if (text) this.message.set({ tone: 'success', text });
    } catch (err) {
      this.message.set({ tone: 'error', text: err instanceof JobError ? err.message : this.cloud.errorText(err) });
    } finally {
      this.busy.set(false);
    }
  }
}

class JobError extends Error {}
