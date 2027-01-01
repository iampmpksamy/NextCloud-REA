import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { Share, Sharee, SharePolicy, ShareRights, UpdateShare } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatWhen } from '../../core/format';
import { AskComponent } from './ask.component';
import { DialogComponent } from './dialog.component';

const DAY = 86_400_000;
/** As a date field shows it, in the time of this browser. */
const dayOf = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** To the end of the chosen day. */
const endOf = (day: string) => new Date(`${day}T23:59:59`).toISOString();
/** What happens when this ends. */
export const stopping = (s: Share, name: string) =>
  s.to
    ? `${s.to.name} can no longer open “${name}”. Copies on their devices may remain.`
    : `The public link to “${name}” stops working at once, for everybody who has it. It cannot be brought back.`;

@Component({
  selector: 'app-share-dialog',
  standalone: true,
  imports: [FormsModule, DainasIconComponent, AskComponent, DialogComponent],
  template: `
    <app-dialog [heading]="'Share “' + item().name + '”'" (closed)="closed.emit()">
      <div class="stack">
        <div class="who">
          <div class="form-field">
            <label for="share-name">Name or workspace</label>
            <input id="share-name" name="share-name" class="form-input" autocomplete="off" [ngModel]="words()" (ngModelChange)="find($event)" aria-describedby="share-found" />
          </div>
          <div class="form-field">
            <label for="share-rights">Permission</label>
            <select id="share-rights" name="share-rights" class="form-input" [(ngModel)]="rights">
              <option value="view">Can view</option>
              <option value="edit">Can edit</option>
            </select>
          </div>
        </div>
        <div id="share-found" aria-live="polite">
          @if (found().length) {
            <ul class="found" aria-label="Found">
              @for (f of found(); track f.id) {
                <li><button type="button" [disabled]="busy()" (click)="add(f)"><dainas-icon [name]="f.kind === 'person' ? 'user' : 'users'" [size]="18" /> <span>{{ f.name }}</span> <small>{{ f.detail }}</small></button></li>
              }
            </ul>
          } @else if (searched()) {
            <p class="page-subtitle">Nobody found. You can make a public link instead.</p>
          }
        </div>

        <ul class="rows" aria-label="Shared with">
          @for (s of people(); track s.id) {
            <li>
              <div class="text"><strong>{{ s.to!.name }}</strong><small>{{ s.to!.detail }}{{ s.expiresAt ? ' · until ' + day(s.expiresAt) : '' }}{{ s.through ? ' · through the folder “' + s.through.name + '”' : '' }}</small></div>
              @if (s.through) {
                <span class="page-subtitle">{{ s.rights === 'edit' ? 'Can edit' : 'Can view' }}</span>
              } @else {
                <select class="form-input" [name]="'rights-' + s.id" [attr.aria-label]="'Permission of ' + s.to!.name" [ngModel]="s.rights" [disabled]="busy()" (ngModelChange)="changeRights(s, $event, box)" #box>
                  <option value="view">Can view</option>
                  <option value="edit">Can edit</option>
                </select>
                <button type="button" class="icon-button" [attr.aria-label]="'Stop sharing with ' + s.to!.name" [disabled]="busy()" (click)="asking.set(s)"><dainas-icon name="close" [size]="18" /></button>
              }
            </li>
          } @empty {
            <li class="none">{{ loading() ? 'Loading…' : failed() ? 'This could not be loaded. Close it and try again.' : 'Not shared with anybody yet.' }}</li>
          }
        </ul>

        <section class="link" aria-labelledby="link-title">
          <div class="link-head">
            <dainas-icon name="link" [size]="20" />
            <div><strong id="link-title">Public link</strong><small>{{ link() ? 'Everybody who has it can look and download. Turn off to stop it at once.' : 'For people without an account. They can look and download.' }}</small></div>
            @if (policy()?.links === false) {
              <span class="page-subtitle">Turned off on this server</span>
            } @else {
              <label class="switch"><input type="checkbox" role="switch" name="link-on" aria-labelledby="link-title" [checked]="link() !== null || making()" [disabled]="busy()" (change)="toggleLink($event)" /></label>
            }
          </div>
          @for (s of upperLinks(); track s.id) {
            <p class="page-subtitle">There is also a link to the folder “{{ s.through!.name }}”, which shows this too.</p>
          }
          @if (making() || link()) {
            <form (ngSubmit)="saveLink()" class="stack">
              <div class="who even">
                <div class="form-field">
                  <label for="link-end">Expires</label>
                  <input id="link-end" name="link-end" type="date" class="form-input" [min]="tomorrow" [max]="lastDay()" [required]="policy()?.maxDays !== null" [(ngModel)]="until" aria-describedby="link-end-hint" />
                  <span class="field-hint" id="link-end-hint">{{ policy()?.maxDays ? 'Your server requires a date, at most ' + policy()!.maxDays + ' days from now' : 'Empty: it does not end by itself' }}</span>
                </div>
                <div class="form-field">
                  <label for="link-password">Password</label>
                  <input id="link-password" name="link-password" type="password" class="form-input" autocomplete="new-password" minlength="8" [required]="!!policy()?.passwordRequired && !link()?.hasPassword" [placeholder]="link()?.hasPassword ? 'Set' : ''" [(ngModel)]="password" aria-describedby="link-password-hint" />
                  <span class="field-hint" id="link-password-hint">{{ policy()?.passwordRequired ? 'Required by your server. ' : 'Optional. ' }}At least 8 characters. Send it another way than the link.</span>
                </div>
              </div>
              @if (address()) {
                <div class="form-field">
                  <label for="link-address">Link</label>
                  <input id="link-address" name="link-address" class="form-input mono" readonly [ngModel]="address()" (focus)="mark($event)" aria-describedby="link-address-hint" />
                  <span class="field-hint" id="link-address-hint">Copy it now. The server does not keep it, so it cannot be shown again.</span>
                </div>
              }
              <div class="buttons">
                @if (address()) {
                  <button type="button" class="btn btn-secondary" (click)="copy()"><dainas-icon name="copy" [size]="18" /> {{ copied() ? 'Copied' : 'Copy link' }}</button>
                } @else if (link()) {
                  <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="askRenew()">New link</button>
                }
                @if (link()?.hasPassword && !policy()?.passwordRequired) {
                  <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="change(link()!, { password: null })">Remove password</button>
                }
                <button type="submit" class="btn btn-secondary" [disabled]="busy()">{{ link() ? 'Save changes' : 'Create link' }}</button>
              </div>
            </form>
          }
        </section>
        <div aria-live="polite">
          @if (error()) { <div class="alert-banner" data-tone="error"><span>{{ error() }}</span></div> }
          @else if (notice()) { <div class="alert-banner" data-tone="success"><span>{{ notice() }}</span></div> }
        </div>
        <div class="dialog-actions"><button type="button" class="btn btn-primary" (click)="closed.emit()">Done</button></div>
      </div>
    </app-dialog>
    @if (asking(); as a) {
      @if (a === 'renew') {
        <app-ask heading="Make a new link?" text="The old link stops working at once, for everybody who has it." action="New link" [work]="renew" (closed)="asking.set(null)" />
      } @else {
        <app-ask heading="Stop sharing?" [text]="stopping(a, item().name)" action="Stop sharing" [work]="ending" (closed)="asking.set(null)" />
      }
    }
  `,
  styles: [`
    .stack { display: flex; flex-direction: column; gap: 0.9rem; }
    .who { display: grid; grid-template-columns: minmax(0, 1fr) 9.5rem; gap: 0.75rem; }
    .even { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    @media (max-width: 480px) { .who { grid-template-columns: minmax(0, 1fr); } }
    ul { list-style: none; margin: 0; padding: 0; }
    .found { border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-sm); }
    .found button { display: flex; align-items: center; gap: 0.6rem; width: 100%; min-height: 44px; padding: 0 0.8rem; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .found button:hover { background: var(--dainas-bg-hover); }
    .rows li { display: flex; align-items: center; gap: 0.6rem; padding: 0.4rem 0; }
    .rows .text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .rows select { width: auto; }
    small { display: block; color: var(--dainas-text-secondary); }
    .found small { margin-left: auto; }
    .none { color: var(--dainas-text-muted); }
    .link { border-top: 1px solid var(--dainas-border-subtle); padding-top: 0.9rem; display: flex; flex-direction: column; gap: 0.8rem; }
    .link-head { display: flex; align-items: center; gap: 0.7rem; }
    .link-head > div { flex: 1; }
    .switch input { width: 2.6rem; height: 1.4rem; accent-color: var(--dainas-accent); }
    .buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }
  `]
})
export class ShareDialogComponent {
  private readonly state = inject(CloudStateService);
  readonly item = input.required<{ id: string; name: string }>();
  readonly closed = output<void>();
  readonly changed = output<void>();

