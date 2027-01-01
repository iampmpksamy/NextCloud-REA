import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { DainasBrandMarkComponent, DainasIconComponent } from '@dainas/ui';
import { ask, pickFolder, type Place, type Tree } from './bridge';
import { StateService } from './state.service';
import { TreeComponent } from './tree.component';
import { host, message } from './words';

/** From the address of a server to a folder that is kept in step. */
@Component({
  selector: 'app-setup',
  standalone: true,
  imports: [DainasBrandMarkComponent, DainasIconComponent, TreeComponent],
  template: `
    <main>
      <div class="brand"><dainas-brand-mark /><span>6DAiNAS Cloud</span></div>
      @if (error(); as e) {
        <p class="notice" data-tone="error" role="alert"><dainas-icon name="info" /><span class="words">{{ e }}</span></p>
      }
      @switch (step()) {
        @case ('server') {
          <h1>Connect your server</h1>
          <form (submit)="connect($event)">
            <div class="form-field">
              <label for="address">Server address</label>
              <input id="address" class="form-input" [value]="address()" (input)="typed($event)" placeholder="cloud.example.com" autocomplete="off" spellcheck="false" autofocus />
            </div>
            @if (plain()) {
              <p class="notice" data-tone="warning">
                <dainas-icon name="shield" />
                <span class="words">This address has no encryption: everybody on the way could read your files. Use it only inside your own home network.</span>
              </p>
            }
            <p class="muted">You approve this computer in your browser. This app never sees your password.</p>
            <p class="muted">Access is stored in {{ windows() ? 'the Credential Manager of Windows' : 'the keyring of your desktop (GNOME Keyring or KWallet)' }}, never as plain text.</p>
            <div class="actions end">
              @if (state.adding()) {
                <button type="button" class="btn btn-secondary" (click)="leave()">Cancel</button>
              }
              <button class="btn btn-primary" [disabled]="busy() || !address().trim()">{{ busy() ? 'Connecting' : plain() ? 'Continue without encryption' : 'Continue' }}</button>
            </div>
          </form>
        }
        @case ('approve') {
          <h1>Approve this computer</h1>
          <p>Your browser opened {{ host(signIn()!.address) }}. Sign in there and compare this code:</p>
          <p class="code text-to-copy" aria-label="Code">{{ signIn()!.code }}</p>
          <p class="muted" role="status">Waiting. The code works for 10 minutes.</p>
          <p class="muted">Afterwards this computer has its own key. You can take it back at any time in the browser: Settings, Security and devices.</p>
          <div class="actions between">
            <button type="button" class="btn btn-secondary" (click)="run('open_approval')"><dainas-icon name="link" [size]="18" />Open the browser again</button>
            <button type="button" class="btn btn-secondary" (click)="giveUp()">Cancel</button>
          </div>
        }
        @case ('failed') {
          <h1>That did not work</h1>
          <p class="notice" data-tone="error" role="alert"><dainas-icon name="info" /><span class="words">{{ signIn()!.why }}</span></p>
          <div class="actions end"><button type="button" class="btn btn-primary" (click)="giveUp()">Start again</button></div>
        }
        @case ('place') {
          <h1>What do you want on this computer?</h1>
          <form (submit)="join($event)">
            <fieldset>
              <legend>Files</legend>
              @for (p of signIn()!.places; track p.id) {
                <label class="place" [class.off]="p.here">
                  <input type="radio" name="place" [checked]="place()?.id === p.id" [disabled]="p.here" (change)="choosePlace(p)" />
                  <span>
                    <strong>{{ p.own ? 'My files' : p.name }}</strong>
                    <small class="muted">{{ about(p) }}</small>
                  </span>
                </label>
              }
            </fieldset>
            <div class="form-field">
              <label for="folder">Folder on this computer</label>
              <div class="with-button">
                <input id="folder" class="form-input" [value]="folder()" (input)="folder.set($any($event.target).value)" autocomplete="off" spellcheck="false" />
                <button type="button" class="btn btn-secondary" (click)="browse()">Browse</button>
              </div>
              <p class="field-hint">If there are files in it already, they are compared and kept.</p>
            </div>
            <div class="actions end">
              <button type="button" class="btn btn-secondary" (click)="giveUp()">Cancel</button>
              <button class="btn btn-primary" [disabled]="busy() || !place() || !folder().trim()">Continue</button>
            </div>
          </form>
        }
        @case ('folders') {
          <h1>Choose what to keep on this computer</h1>
          <p class="muted">In {{ fresh()!.id }}. Folders without a tick stay on the server only. You can change this later.</p>
          @if (tree(); as t) {
            <app-tree [tree]="t" (changed)="out.set($event)" (demanded)="onDemand.set($event)" />
            <div class="actions end"><button type="button" class="btn btn-primary" [disabled]="busy()" (click)="begin()">Start syncing</button></div>
          } @else if (!error()) {
            <p role="status">Asking the server for your folders</p>
          } @else {
            <div class="actions end"><button type="button" class="btn btn-primary" (click)="loadTree()">Try again</button></div>
          }
        }
      }
    </main>
  `,
  styles: [
    `
      :host { display: block; height: 100%; overflow-y: auto; background: var(--dainas-bg-surface); }
      main { max-width: 640px; min-height: 100%; margin: 0 auto; padding: 2rem 1.5rem; display: flex; flex-direction: column; gap: 1.1rem; }
      form { display: flex; flex-direction: column; gap: 1.1rem; }
      .brand { display: flex; align-items: center; gap: 0.6rem; font-weight: 700; }
      .code { padding: 1.4rem; border-radius: var(--dainas-radius-md); background: var(--dainas-bg-subtle); font-size: 2rem; font-weight: 700; text-align: center; letter-spacing: 0.05em; }
      .between { justify-content: space-between; }
      .with-button { display: flex; gap: 0.6rem; }
      fieldset { margin: 0; padding: 0; border: 0; display: flex; flex-direction: column; gap: 0.5rem; }
      legend { padding: 0 0 0.4rem; font-size: 0.85rem; font-weight: 600; }
      .place { display: flex; gap: 0.75rem; align-items: center; padding: 0.7rem 0.9rem; border: 1px solid var(--dainas-border-control); border-radius: var(--dainas-radius-md); cursor: pointer; }
      .place:has(input:checked) { border-color: var(--dainas-accent); background: var(--dainas-accent-tint); }
      .place.off { cursor: default; }
      .place input { width: 18px; height: 18px; margin: 0; accent-color: var(--dainas-accent); }
      .place span { display: flex; flex-direction: column; }
    `
  ]
})
export class SetupComponent {
  protected readonly state = inject(StateService);
  protected readonly host = host;
  protected readonly address = signal('');
  protected readonly plain = signal(false);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly place = signal<Place | null>(null);
  protected readonly folder = signal('');
  protected readonly tree = signal<Tree | null>(null);
  /** Null: nobody has touched it. */
  protected readonly onDemand = signal<boolean | null>(null);
  protected readonly out = signal<string[] | null>(null);
  protected readonly signIn = computed(() => this.state.state()?.signIn ?? null);
  /** Connected, but nobody has said yet what is wanted. */
  protected readonly fresh = computed(() => this.state.state()?.folders.find((f) => f.state === 'new') ?? null);
  protected readonly step = computed(() => {
    const step = this.signIn()?.step;
    if (step === 'choose') return 'place';
    if (step) return step;
    return this.fresh() ? 'folders' : 'server';
  });
  private readonly freshId = computed(() => this.fresh()?.id);

