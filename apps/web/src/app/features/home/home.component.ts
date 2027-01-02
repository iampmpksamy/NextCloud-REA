import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { RecentItem } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatBytes, formatWhen } from '../../core/format';
import { iconOf, viewOf } from '../../core/kinds';
import { OfficeService } from '../../core/office.service';
import { folderLink, hasFolder, placeOf } from '../../core/places';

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
      @if (conflictsUnknown()) {
        <div class="alert-banner" data-tone="error" role="status">
          <span>Whether files have two versions could not be checked.</span>
          <a routerLink="/files/conflicts" class="btn btn-secondary btn-sm">Look again</a>
        </div>
      }
      @if (conflicts(); as n) {
        <div class="alert-banner" data-tone="warning" role="status">
          <span>{{ n === 1 ? '1 file was' : n + ' files were' }} changed in two places at once. Both versions are safe until you choose.</span>
          <a routerLink="/files/conflicts" class="btn btn-secondary btn-sm">Compare</a>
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
          <div class="head"><h2>Continue where you left off</h2><span><a routerLink="/activity">All activity</a> <a routerLink="/files">All files</a></span></div>
          @if (items().length) {
            <ul aria-label="Recent files">
              @for (item of items(); track item.id) {
                <li>
                  <dainas-icon [name]="iconOf(item)" [size]="20" />
                  <div class="text">
                    @if (item.kind === 'folder') {
                      <a [routerLink]="folderLink(item, item.id)">{{ item.name }}</a>
                    } @else if (viewOf(item) && hasFolder(item)) {
                      <a [routerLink]="folderLink(item, item.parentId)" [queryParams]="{ open: item.id }">{{ item.name }}</a>
                    } @else if (office.opens(item.name)) {
                      <a [routerLink]="['/office', item.id]">{{ item.name }}</a>
                    } @else {
                      <a [href]="state.client.downloadUrl(item.id)" [attr.download]="item.name">{{ item.name }}</a>
                    }
                    <small>{{ what(item) }}</small>
                    <small>
                      @if (hasFolder(item)) { <a [routerLink]="folderLink(item, item.parentId)" [attr.aria-label]="'Folder of ' + item.name + ': ' + place(item)">{{ place(item) }}</a> } @else { {{ place(item) }} }
                    </small>
                  </div>
                </li>
              }
            </ul>
          } @else if (problem(); as text) {
            <div class="alert-banner" data-tone="error" role="alert">
              <span>Your files could not be loaded. {{ text }}</span>
              <button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button>
            </div>
          } @else {
            <p class="page-subtitle">{{ !loaded() ? 'Loading…' : state.user()?.usedBytes ? 'Nothing was changed lately.' : 'Nothing here yet. Upload your first file.' }}</p>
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
      .head {
        display: flex;
        justify-content: space-between;
        align-items: baseline;
        gap: 1rem;
      }
      ul {
        list-style: none;
        margin: 0;
        padding: 0;
      }
      li {
        display: flex;
        align-items: flex-start;
        gap: 0.7rem;
        padding: 0.55rem 0;
      }
      li + li {
        border-top: 1px solid var(--dainas-border-subtle);
      }
      li > dainas-icon {
        color: var(--dainas-accent);
        margin-top: 0.1rem;
      }
      .text {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .text > a {
        color: var(--dainas-text-primary);
        font-weight: 500;
      }
      small {
        display: block;
        color: var(--dainas-text-secondary);
      }
      small a {
        color: inherit;
        display: inline-block;
        min-width: 24px;
        line-height: 24px;
      }
    `
  ]
})
export class HomeComponent {
  readonly state = inject(CloudStateService);
  readonly items = signal<RecentItem[]>([]);
  readonly loaded = signal(false);
  readonly problem = signal<string | null>(null);
  readonly oldNumbers = signal(false);
  readonly backupUnknown = signal(false);
  readonly unknownFiles = signal(0);
  readonly conflicts = signal(0);
  readonly conflictsUnknown = signal(false);
  readonly setupOpen = signal(false);
  readonly noBackup = signal(false);
  readonly backupProblem = signal<string | null>(null);
  readonly nearlyFull = computed(() => {
    const u = this.state.user();
    return Boolean(u && u.quotaBytes && u.usedBytes > u.quotaBytes * 0.9);
  });
  readonly bytes = formatBytes;
  readonly iconOf = iconOf;
  readonly viewOf = viewOf;
  readonly office = inject(OfficeService);
  readonly folderLink = folderLink;
  readonly hasFolder = hasFolder;
  readonly place = placeOf;

  what(item: RecentItem): string {
    const { what, at, who } = item.last;
    const name = who?.id === this.state.user()?.id ? 'You' : who?.displayName;
    const verb = what === 'shared' ? 'shared this' : 'changed this';
    return name ? `${name} ${verb}, ${formatWhen(at)}` : `Changed ${formatWhen(at)}`;
  }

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
    void this.state.client.listConflicts().then(({ total }) => this.conflicts.set(total), () => this.conflictsUnknown.set(true));
    void this.load();
  }

  /** Each part loads and fails on its own. */
  async load(): Promise<void> {
    this.loaded.set(false);
    this.problem.set(null);
    void this.state.refreshAccount().then(() => this.oldNumbers.set(false), () => this.oldNumbers.set(true));
    try {
      this.items.set(await this.state.client.listRecent());
    } catch (err) {
      this.problem.set(this.state.errorText(err));
    } finally {
      this.loaded.set(true);
    }
  }
}
