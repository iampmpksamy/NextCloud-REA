import { Component, inject, signal } from '@angular/core';
import type { ServerStatus } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes } from '../../core/format';

@Component({
  selector: 'app-server',
  standalone: true,
  template: `
    <div class="page-stack">
      <h1>Server</h1>
      <div class="alert-banner" data-tone="warning">
        <span>This is a test version without backup. Use it for test files only.</span>
      </div>
      @if (status(); as s) {
        <dl class="kv-list surface-card">
          <div class="kv-item"><dt>Version</dt><dd>{{ s.version }}</dd></div>
          <div class="kv-item"><dt>People</dt><dd>{{ s.users }}</dd></div>
          <div class="kv-item"><dt>Stored files</dt><dd>{{ bytes(s.storedBytes) }} of {{ bytes(s.limitBytes) }} in this test version</dd></div>
          <div class="kv-item"><dt>Free on the disk</dt><dd>{{ bytes(s.freeBytes) }}</dd></div>
        </dl>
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
