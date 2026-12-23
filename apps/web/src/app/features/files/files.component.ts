import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { CloudFileItem } from '@dainas/shared-types';
import { EmptyStateComponent, StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-files',
  standalone: true,
  imports: [FormsModule, RouterLink, StatusBadgeComponent, EmptyStateComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Files Explorer</h1>
          <p class="page-subtitle">
            Live WebDAV folder navigation. Upload, rename, delete, and sharing arrive in Milestone 03.
          </p>
        </div>
        <div class="header-badges">
          <dainas-status-badge tone="accent">Read-Only M01</dainas-status-badge>
          @if (state.isAuthenticated()) {
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              [disabled]="loading()"
              (click)="refresh()"
            >
              {{ loading() ? 'Refreshing…' : 'Refresh' }}
            </button>
          }
        </div>
      </div>

      @if (!state.isAuthenticated()) {
        <dainas-empty-state
          title="Authentication required"
          description="Sign in to an approved Nextcloud server to browse real files and folders over WebDAV."
        >
          <a routerLink="/connect" class="btn btn-primary">Connect Server</a>
          <a routerLink="/auth" class="btn btn-secondary">Sign In</a>
        </dainas-empty-state>
      } @else {
        <div class="explorer-toolbar surface-card">
          <nav class="breadcrumbs" aria-label="Folder breadcrumbs">
            @for (crumb of breadcrumbs(); track crumb.path; let last = $last) {
              @if (last) {
                <span class="crumb current" aria-current="page">{{ crumb.name }}</span>
              } @else {
                <button
                  type="button"
                  class="crumb link"
                  (click)="navigateTo(crumb.path)"
                >
                  {{ crumb.name }}
                </button>
                <span class="sep" aria-hidden="true">/</span>
              }
            }
          </nav>

          <div class="toolbar-controls">
            <label for="file-filter" class="sr-only">Filter current folder</label>
            <input
              id="file-filter"
              type="search"
              class="form-input filter-input"
              placeholder="Filter current folder…"
              [(ngModel)]="filterQuery"
            />
          </div>
        </div>

        @if (errorMessage()) {
          <div class="alert-banner" data-tone="error" role="alert">
            <span>{{ errorMessage() }}</span>
            <button type="button" class="btn btn-secondary btn-sm" (click)="refresh()">Retry</button>
          </div>
        }

        <div class="explorer-layout" [class.has-details]="selectedItem() !== null">
          <section class="surface-card files-pane" aria-label="Directory contents">
            @if (loading() && !state.filesListing()) {
              <div class="loading-box" role="status" aria-live="polite">
                Loading directory contents from WebDAV…
              </div>
            } @else if (filteredItems().length === 0) {
              <dainas-empty-state
                title="No matching items"
                description="This folder is empty or no items match your filter."
              />
            } @else {
              <div class="table-scroll">
                <table class="files-table" [class.compact]="state.density() === 'compact'">
                  <thead>
                    <tr>
                      <th scope="col">Name</th>
                      <th scope="col">Type</th>
                      <th scope="col">Size</th>
                      <th scope="col">Modified</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (item of filteredItems(); track item.path) {
                      <tr
                        [class.selected]="selectedItem()?.path === item.path"
                        tabindex="0"
                        (keydown.enter)="onRowPrimaryAction(item)"
                        (keydown.space)="$event.preventDefault(); onRowPrimaryAction(item)"
                      >
                        <td class="name-cell">
                          <span class="item-badge" [attr.data-dir]="item.isDirectory" aria-hidden="true">
                            {{ item.isDirectory ? 'DIR' : 'FILE' }}
                          </span>
                          @if (item.isDirectory) {
                            <button
                              type="button"
                              class="item-link"
                              (click)="navigateTo(item.path)"
                            >
                              {{ item.name }}
                            </button>
                          } @else {
                            <button
                              type="button"
                              class="item-link"
                              (click)="inspectItem(item)"
                            >
                              {{ item.name }}
                            </button>
                          }
                        </td>
                        <td class="muted-cell">{{ item.isDirectory ? 'Folder' : item.mimeType }}</td>
                        <td class="mono muted-cell">{{ item.isDirectory ? '—' : formatBytes(item.sizeBytes) }}</td>
                        <td class="muted-cell">{{ formatDate(item.lastModified) }}</td>
                        <td>
                          <button
                            type="button"
                            class="btn btn-secondary btn-sm"
                            (click)="inspectItem(item)"
                          >
                            Details
                          </button>
                        </td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
          </section>

          @if (selectedItem(); as details) {
            <aside class="surface-card details-pane" aria-label="File details panel">
              <div class="details-head">
                <div>
                  <dainas-status-badge tone="accent">
                    {{ details.isDirectory ? 'Folder' : 'File' }}
                  </dainas-status-badge>
                  <h2>{{ details.name }}</h2>
                </div>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  aria-label="Close file details"
                  (click)="closeDetails()"
                >
                  Close
                </button>
              </div>

              @if (detailsLoading()) {
                <p class="field-hint">Refreshing metadata via WebDAV…</p>
              }

              <dl class="details-dl">
                <div>
                  <dt>Path</dt>
                  <dd class="mono">{{ details.path }}</dd>
                </div>
                <div>
                  <dt>Size</dt>
                  <dd>{{ formatBytes(details.sizeBytes) }}</dd>
                </div>
                <div>
                  <dt>MIME Type</dt>
                  <dd class="mono">{{ details.mimeType }}</dd>
                </div>
                <div>
                  <dt>ETag</dt>
                  <dd class="mono">{{ details.etag || '—' }}</dd>
                </div>
                <div>
                  <dt>WebDAV ID</dt>
                  <dd class="mono">{{ details.id }}</dd>
                </div>
                <div>
                  <dt>Permissions</dt>
                  <dd class="mono">{{ details.permissions }}</dd>
                </div>
                <div>
                  <dt>Owner</dt>
                  <dd>{{ details.ownerDisplayName || details.ownerId || '—' }}</dd>
                </div>
                <div>
                  <dt>Modified</dt>
                  <dd>{{ formatDate(details.lastModified) }}</dd>
                </div>
              </dl>

              <p class="field-hint">
                Write actions (download, rename, move, delete, share) are scheduled for Milestone 03.
              </p>
            </aside>
          }
        </div>
      }
    </div>
  `,
  styles: [
    `
      .header-badges {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }
      .explorer-toolbar {
        padding: 0.75rem 1rem;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
      }
      .breadcrumbs {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.3rem;
        font-size: 0.875rem;
      }
      .crumb.link {
        border: none;
        background: transparent;
        color: var(--dainas-accent);
        cursor: pointer;
        padding: 0.2rem 0.35rem;
        border-radius: 4px;
        font-weight: 600;
      }
      .crumb.link:hover {
        background: var(--dainas-accent-tint);
      }
      .crumb.current {
        font-weight: 700;
        color: var(--dainas-text-primary);
        padding: 0.2rem 0.35rem;
      }
      .sep {
        color: var(--dainas-text-muted);
      }
      .filter-input {
        min-width: 200px;
        padding: 0.42rem 0.65rem;
      }
      .explorer-layout {
        display: grid;
        grid-template-columns: 1fr;
        gap: 1rem;
        align-items: start;
      }
      @media (min-width: 960px) {
        .explorer-layout.has-details {
          grid-template-columns: minmax(0, 1fr) 320px;
        }
      }
      .files-pane {
        padding: 0;
        overflow: hidden;
      }
      .table-scroll {
        overflow-x: auto;
      }
      .files-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.875rem;
      }
      .files-table th,
      .files-table td {
        padding: 0.7rem 0.9rem;
        text-align: left;
        border-bottom: 1px solid var(--dainas-border-subtle);
      }
      .files-table.compact th,
      .files-table.compact td {
        padding: 0.42rem 0.75rem;
      }
      .files-table th {
        font-size: 0.75rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        color: var(--dainas-text-muted);
        background: var(--dainas-bg-subtle);
      }
      .files-table tbody tr:hover,
      .files-table tbody tr.selected {
        background: var(--dainas-bg-hover);
      }
      .name-cell {
        display: flex;
        align-items: center;
        gap: 0.55rem;
      }
      .item-badge {
        font-size: 0.68rem;
        font-weight: 700;
        padding: 0.12rem 0.38rem;
        border-radius: 4px;
        background: var(--dainas-bg-subtle);
        color: var(--dainas-text-secondary);
      }
      .item-badge[data-dir='true'] {
        background: var(--dainas-accent-tint);
        color: var(--dainas-accent);
      }
      .item-link {
        border: none;
        background: transparent;
        color: var(--dainas-text-primary);
        font-weight: 600;
        cursor: pointer;
        padding: 0;
        text-align: left;
        font-family: inherit;
        font-size: inherit;
      }
      .item-link:hover {
        color: var(--dainas-accent);
        text-decoration: underline;
      }
      .muted-cell {
        color: var(--dainas-text-secondary);
        white-space: nowrap;
      }
      .loading-box {
        padding: 2rem;
        text-align: center;
        color: var(--dainas-text-secondary);
      }
      .details-pane {
        display: flex;
        flex-direction: column;
        gap: 0.85rem;
      }
      .details-head {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 0.5rem;
      }
      .details-head h2 {
        margin: 0.35rem 0 0;
        font-size: 1.05rem;
        word-break: break-word;
      }
      .details-dl {
        margin: 0;
        display: flex;
        flex-direction: column;
        gap: 0.65rem;
      }
      .details-dl dt {
        font-size: 0.72rem;
        text-transform: uppercase;
        color: var(--dainas-text-muted);
      }
      .details-dl dd {
        margin: 0.1rem 0 0;
        font-size: 0.84rem;
        word-break: break-all;
      }
      @media (max-width: 639px) {
        .files-table th:nth-child(2),
        .files-table td:nth-child(2),
        .files-table th:nth-child(4),
        .files-table td:nth-child(4) {
          display: none;
        }
        .filter-input {
          width: 100%;
          min-width: 0;
        }
        .toolbar-controls {
          width: 100%;
        }
      }
    `
  ]
})
export class FilesComponent {
  readonly state = inject(CloudStateService);

  readonly loading = signal(false);
  readonly detailsLoading = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly currentPath = signal('/');
  readonly selectedItem = signal<CloudFileItem | null>(null);
  filterQuery = '';

  readonly breadcrumbs = computed(() => {
    return this.state.filesListing()?.breadcrumbs ?? [{ name: 'All Files', path: '/' }];
  });

  readonly filteredItems = computed(() => {
    const items = this.state.filesListing()?.items ?? [];
    const q = this.filterQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter((item) => item.name.toLowerCase().includes(q));
  });

  constructor() {
    // After a reload the session arrives a moment later than the page.
    effect(() => {
      if (!this.state.isAuthenticated()) return;
      untracked(() => void this.navigateTo(this.state.filesListing()?.path ?? '/'));
    });
  }

  async navigateTo(folderPath: string): Promise<void> {
    this.currentPath.set(folderPath);
    this.selectedItem.set(null);
    await this.loadPath(folderPath);
  }

  async refresh(): Promise<void> {
    await this.loadPath(this.currentPath());
  }

  async inspectItem(item: CloudFileItem): Promise<void> {
    this.selectedItem.set(item);
    this.detailsLoading.set(true);
    try {
      const fresh = await this.state.loadFileDetails(item.path);
      this.selectedItem.set(fresh);
    } catch {
      // Keep the already loaded row item visible if depth-0 refresh transiently fails
    } finally {
      this.detailsLoading.set(false);
    }
  }

  closeDetails(): void {
    this.selectedItem.set(null);
  }

  onRowPrimaryAction(item: CloudFileItem): void {
    if (item.isDirectory) {
      void this.navigateTo(item.path);
    } else {
      void this.inspectItem(item);
    }
  }

  formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return `${kb.toFixed(1)} KB`;
    const mb = kb / 1024;
    if (mb < 1024) return `${mb.toFixed(1)} MB`;
    return `${(mb / 1024).toFixed(2)} GB`;
  }

  formatDate(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime()) || d.getTime() === 0) return '—';
    return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  private async loadPath(folderPath: string): Promise<void> {
    this.errorMessage.set(null);
    this.loading.set(true);
    try {
      await this.state.loadFiles(folderPath);
    } catch (err) {
      this.errorMessage.set(this.state.formatErrorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }
}
