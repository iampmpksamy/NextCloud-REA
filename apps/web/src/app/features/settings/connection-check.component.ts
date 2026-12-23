import { Component, computed, inject, signal } from '@angular/core';
import { CloudApiError } from '@dainas/cloud-sdk';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatTime } from '../../core/format';

interface Result {
  check: string;
  result: 'Passed' | 'Failed' | 'Timed out';
  /** A short code of the server, never its message: that could name files or people. */
  code: string;
  ms: number;
  at: string;
}
const TIMEOUT_MS = 10_000;
const UPLOAD_TIMEOUT_MS = 30_000;
const SMALL_BYTES = 500_000;
const UPLOAD_BYTES = 4_000_000;
const KEEP = 20;

@Component({
  selector: 'app-connection-check',
  standalone: true,
  imports: [StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <h1>Connection check</h1>
        <div class="buttons">
          <button type="button" class="btn btn-primary" [disabled]="busy()" (click)="run()">{{ busy() ? 'Checking…' : 'Run checks' }}</button>
          <button type="button" class="btn btn-secondary" [disabled]="!results().length" (click)="export()">Export</button>
        </div>
      </div>
      <div class="card-grid" aria-live="polite">
        <section class="surface-card"><h2>Server</h2><p class="big">{{ server() }}</p><p class="page-subtitle">{{ version() ? 'Version ' + version() : 'Not checked yet' }}</p></section>
        <section class="surface-card"><h2>Upload</h2><p class="big">{{ speed() }}</p><p class="page-subtitle">Measured with up to 4 MB that are thrown away</p></section>
        <section class="surface-card"><h2>Storage</h2><p class="big">{{ storage() }}</p><p class="page-subtitle">The data folder of the server</p></section>
        <section class="surface-card"><h2>Encryption</h2><p class="big">{{ encrypted ? 'On' : 'Off' }}</p><p class="page-subtitle">{{ encrypted ? 'Your browser accepted the certificate' : 'Others in the network could read along' }}</p></section>
      </div>
      <div class="surface-card table">
        <table>
          <thead><tr><th scope="col">Check</th><th scope="col">Result</th><th scope="col">Code</th><th scope="col">Time</th><th scope="col">When</th></tr></thead>
          <tbody>
            @for (r of results(); track $index) {
              <tr>
                <td>{{ r.check }}</td>
                <td><dainas-status-badge [tone]="r.result === 'Passed' ? 'success' : 'danger'">{{ r.result }}</dainas-status-badge></td>
                <td class="mono">{{ r.code }}</td>
                <td>{{ r.ms }} ms</td>
                <td>{{ time(r.at) }}</td>
              </tr>
            } @empty {
              <tr><td colspan="5">Run the checks to see results.</td></tr>
            }
          </tbody>
        </table>
      </div>
      <p class="page-subtitle">Exports leave out passwords, tokens, cookies, names and files.</p>
    </div>
  `,
  styles: [`
    .buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }
    h2 { margin: 0; font-size: 0.85rem; color: var(--dainas-text-secondary); }
    .big { margin: 0.2rem 0; font-size: 1.35rem; font-weight: 700; }
    .table { overflow-x: auto; padding: 0.25rem 1rem; }
    table { width: 100%; border-collapse: collapse; }
    th, td { text-align: left; padding: 0.6rem 0.5rem; }
    tbody tr { border-top: 1px solid var(--dainas-border-subtle); }
  `]
})
export class ConnectionCheckComponent {
  private readonly state = inject(CloudStateService);
  readonly results = signal<Result[]>([]);
  readonly busy = signal(false);
  readonly version = signal('');
  readonly storage = signal('–');
  readonly speed = signal('–');
  readonly server = computed(() => {
    const last = this.results().find((r) => r.check === 'Server status');
    return !last ? '–' : last.result === 'Passed' ? `${last.ms} ms` : last.result;
  });
  readonly encrypted = location.protocol === 'https:';

  async run(): Promise<void> {
    this.busy.set(true);
    this.storage.set('–');
    this.speed.set('–');
    const client = this.state.client;
    await this.check('Server status', async (signal) => {
      const health = await client.checkHealth(signal);
      this.version.set(health.version);
      this.storage.set(health.storage ? 'Ready' : 'Problem');
    });
    await this.check('Sign-in', (signal) => client.checkSession(signal));
    await this.check('List files', (signal) => client.checkFiles(signal));
    await this.check('Upload', async (signal) => {
      // A small piece first, so that slow lines get a result too
      const measure = async (bytes: number) => (bytes * 8) / (await client.checkUpload(bytes, signal)) / 1e6;
      let speed = await measure(SMALL_BYTES);
      if (speed > 8) speed = await measure(UPLOAD_BYTES);
      this.speed.set(`${speed.toFixed(speed < 10 ? 1 : 0)} Mbit/s`);
    }, UPLOAD_TIMEOUT_MS);
    this.busy.set(false);
  }

  private async check(name: string, action: (signal: AbortSignal) => Promise<unknown>, timeout = TIMEOUT_MS): Promise<void> {
    const signal = AbortSignal.timeout(timeout);
    const from = performance.now();
    let result: Result['result'] = 'Passed';
    let code = 'OK';
    try {
      await action(signal);
    } catch (err) {
      result = signal.aborted ? 'Timed out' : 'Failed';
      code = signal.aborted ? 'none' : err instanceof CloudApiError ? err.code : 'NO_CONNECTION';
    }
    const entry: Result = { check: name, result, code, ms: Math.round(performance.now() - from), at: new Date().toISOString() };
    this.results.update((all) => [entry, ...all].slice(0, KEEP));
  }

  export(): void {
    const report = { app: '6DAiNAS Cloud', version: this.version(), encrypted: this.encrypted, upload: this.speed(), storage: this.storage(), checks: this.results() };
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href: url, download: 'connection-check.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  time(iso: string): string {
    return formatTime(new Date(iso), true);
  }
}
