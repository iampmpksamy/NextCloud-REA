import { Component, type ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormsModule, type NgForm } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import type { Mailbox, MailboxInput, MailServerAddress } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { AskComponent } from '../files/ask.component';

const PORTS = { imap: { tls: 993, starttls: 143 }, smtp: { tls: 465, starttls: 587 } } as const;
/** Where the names of the servers cannot be guessed from the address */
const KNOWN: Array<{ domains: string[]; imap: string; smtp: string; startTls?: boolean }> = [
  { domains: ['gmail.com', 'googlemail.com'], imap: 'imap.gmail.com', smtp: 'smtp.gmail.com' },
  { domains: ['icloud.com', 'me.com', 'mac.com'], imap: 'imap.mail.me.com', smtp: 'smtp.mail.me.com', startTls: true },
  { domains: ['yahoo.com', 'yahoo.co.in', 'yahoo.co.uk', 'yahoo.de'], imap: 'imap.mail.yahoo.com', smtp: 'smtp.mail.yahoo.com' }
];
const MICROSOFT = ['outlook.com', 'hotmail.com', 'live.com', 'msn.com'];
const MOST = 5;

/** Connects the mail address that somebody has already. */
@Component({
  selector: 'app-mailboxes',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, AskComponent],
  template: `
    <div class="page-stack narrow">
      <div>
        <h1>{{ boxes()?.length ? 'Mailboxes' : 'Connect a mailbox' }}</h1>
        <p class="page-subtitle">Use the mail address you already have. 6DAiNAS Cloud is not a mail server.</p>
      </div>
      @if (note()) { <div class="alert-banner" data-tone="success" role="status"><span>{{ note() }}</span></div> }
      @if (loadError()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ loadError() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button></div> }
      @if (boxes()?.length) {
        <ul class="surface-card rows" aria-label="Mailboxes">
          @for (b of boxes(); track b.id) {
            <li>
              <dainas-icon name="mail" />
              <div class="text"><strong>{{ b.address }}</strong><small>{{ b.needsPassword ? 'The password is missing. Enter it again.' : b.imap.host }}</small></div>
              <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Change ' + b.address" (click)="edit(b)">Change</button>
              <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Disconnect ' + b.address" (click)="removing.set(b)">Disconnect</button>
            </li>
          }
        </ul>
        @if (!form()) {
          <div class="buttons">
            <a class="btn btn-primary" routerLink="/mail">Open mail</a>
            @if (boxes()!.length < most) { <button type="button" class="btn btn-secondary" (click)="edit(null)">Connect another</button> }
          </div>
        }
      }
      @if (form()) {
        <form #f="ngForm" class="surface-card stack" (ngSubmit)="save()" autocomplete="off">
          @if (boxes()?.length) { <h2 #heading tabindex="-1">{{ editing() ? 'Change ' + editing()!.address : 'Connect another mailbox' }}</h2> }
          <div class="form-field">
            <label for="box-address">Mail address</label>
            <input id="box-address" name="address" type="email" class="form-input" autocomplete="email" maxlength="254" required [(ngModel)]="data.address" (change)="guess()" />
          </div>
          @if (microsoft()) { <div class="alert-banner" data-tone="warning"><span>Microsoft lets programs in only through its own sign-in page. This server cannot do that yet, so this address will probably not work.</span></div> }
          <div class="form-field">
            <label for="box-name">Your name</label>
            <input id="box-name" name="name" type="text" class="form-input" autocomplete="name" maxlength="100" [(ngModel)]="data.name" aria-describedby="box-name-hint" />
            <span class="field-hint" id="box-name-hint">Recipients see it beside your address.</span>
          </div>
          <div class="field-pair">
            <div class="form-field"><label for="box-imap">Incoming server (IMAP)</label><input id="box-imap" name="imap" type="text" class="form-input" autocapitalize="off" spellcheck="false" required [(ngModel)]="data.imap.host" (ngModelChange)="changed()" /></div>
            <div class="form-field"><label for="box-smtp">Outgoing server (SMTP)</label><input id="box-smtp" name="smtp" type="text" class="form-input" autocapitalize="off" spellcheck="false" required [(ngModel)]="data.smtp.host" (ngModelChange)="changed()" /></div>
          </div>
          <details [open]="unusual()">
            <summary>Ports and encryption</summary>
            <div class="field-pair">
              @for (s of sides; track s.key) {
                <div class="form-field">
                  <label [for]="'box-' + s.key + '-security'">{{ s.label }}, encryption</label>
                  <select [id]="'box-' + s.key + '-security'" [name]="s.key + 'Security'" class="form-input" [ngModel]="data[s.key].security" (ngModelChange)="secure(s.key, $event)">
                    <option value="tls">From the start (TLS)</option>
                    <option value="starttls">After the greeting (STARTTLS)</option>
                  </select>
                  <label [for]="'box-' + s.key + '-port'">{{ s.label }}, port</label>
                  <input [id]="'box-' + s.key + '-port'" [name]="s.key + 'Port'" type="number" min="1" max="65535" class="form-input" required [(ngModel)]="data[s.key].port" (ngModelChange)="changed()" />
                </div>
              }
            </div>
          </details>
          <div class="field-pair">
            <div class="form-field"><label for="box-user">Username</label><input id="box-user" name="username" type="text" class="form-input" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="320" required [(ngModel)]="data.username" (ngModelChange)="changed()" /></div>
            <div class="form-field">
              <label for="box-password">Password</label>
              <input id="box-password" name="password" type="password" class="form-input" autocomplete="new-password" maxlength="500" [required]="!editing() || editing()!.needsPassword" [(ngModel)]="data.password" (ngModelChange)="changed()" aria-describedby="box-password-hint" />
              <span class="field-hint" id="box-password-hint">{{ editing() && !editing()!.needsPassword ? 'Leave it empty to keep the one that is stored.' : 'Many providers want an app password here.' }}</span>
            </div>
          </div>
          @if (answer(); as a) { <div class="alert-banner" [attr.data-tone]="a.tone" [attr.role]="a.tone === 'error' ? 'alert' : 'status'"><span>{{ a.text }}</span></div> }
          <div class="buttons">
            <button type="submit" class="btn btn-primary" [disabled]="busy()">{{ busy() === 'save' ? 'Connecting…' : editing() ? 'Save' : 'Connect' }}</button>
            <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="test()">{{ busy() === 'test' ? 'Testing…' : answer() ? 'Test again' : 'Test' }}</button>
            @if (boxes()?.length) { <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="form.set(false)">Cancel</button> }
          </div>
          <p class="field-hint">The password is stored encrypted on this server. Messages stay with your provider.</p>
        </form>
      } @else if (!boxes() && !loadError()) { <p>Loading…</p> }
    </div>
    @if (removing(); as b) { <app-ask [heading]="'Disconnect ' + b.address + '?'" text="This server forgets the password. All mails stay with your provider." action="Disconnect" [work]="disconnect" (closed)="removing.set(null)" /> }
  `,
  styles: [`
    .buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }
    h2 { margin: 0; font-size: 1.1rem; }
    h2:focus { outline: none; }
    summary { margin-bottom: 0.6rem; font-size: 0.9rem; font-weight: 600; cursor: pointer; }
    p.field-hint { margin: 0; }
  `]
})
export class MailboxesComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly fields = viewChild<NgForm>('f');
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  readonly most = MOST;
  readonly sides = [{ key: 'imap', label: 'Incoming' }, { key: 'smtp', label: 'Outgoing' }] as const;
  readonly boxes = signal<Mailbox[] | null>(null);
  readonly loadError = signal<string | null>(null);
  readonly note = signal('');
  readonly form = signal(false);
  readonly editing = signal<Mailbox | null>(null);
  readonly removing = signal<Mailbox | null>(null);
  readonly busy = signal<'test' | 'save' | null>(null);
  readonly answer = signal<{ tone: 'success' | 'error'; text: string } | null>(null);
  readonly microsoft = signal(false);
  readonly unusual = signal(false);
  data = this.empty();
  private guessed = { imap: '', smtp: '', username: '' };

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.loadError.set(null);
    try {
      const boxes = await this.state.client.listMailboxes();
      this.boxes.set(boxes);
      const broken = boxes.find((b) => b.needsPassword);
      if (!boxes.length) this.edit(null);
      else if (broken) this.edit(broken);
    } catch (err) {
      this.loadError.set(this.state.errorText(err));
    }
  }

  private empty(): MailboxInput & { password: string } {
    return { address: '', name: this.state.user()?.displayName ?? '', imap: this.server('', 'imap'), smtp: this.server('', 'smtp'), username: '', password: '' };
  }
  private server(host: string, side: 'imap' | 'smtp', security: MailServerAddress['security'] = 'tls'): MailServerAddress {
    return { host, port: PORTS[side][security], security };
  }

  edit(b: Mailbox | null): void {
    this.data = b ? { address: b.address, name: b.name, imap: { ...b.imap }, smtp: { ...b.smtp }, username: b.username, password: '' } : this.empty();
    this.editing.set(b);
    this.unusual.set(!!b && (b.imap.port !== 993 || b.smtp.port !== 465));
    this.answer.set(null);
    this.microsoft.set(false);
    this.note.set('');
    this.form.set(true);
    setTimeout(() => this.heading()?.nativeElement.focus());
  }

  /** Most providers name their servers like this. What was typed by hand stays. */
  guess(): void {
    this.changed();
    const domain = this.data.address.split('@')[1]?.trim().toLowerCase() ?? '';
    this.microsoft.set(MICROSOFT.includes(domain));
    if (!domain.includes('.') || this.editing()) return;
    const known = KNOWN.find((k) => k.domains.includes(domain));
    // Also after a slip in the address was corrected
    const free = (now: string, before: string) => !now || now === before;
    const before = this.guessed;
    if (free(this.data.imap.host, before.imap)) this.data.imap = this.server(known?.imap ?? `imap.${domain}`, 'imap');
    if (free(this.data.smtp.host, before.smtp)) this.data.smtp = this.server(known?.smtp ?? `smtp.${domain}`, 'smtp', known?.startTls ? 'starttls' : 'tls');
    if (free(this.data.username, before.username)) this.data.username = this.data.address.trim();
    this.guessed = { imap: known?.imap ?? `imap.${domain}`, smtp: known?.smtp ?? `smtp.${domain}`, username: this.data.address.trim() };
  }
  secure(side: 'imap' | 'smtp', security: MailServerAddress['security']): void {
    const s = this.data[side];
    // A port that somebody has chosen stays
    const usual = Object.values(PORTS[side]) as number[];
    this.data[side] = { ...s, security, port: usual.includes(s.port) ? PORTS[side][security] : s.port };
    this.changed();
  }
  changed(): void {
    this.answer.set(null);
  }

  private input(): MailboxInput {
    const { password, ...rest } = this.data;
    return { ...rest, ...(password ? { password } : {}) };
  }
  private complete(): boolean {
    const f = this.fields();
    if (!f?.invalid) return true;
    this.answer.set({ tone: 'error', text: 'Fill in all fields first.' });
    return false;
  }
  async test(): Promise<void> {
    if (!this.complete()) return;
    await this.doing('test', async () => {
      await this.state.client.testMailbox(this.input(), this.editing()?.id);
      this.answer.set({ tone: 'success', text: 'Both servers answered. The connection is encrypted.' });
    });
  }
  async save(): Promise<void> {
    if (!this.complete()) return;
    await this.doing('save', async () => {
      const before = this.editing();
      if (before) {
        await this.state.client.changeMailbox(before.id, this.input());
        this.form.set(false);
        await this.load();
        this.note.set('Saved.');
      } else {
        const { id } = await this.state.client.connectMailbox(this.input());
        await this.router.navigate(['/mail'], { queryParams: { box: id } });
      }
      this.data.password = '';
    });
  }
  private async doing(what: 'test' | 'save', work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(what);
    this.answer.set(null);
    try {
      await work();
    } catch (err) {
      this.answer.set({ tone: 'error', text: this.state.errorText(err) });
    } finally {
      this.busy.set(null);
    }
  }
  readonly disconnect = async (): Promise<string | null> => {
    const b = this.removing()!;
    try {
      await this.state.client.removeMailbox(b.id);
      this.form.set(false);
      await this.load();
      this.note.set(`${b.address} is no longer connected.`);
      return null;
    } catch (err) {
      return this.state.errorText(err);
    }
  };
}
