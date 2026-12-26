import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { FileItem } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';

@Component({
  selector: 'app-home',
  standalone: true,
  imports: [RouterLink, DainasIconComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <h1>Hello, {{ state.user()?.displayName }}</h1>
        <a routerLink="/files" class="btn btn-primary">Open files</a>
      </div>
      <div class="alert-banner" data-tone="warning">
        <span>This is a test version. Keep a copy of your files somewhere else as well.</span>
      </div>
      @if (noBackup() && !setupOpen()) {
        <div class="alert-banner" data-tone="warning">
          <span>There is no daily backup yet. Until it works, the server stores only a small amount.</span>
          <a routerLink="/admin/backup" class="btn btn-secondary btn-sm">Set up the backup</a>
        </div>
      }
      @if (setupOpen()) {
        <div class="alert-banner" data-tone="warning" role="status">
          <span>Setting up your server is not finished.</span>
          <a routerLink="/admin/setup" class="btn btn-secondary btn-sm">Continue</a>
        </div>
      }
      @if (unknownFiles(); as n) {
        <div class="alert-banner" data-tone="error" role="status">
          <span>{{ n }} files on the disk are not known to the database. Was the server started with an older copy of it? Nothing is deleted until you decide. See docs/INSTALL.md, “Files that the database does not know”.</span>
        </div>
      }
      @if (backupUnknown()) {
        <div class="alert-banner" data-tone="error" role="status">
          <span>The state of the backup could not be loaded.</span>
          <a routerLink="/admin/backup" class="btn btn-secondary btn-sm">Open backup</a>
        </div>
      }
      @if (backupProblem(); as text) {
        <div class="alert-banner" data-tone="error" role="status">
          <span>{{ text }}</span>
          <a routerLink="/admin/backup" class="btn btn-secondary btn-sm">Open backup</a>
        </div>
      }
      @if (nearlyFull()) {
        <div class="alert-banner" data-tone="warning" role="status">
          <span>Your storage is almost full. Emptying the trash frees space.</span>
          <a routerLink="/trash" class="btn btn-secondary btn-sm">Open trash</a>
        </div>
      }
      <div class="card-grid">
        <section class="surface-card">
          <h2>Storage</h2>
          <p class="big">{{ bytes(state.user()?.usedBytes ?? 0) }}</p>
          <p class="page-subtitle">{{ state.user()?.quotaBytes === null ? 'used, no limit set' : 'used of ' + bytes(state.user()?.quotaBytes ?? 0) }}</p>
          @if (oldNumbers()) { <p class="page-subtitle" role="status">These numbers could not be updated just now.</p> }
        </section>
        <section class="surface-card">
          <h2>In your top folder</h2>
          @if (items().length) {
            <ul>
              @for (item of items(); track item.id) {
                <li>
                  <dainas-icon [name]="item.kind === 'folder' ? 'folder' : 'file'" [size]="18" />
                  @if (item.kind === 'folder') {
                    <a [routerLink]="['/files', item.id]">{{ item.name }}</a>
                  } @else {
                    <span>{{ item.name }}</span>
                  }
                  <small>{{ when(item.modifiedAt) }}</small>
                </li>
              }
            </ul>
          } @else if (problem(); as text) {
            <div class="alert-banner" data-tone="error" role="alert">
              <span>Your files could not be loaded. {{ text }}</span>
              <button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button>
            </div>
          } @else {
            <p class="page-subtitle">{{ loaded() ? 'Nothing here yet. Upload your first file.' : 'Loading…' }}</p>
          }
        </section>
      </div>
    </div>
  `,
  styles: [
    `
      h2 {
        margin: 0 0 0.5rem;
        font-size: 1rem;
      }
      .big {
        margin: 0;
        font-size: 1.6rem;
        font-weight: 700;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      li {
        display: flex;
        align-items: center;
        gap: 0.6rem;
        min-height: 36px;
      }
      li a,
      li span {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      small {
        color: var(--dainas-text-muted);
      }
    `
  ]
})
export class HomeComponent {
  readonly state = inject(CloudStateService);
  readonly items = signal<FileItem[]>([]);
  readonly loaded = signal(false);
  readonly problem = signal<string | null>(null);
  readonly oldNumbers = signal(false);
  readonly backupUnknown = signal(false);
  readonly unknownFiles = signal(0);
  readonly setupOpen = signal(false);
  readonly noBackup = signal(false);
  readonly backupProblem = signal<string | null>(null);
  readonly nearlyFull = computed(() => {
    const u = this.state.user();
    return Boolean(u && u.quotaBytes && u.usedBytes > u.quotaBytes * 0.9);
  });
  readonly bytes = formatBytes;
  readonly when = formatWhen;

  constructor() {
    if (this.state.isAdmin()) {
      void this.state.client.getSetupProgress(location.origin).then((p) => this.setupOpen.set(!p.finished), () => undefined);
      void this.state.client.getBackups().then(
        (b) => {
          this.backupProblem.set(b.problem);
          this.noBackup.set(!b.enabled);
          this.unknownFiles.set(b.unknownFiles);
        },
        () => this.backupUnknown.set(true)
      );
    }
    void this.load();
  }

  /** Each part loads and fails on its own. */
  async load(): Promise<void> {
    this.loaded.set(false);
    this.problem.set(null);
    void this.state.refreshAccount().then(() => this.oldNumbers.set(false), () => this.oldNumbers.set(true));
    try {
      const { items } = await this.state.client.listFolder(null);
      this.items.set([...items].sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)).slice(0, 6));
    } catch (err) {
      this.problem.set(this.state.errorText(err));
    } finally {
      this.loaded.set(true);
    }
  }
}
