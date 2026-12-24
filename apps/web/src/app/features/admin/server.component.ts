import { Component, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ServerStatus } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes } from '../../core/format';

@Component({
  selector: 'app-server',
  standalone: true,
  imports: [RouterLink],
  template: `
    <div class="page-stack">
      <h1>Server</h1>
      <div class="alert-banner" data-tone="warning">
        <span>This is a test version. Keep a copy of your files somewhere else as well.</span>
      </div>
      @if (status(); as s) {
        <dl class="kv-list surface-card">
          <div class="kv-item"><dt>Version</dt><dd>{{ s.version }}</dd></div>
          <div class="kv-item"><dt>People</dt><dd>{{ s.users }}</dd></div>
          <div class="kv-item"><dt>Stored files</dt><dd>{{ bytes(s.storedBytes) }}@if (s.limitBytes !== null) { of at most {{ bytes(s.limitBytes) }} }</dd></div>
          <div class="kv-item"><dt>Free on the disk</dt><dd>{{ bytes(s.freeBytes) }}</dd></div>
        </dl>
        @if (s.limitBytes !== null) {
          <div class="alert-banner" data-tone="warning">
            <span>The limit goes when the daily backup works: a backup in the last three days, and one restore test that passed.</span>
            <a routerLink="/admin/backup" class="btn btn-secondary btn-sm">Open backup</a>
          </div>
        }
      } @else if (error()) {
        <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
      }
    </div>
  `
})
export class ServerComponent {
  readonly status = signal<ServerStatus | null>(null);
  readonly error = signal<string | null>(null);
  readonly bytes = formatBytes;

  constructor() {
    const state = inject(CloudStateService);
    void state.client.getServerStatus().then(
      (s) => this.status.set(s),
      (err: unknown) => this.error.set(state.errorText(err))
    );
  }
}
