import { Component, computed, effect, inject, signal } from '@angular/core';
import { DainasIconComponent, type IconName } from '@dainas/ui';
import { ask } from './bridge';
import { AccountsComponent, ActivityComponent, FilesComponent, FoldersComponent, SettingsComponent } from './pages';
import { SetupComponent } from './setup.component';
import { StateService, type Page } from './state.service';
import { host, initials, size, summary } from './words';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [AccountsComponent, ActivityComponent, DainasIconComponent, FilesComponent, FoldersComponent, SettingsComponent, SetupComponent],
  template: `
    @if (state.state()) {
      @if (setup()) {
        <app-setup />
      } @else {
        @let f = state.folder()!;
        <div class="window">
          <aside>
            <div class="who">
              <span class="avatar" aria-hidden="true">{{ initials(f.user) }}</span>
              <span class="words"><strong>{{ f.user }}</strong><small class="muted">{{ host(f.server) }}</small></span>
            </div>
            @if (state.state()!.folders.length > 1) {
              <label class="sr-only" for="which">Folder</label>
              <select id="which" class="form-input" (change)="state.chosen.set($any($event.target).value)">
                @for (x of state.state()!.folders; track x.id) {
                  <option [value]="x.id" [selected]="x.id === f.id">{{ x.called }}</option>
                }
              </select>
            }
            <nav aria-label="Main menu">
              @for (p of PAGES; track p.id) {
                <button type="button" [attr.aria-current]="state.page() === p.id ? 'page' : null" (click)="go(p.id)"><dainas-icon [name]="p.icon" />{{ p.text }}</button>
              }
            </nav>
            <button type="button" class="web" (click)="state.do('open_web', { id: f.id })"><dainas-icon name="link" />Open web app</button>
          </aside>
          <main>
            @if (state.error(); as e) {
              <p class="notice" data-tone="error" role="alert">
                <dainas-icon name="info" /><span class="words">{{ e }}</span>
                <button type="button" class="link" (click)="state.error.set(null)">Close</button>
              </p>
            }
            @if (f.state === 'signedOut' && state.page() !== 'accounts') {
              <p class="notice" data-tone="warning" role="alert">
                <dainas-icon name="key" /><span class="words">{{ f.why }} Your files stay as they are.</span>
                <button type="button" class="link" (click)="again(f.id)">Sign in again</button>
              </p>
            }
            @if (f.state === 'stopped') {
              <p class="notice" data-tone="error" role="alert">
                <dainas-icon name="info" /><span class="words">{{ f.why }}</span>
                <button type="button" class="link" (click)="state.do('try_again', { id: f.id })">Try again</button>
              </p>
            }
            @switch (state.page()) {
              @case ('files') { <app-files /> }
              @case ('activity') { <app-activity /> }
              @case ('folders') { <app-folders /> }
              @case ('accounts') { <app-accounts /> }
              @case ('settings') { <app-settings /> }
            }
          </main>
          <footer>
            <span role="status"><dainas-icon [name]="icon()" [size]="16" />{{ summary(f) }}</span>
            @if (usage(); as u) {
              <span>{{ size(u.used) }}{{ u.limit === null ? ' used' : ' of ' + size(u.limit) }}</span>
            }
          </footer>
        </div>
      }
    } @else if (state.error(); as e) {
      <p class="notice" data-tone="error" role="alert"><span class="words">{{ e }}</span></p>
    }
  `,
  styles: [
    `
      :host { display: block; height: 100vh; }
      .window { display: grid; grid-template: 1fr auto / 220px 1fr; height: 100%; }
      aside { display: flex; flex-direction: column; gap: 0.8rem; padding: 1rem 0.75rem; background: var(--dainas-bg-surface); border-right: 1px solid var(--dainas-border-subtle); overflow-y: auto; }
      .who { display: flex; align-items: center; gap: 0.6rem; }
      .words { display: flex; flex-direction: column; min-width: 0; overflow-wrap: anywhere; }
      .avatar { display: inline-flex; align-items: center; justify-content: center; width: 34px; height: 34px; flex-shrink: 0; border-radius: 50%; background: var(--dainas-accent-tint); color: var(--dainas-accent); font-weight: 700; font-size: 0.8rem; }
      nav { display: flex; flex-direction: column; gap: 0.2rem; flex: 1; }
      nav button, .web { display: flex; align-items: center; gap: 0.7rem; min-height: 40px; padding: 0.4rem 0.7rem; border: 0; border-radius: var(--dainas-radius-sm); background: none; color: var(--dainas-text-secondary); font: inherit; font-size: 0.92rem; text-align: left; cursor: pointer; }
      nav button:hover, .web:hover { background: var(--dainas-bg-hover); }
      nav button[aria-current] { background: var(--dainas-accent-tint); color: var(--dainas-accent); font-weight: 600; }
      main { display: flex; flex-direction: column; gap: 1rem; padding: 1.25rem; overflow-y: auto; }
      footer { grid-column: 1 / -1; display: flex; justify-content: space-between; gap: 1rem; padding: 0.45rem 1rem; border-top: 1px solid var(--dainas-border-subtle); background: var(--dainas-bg-surface); font-size: 0.82rem; color: var(--dainas-text-secondary); }
      footer span { display: inline-flex; align-items: center; gap: 0.45rem; }
      @media (max-width: 760px) { .window { grid-template-columns: 170px 1fr; } }
    `
  ]
})
export class AppComponent {
  protected readonly state = inject(StateService);
  protected readonly PAGES: Array<{ id: Page; text: string; icon: IconName }> = [
    { id: 'files', text: 'Files', icon: 'folder' },
    { id: 'activity', text: 'Sync activity', icon: 'refresh' },
    { id: 'folders', text: 'Synced folders', icon: 'folderopen' },
    { id: 'accounts', text: 'Accounts', icon: 'user' },
    { id: 'settings', text: 'Settings', icon: 'settings' }
  ];
  protected readonly host = host;
  protected readonly initials = initials;
  protected readonly size = size;
  protected readonly summary = summary;
  protected readonly setup = computed(() => {
    const s = this.state.state()!;
    return this.state.adding() || s.signIn !== null || s.folders.every((f) => f.state === 'new');
  });
  protected readonly icon = computed<IconName>(() => {
    const now = this.state.folder()?.state;
    return now === 'inStep' ? 'check' : now === 'paused' ? 'pause' : now === 'working' ? 'refresh' : 'info';
  });
  protected readonly usage = signal<{ used: number; limit: number | null } | null>(null);
  private readonly settled = computed(() => {
    const f = this.state.folder();
    return f?.state === 'inStep' || f?.state === 'attention' ? `${f.id} ${f.lastChange}` : null;
  });

  private readonly shown = computed(() => this.state.folder()?.id);

  constructor() {
    // Not the numbers of another folder
    effect(() => {
      this.shown();
      this.usage.set(null);
    });
    // Asked after each time that everything is through, and not while it cannot be reached
    effect(() => {
      if (!this.settled()) return;
      const id = this.shown()!;
      ask<{ used: number; limit: number | null } | null>('usage', { id }).then((u) => id === this.shown() && this.usage.set(u), () => undefined);
    });
  }

  protected go(page: Page): void {
    this.state.error.set(null);
    this.state.page.set(page);
  }

  protected again(id: string): void {
    void this.state.do('sign_in_again', { id });
  }
}
