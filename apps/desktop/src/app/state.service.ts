import { computed, Injectable, signal } from '@angular/core';
import { ask, listen, type Folder, type State, type Theme } from './bridge';
import { message } from './words';

export type Page = 'files' | 'activity' | 'folders' | 'accounts' | 'settings';

@Injectable({ providedIn: 'root' })
export class StateService {
  readonly state = signal<State | null>(null);
  readonly page = signal<Page>('files');
  readonly chosen = signal<string | null>(null);
  /** Connecting one more, while others are there already. */
  readonly adding = signal(false);
  readonly error = signal<string | null>(null);
  readonly folder = computed<Folder | null>(() => {
    const all = this.state()?.folders ?? [];
    return all.find((f) => f.id === this.chosen()) ?? all.find((f) => f.state !== 'new') ?? null;
  });
  private asking = false;
  private again = false;

  constructor() {
    const system = matchMedia('(prefers-color-scheme: dark)');
    system.addEventListener('change', () => this.showTheme());
    void listen('changed', () => this.load());
    void listen<Page>('page', (page) => this.page.set(page));
    void this.load();
  }

  /** News can come faster than answers: one question at a time, and one more at the end. */
  async load(): Promise<void> {
    if (this.asking) {
      this.again = true;
      return;
    }
    this.asking = true;
    try {
      do {
        this.again = false;
        this.state.set(await ask<State>('state'));
        this.showTheme();
      } while (this.again);
    } catch (e) {
      this.error.set(message(e));
    } finally {
      this.asking = false;
    }
  }

  /** Says what went wrong at the top of the page. */
  async do<T = void>(name: string, args: object = {}): Promise<T | undefined> {
    this.error.set(null);
    try {
      const done = await ask<T>(name, args);
      void this.load();
      return done;
    } catch (e) {
      this.error.set(message(e));
      return undefined;
    }
  }

  setTheme(theme: Theme): Promise<void> {
    return this.do('set', { theme });
  }

  private showTheme(): void {
    const theme = this.state()?.theme ?? 'system';
    const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset['theme'] = dark ? 'dark' : 'light';
  }
}