  readonly words = signal('');
  rights: ShareRights = 'view';
  readonly found = signal<Sharee[]>([]);
  readonly searched = signal(false);
  readonly shares = signal<Share[]>([]);
  readonly people = computed(() => this.shares().filter((s) => s.kind !== 'link'));
  readonly link = computed(() => this.shares().find((s) => s.kind === 'link' && !s.through) ?? null);
  readonly upperLinks = computed(() => this.shares().filter((s) => s.kind === 'link' && s.through));
  readonly policy = signal<SharePolicy | null>(null);
  readonly making = signal(false);
  until = '';
  password = '';
  readonly address = signal('');
  readonly copied = signal(false);
  readonly loading = signal(true);
  readonly failed = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly notice = signal<string | null>(null);
  readonly tomorrow = dayOf(new Date(Date.now() + DAY));
  readonly lastDay = computed(() => (this.policy()?.maxDays ? dayOf(new Date(Date.now() + this.policy()!.maxDays! * DAY)) : null));
  readonly day = formatWhen;
  /** What has to be confirmed. */
  readonly asking = signal<Share | 'renew' | null>(null);
  readonly stopping = stopping;
  private asked = 0;
  private dated = false;

  constructor() {
    effect(() => {
      this.item();
      this.dated = false;
      untracked(() => void this.load());
    });
  }