  constructor() {
    effect(() => {
      if (this.step() === 'place' && !untracked(this.place)) {
        const first = this.signIn()!.places!.find((p) => !p.here);
        if (first) untracked(() => this.choosePlace(first));
      }
    });
    effect(() => {
      if (this.step() === 'folders' && this.freshId()) untracked(() => void this.loadTree());
    });
  }

  protected windows(): boolean {
    return this.state.state()!.system === 'windows';
  }

  protected typed(e: Event): void {
    this.address.set((e.target as HTMLInputElement).value);
    this.plain.set(false);
  }

  protected about(p: Place): string {
    if (p.here) return 'On this computer already';
    if (p.kind === 'share') return `Shared by ${p.by}${p.mayEdit ? '' : ', for viewing only'}`;
    return p.own ? 'Only you can see them' : 'Workspace';
  }

  protected choosePlace(p: Place): void {
    // Only a suggestion that nobody has changed is replaced
    const name = (x: Place) => (this.windows() ? x.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, ' ').replace(/[. ]+$/, '') || 'Shared' : x.name.replace(/[/\0]/g, ' '));
    const suggest = (x: Place) => `${this.state.state()!.home}${this.windows() ? '\\' : '/'}${x.own ? '6DAiNAS' : name(x)}`;
    const before = this.place();
    if (!this.folder() || (before && this.folder() === suggest(before))) this.folder.set(suggest(p));
    this.place.set(p);
  }

  protected async browse(): Promise<void> {
    const picked = await pickFolder();
    if (picked) this.folder.set(picked);
  }

  protected connect(e: Event): Promise<void> {
    e.preventDefault();
    return this.try(async () => {
      const said = await ask<{ plain?: boolean }>('sign_in', { address: this.address(), plain: this.plain() });
      if (said.plain) this.plain.set(true);
    });
  }

  protected join(e: Event): Promise<void> {
    e.preventDefault();
    const place = this.place()!;
    return this.try(async () => {
      const done = await ask<{ id: string; again: boolean; warning: string | null; problem: string | null }>('connect', { folder: this.folder().trim(), kind: place.kind, place: place.id });
      if (done.warning) this.state.error.set(done.warning);
      this.state.chosen.set(done.id);
      this.place.set(null);
      this.folder.set('');
      if (done.again) this.state.adding.set(false);
    });
  }

  protected loadTree(): Promise<void> {
    this.tree.set(null);
    this.out.set(null);
    this.onDemand.set(null);
    return this.try(async () => this.tree.set(await ask<Tree>('folders', { id: this.fresh()!.id })));
  }

  protected begin(): Promise<void> {
    const id = this.fresh()!.id;
    return this.try(async () => {
      const all = this.tree()!.folders;
      const before = all.filter((f) => !f.here && (f.parent === null || all.find((x) => x.id === f.parent)?.here !== false)).map((f) => f.id);
      await ask('choose', { id, out: this.out() ?? before, onDemand: this.onDemand() ?? undefined });
      this.state.chosen.set(id);
      this.state.adding.set(false);
      this.state.page.set('activity');
    });
  }

  protected run(name: string): Promise<void> {
    return this.try(() => ask(name));
  }

  protected giveUp(): Promise<void> {
    this.place.set(null);
    this.folder.set('');
    return this.run('cancel_sign_in');
  }

  protected leave(): void {
    this.state.adding.set(false);
  }

  private async try(what: () => Promise<unknown>): Promise<void> {
    this.error.set(null);
    this.busy.set(true);
    try {
      await what();
      await this.state.load();
    } catch (e) {
      this.error.set(message(e));
    } finally {
      this.busy.set(false);
    }
  }
}