  private async load(): Promise<void> {
    try {
      const [shares, policy] = await Promise.all([this.state.client.listSharesOf(this.item().id), this.state.client.getSharePolicy()]);
      this.shares.set(shares);
      this.policy.set(policy);
      const own = this.link();
      // Only once: later it would undo what somebody has typed meanwhile
      if (!this.dated) this.until = own ? (own.expiresAt ? dayOf(new Date(own.expiresAt)) : '') : policy.maxDays ? dayOf(new Date(Date.now() + Math.min(30, policy.maxDays) * DAY)) : '';
      this.dated = true;
      this.failed.set(false);
    } catch (err) {
      this.failed.set(true);
      this.error.set(this.state.errorText(err));
    } finally {
      this.loading.set(false);
    }
  }

  async find(words: string): Promise<void> {
    this.words.set(words);
    const request = (this.asked += 1);
    await new Promise((resolve) => setTimeout(resolve, 200)); // Until typing pauses
    if (request !== this.asked) return;
    let found: Sharee[] = [];
    try {
      if (words.trim().length >= 2) found = await this.state.client.findSharees(words);
    } catch (err) {
      if (request !== this.asked) return;
      this.found.set([]);
      this.searched.set(false);
      return this.error.set(this.state.errorText(err));
    }
    if (request !== this.asked) return;
    const there = new Set(this.people().filter((s) => !s.through).map((s) => s.to!.id));
    this.found.set(found.filter((f) => !there.has(f.id)));
    this.searched.set(words.trim().length >= 2);
  }

  /** One thing at a time. The list is read again after each. */
  private async run(work: () => Promise<unknown>, notice: string): Promise<boolean> {
    this.busy.set(true);
    this.error.set(null);
    this.notice.set(null);
    try {
      await work();
      await this.load();
      this.notice.set(notice);
      this.changed.emit();
      return true;
    } catch (err) {
      this.error.set(this.state.errorText(err));
      return false;
    } finally {
      this.busy.set(false);
    }
  }

  async add(to: Sharee): Promise<void> {
    const base = { itemId: this.item().id, rights: this.rights };
    const done = await this.run(
      () => this.state.client.createShare(to.kind === 'person' ? { ...base, kind: 'person', userId: to.id } : { ...base, kind: 'space', spaceId: to.id }),
      `Shared with ${to.name}.`
    );
    if (!done) return;
    this.asked += 1;
    this.words.set('');
    this.found.set([]);
    this.searched.set(false);
  }

  async changeRights(s: Share, rights: ShareRights, box: HTMLSelectElement): Promise<void> {
    if (!(await this.change(s, { rights }))) box.value = s.rights; // It must not show what is not so
  }

  change(s: Share, change: UpdateShare): Promise<boolean> {
    return this.run(() => this.state.client.updateShare(s.id, change), 'Saved.');
  }

  readonly ending = async (): Promise<string | null> => {
    const s = this.asking() as Share;
    if (!(await this.run(() => this.state.client.endShare(s.id), s.to ? `No longer shared with ${s.to.name}.` : 'The link no longer works.'))) return this.error();
    if (s.kind === 'link') {
      this.address.set('');
      this.password = '';
    }
    return null;
  };

  toggleLink(event: Event): void {
    const box = event.target as HTMLInputElement;
    const own = this.link();
    if (box.checked) this.making.set(true);
    else {
      this.making.set(false);
      if (own) this.asking.set(own);
      else this.password = '';
    }
    box.checked = this.link() !== null || this.making(); // It is on until it has ended
  }

  async saveLink(): Promise<void> {
    const own = this.link();
    if (!own) return void (await this.create());
    const expiresAt = this.until ? endOf(this.until) : null;
    await this.run(() => this.state.client.updateShare(own.id, { expiresAt, ...(this.password ? { password: this.password } : {}) }), 'Saved.');
    this.password = '';
  }

  private create(replace = false): Promise<boolean> {
    return this.run(async () => {
      const made = await this.state.client.createShare({
        kind: 'link',
        itemId: this.item().id,
        ...(replace ? { replace } : {}),
        ...(this.until ? { expiresAt: endOf(this.until) } : {}),
        ...(this.password ? { password: this.password } : {})
      });
      this.address.set(`${location.origin}/s/${made.token}`);
      this.copied.set(false);
      this.making.set(false);
      this.password = '';
    }, replace ? 'The new link is ready. The old one no longer works.' : 'The link is ready.');
  }

  /** The password has to be typed again, because nobody can read it. */
  askRenew(): void {
    if (this.link()!.hasPassword && !this.password) this.error.set('Type a password for the new link first.');
    else this.asking.set('renew');
  }

  /** The old one ends only when the new one is made. */
  readonly renew = async (): Promise<string | null> => ((await this.create(true)) ? null : this.error());

  mark(event: Event): void {
    (event.target as HTMLInputElement).select();
  }

  async copy(): Promise<void> {
    // Without HTTPS browsers offer no clipboard. Then the marked text can be copied by hand.
    const done = await navigator.clipboard?.writeText(this.address()).then(() => true, () => false);
    this.copied.set(Boolean(done));
    if (!done) document.querySelector<HTMLInputElement>('#link-address')?.focus();
  }
}
