import { Component, computed, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import { type Collection, type ContactAddress, type ContactDetails, type ContactEntry, type ContactWay, type CreateContact, WAY_KINDS, type WayKind } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatDate } from '../../core/format';
import { CollectionsDialogComponent } from '../calendar/collections-dialog.component';
import { AskComponent } from '../files/ask.component';

const AT_ONCE = 300;
const KIND_NAMES: Record<WayKind, string> = { home: 'Home', work: 'Work', mobile: 'Mobile', other: 'Other' };
type WayForm = { key: number | null; kind: WayKind; value: string };
type AddressForm = Omit<ContactAddress, 'key' | 'label'> & { key: number | null };
const ADDRESS_PARTS = [['street', 'Street and number'], ['postcode', 'Postcode'], ['city', 'City'], ['region', 'Region'], ['country', 'Country']] as const;

/** The list and the chosen card. Which one is chosen stands in the address. */
@Component({
  selector: 'app-contacts',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, AskComponent, CollectionsDialogComponent],
  template: `
    <div class="two-panes" [class.chosen]="id() || editing()">
      <div class="side">
        <div class="page-header">
          <h1>Contacts</h1>
          <button type="button" class="btn btn-secondary square" aria-label="New contact" [disabled]="!books().length" (click)="add()"><dainas-icon name="plus" [size]="18" /></button>
        </div>
        <input type="search" class="form-input" aria-label="Search contacts" placeholder="Search contacts" autocomplete="off" [ngModel]="words()" (ngModelChange)="words.set($event); most.set(atOnce)" />
        @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button></div> }
        @if (incomplete()) { <div class="alert-banner" data-tone="warning"><span>There are more contacts than can be shown here.</span></div> }
        @if (found().length) {
          <ul class="side-list" aria-label="Contacts">
            @for (c of found().slice(0, most()); track c.id) {
              <li><a routerLink="/contacts" [queryParams]="{ id: c.id }" [attr.aria-current]="c.id === id() ? 'true' : null"><span class="avatar" aria-hidden="true">{{ initials(c.name) }}</span><span class="text"><strong>{{ c.name }}</strong><small>{{ under(c) }}</small></span></a></li>
            }
            @if (found().length > most()) { <li><button type="button" class="btn btn-sm more" (click)="most.set(most() + atOnce)">Show more</button></li> }
          </ul>
        } @else if (!error()) {
          <p class="surface-card" role="status">{{ !contacts() ? 'Loading…' : words() ? 'Nobody fits these words.' : 'No contacts yet. Add one, or connect your phone in Settings, Other apps.' }}</p>
        }
        <div><button type="button" class="btn btn-sm plain" (click)="managing.set(true)">Address books</button></div>
      </div>

      <div class="main">
        @if (id() || editing()) { <div class="back"><button type="button" class="btn btn-secondary btn-sm" (click)="close()"><dainas-icon name="chevl" [size]="18" /> All contacts</button></div> }
        @if (editing()) {
          <form class="surface-card stack" (ngSubmit)="save()" aria-labelledby="edit-title">
            <h2 id="edit-title" tabindex="-1">{{ card() ? 'Edit ' + card()!.name : 'New contact' }}</h2>
            <div class="field-pair">
              <div class="form-field"><label for="given">First name</label><input id="given" name="given" type="text" class="form-input" maxlength="200" autocomplete="off" [(ngModel)]="form.given" /></div>
              <div class="form-field"><label for="family">Last name</label><input id="family" name="family" type="text" class="form-input" maxlength="200" autocomplete="off" [(ngModel)]="form.family" /></div>
              <div class="form-field"><label for="company">Company</label><input id="company" name="company" type="text" class="form-input" maxlength="300" autocomplete="off" [(ngModel)]="form.company" /></div>
              <div class="form-field"><label for="job">Job</label><input id="job" name="job" type="text" class="form-input" maxlength="300" autocomplete="off" [(ngModel)]="form.job" /></div>
            </div>
            @for (w of ways; track w.name) {
              <fieldset>
                <legend>{{ w.label }}</legend>
                @for (x of form[w.name]; track x) {
                  <div class="line">
                    <select class="form-input kind" [attr.aria-label]="w.one + ' ' + ($index + 1) + ', kind'" [name]="w.name + 'kind' + $index" [(ngModel)]="x.kind">@for (k of kinds; track k) { <option [value]="k">{{ kindNames[k] }}</option> }</select>
                    <input class="form-input grow" [type]="w.type" [attr.aria-label]="w.one + ' ' + ($index + 1)" maxlength="300" autocomplete="off" [name]="w.name + $index" [(ngModel)]="x.value" />
                    <button type="button" class="icon-button" [attr.aria-label]="'Remove ' + w.one.toLowerCase() + ' ' + ($index + 1)" (click)="form[w.name].splice($index, 1)"><dainas-icon name="close" [size]="18" /></button>
                  </div>
                }
                <div><button type="button" class="btn btn-sm plain" (click)="form[w.name].push({ key: null, kind: w.first, value: '' })">Add {{ w.one.toLowerCase() }}</button></div>
              </fieldset>
            }
            <fieldset>
              <legend>Addresses</legend>
              @for (a of form.addresses; track a) {
                <div class="address" role="group" [attr.aria-label]="'Address ' + ($index + 1)">
                  <div class="line">
                    <select class="form-input kind" aria-label="Kind" [name]="'addresskind' + $index" [(ngModel)]="a.kind">@for (k of kinds; track k) { <option [value]="k">{{ kindNames[k] }}</option> }</select>
                    <span class="grow"></span>
                    <button type="button" class="icon-button" [attr.aria-label]="'Remove address ' + ($index + 1)" (click)="form.addresses.splice($index, 1)"><dainas-icon name="close" [size]="18" /></button>
                  </div>
                  <div class="field-pair">@for (p of parts; track p[0]) { <input type="text" class="form-input" [attr.aria-label]="p[1]" [placeholder]="p[1]" [attr.maxlength]="p[0] === 'street' ? 300 : p[0] === 'postcode' ? 50 : 100" autocomplete="off" [name]="'address' + p[0] + $index" [(ngModel)]="a[p[0]]" /> }</div>
                </div>
              }
              <div><button type="button" class="btn btn-sm plain" (click)="addAddress()">Add address</button></div>
            </fieldset>
            <div class="field-pair">
              <fieldset>
                <legend>Birthday</legend>
                <div class="line">
                  <input type="number" class="form-input few" min="1" max="31" aria-label="Day" placeholder="Day" name="bday" [(ngModel)]="form.day" />
                  <select class="form-input kind" aria-label="Month" name="bmonth" [(ngModel)]="form.month"><option [ngValue]="null">Month</option>@for (m of months; track $index) { <option [ngValue]="$index + 1">{{ m }}</option> }</select>
                  <input type="number" class="form-input few" min="1900" max="2199" aria-label="Year, if you know it" placeholder="Year" name="byear" [(ngModel)]="form.year" />
                </div>
              </fieldset>
              <div class="form-field"><label for="website">Website</label><input id="website" name="website" type="text" inputmode="url" class="form-input" maxlength="1000" autocomplete="off" [(ngModel)]="form.website" /></div>
              @if (books().length > 1) {
                <div class="form-field"><label for="book">Address book</label><select id="book" name="book" class="form-input" [(ngModel)]="form.bookId">@for (b of books(); track b.id) { <option [value]="b.id">{{ bookName(b) }}</option> }</select></div>
              }
            </div>
            <div class="form-field"><label for="notes">Notes</label><textarea id="notes" name="notes" class="form-input" rows="3" maxlength="20000" [(ngModel)]="form.notes"></textarea></div>
            @if (meanwhile()) {
              <div class="alert-banner" data-tone="warning" role="alert"><span>Somebody changed this contact in the meantime. Nothing of yours is stored yet. The new state takes the place of what you typed.</span><button type="button" class="btn btn-secondary btn-sm" (click)="again()">Show the new state</button><button type="button" class="btn btn-secondary btn-sm" (click)="insist()">Save mine instead</button></div>
            } @else if (wrong()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ wrong() }}</span></div> }
            <div class="dialog-actions">
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="stop()">Cancel</button>
              <button type="submit" class="btn btn-primary" [disabled]="busy()">Save</button>
            </div>
          </form>
        } @else if (card(); as c) {
          <header class="page-header">
            <div class="who">
              @if (c.photo) { <img class="avatar big" [src]="c.photo" alt="" /> } @else { <span class="avatar big" aria-hidden="true">{{ initials(c.name) }}</span> }
              <div><h2 id="contact-name" tabindex="-1">{{ c.name }}</h2><p class="page-subtitle">{{ [c.job, c.company === c.name ? '' : c.company].filter(yes).join(', ') }}</p></div>
            </div>
            <div class="line">
              @if (c.emails[0]; as m) { <a class="btn btn-secondary" [href]="'mailto:' + encode(m.value)"><dainas-icon name="mail" [size]="18" /> Write mail</a> }
              <button type="button" class="btn btn-secondary" (click)="edit()"><dainas-icon name="edit" [size]="18" /> Edit</button>
              <button type="button" class="btn btn-secondary" (click)="asking.set(true)">Delete</button>
            </div>
          </header>
          <section class="surface-card" aria-labelledby="details-title">
            <h3 id="details-title">Details</h3>
            <dl>
              @for (x of c.emails; track x.key) { <div><dt>{{ label(x, 'email') }}</dt><dd><a [href]="'mailto:' + encode(x.value)">{{ x.value }}</a></dd></div> }
              @for (x of c.phones; track x.key) { <div><dt>{{ label(x, 'phone') }}</dt><dd><a [href]="'tel:' + x.value.replace(notDial, '')">{{ x.value }}</a></dd></div> }
              @for (x of c.addresses; track x.key) { <div><dt>{{ label(x, 'address') }}</dt><dd>{{ [x.street, (x.postcode + ' ' + x.city).trim(), x.region, x.country].filter(yes).join(', ') }}</dd></div> }
              @if (c.birthday) { <div><dt>Birthday</dt><dd>{{ birthday(c.birthday) }}</dd></div> }
              @if (c.website) { <div><dt>Website</dt><dd>@if (link(c.website); as l) { <a [href]="l" target="_blank" rel="noopener noreferrer">{{ c.website }}</a> } @else { {{ c.website }} }</dd></div> }
              @if (c.notes) { <div><dt>Notes</dt><dd class="notes">{{ c.notes }}</dd></div> }
              @if (books().length > 1) { <div><dt>Address book</dt><dd>{{ bookOf(c.bookId) }}</dd></div> }
            </dl>
          </section>
        } @else {
          <p class="surface-card nobody" role="status">{{ wrong() ?? (id() ? 'Loading…' : 'Choose somebody from the list.') }}</p>
        }
      </div>
    </div>
    @if (leaving(); as answer) { <app-ask heading="Leave without saving?" text="What you changed in this contact is not saved." action="Leave" [work]="leave" (closed)="answer(false)" /> }
    @if (asking()) { <app-ask [heading]="'Delete ' + card()!.name + '?'" text="This contact will be gone here and in every app that is connected. This cannot be undone." action="Delete" [work]="remove" (closed)="asking.set(false)" /> }
    @if (managing()) { <app-collections-dialog kind="address-books" [all]="books()" (closed)="managing.set(false)" (changed)="load()" /> }
  `,
  styles: [`
    h1, h2 { margin: 0; }
    h2:focus { outline: none; }
    h3 { margin: 0 0 0.75rem; font-size: 1rem; }
    .square { padding: 0.5rem; }
    .plain { background: none; color: var(--dainas-accent); }
    .plain:hover { background: var(--dainas-bg-hover); }
    .more { width: 100%; }
    .side-list li { content-visibility: auto; contain-intrinsic-size: auto 58px; }
    .side-list a { display: flex; align-items: center; gap: 0.75rem; padding: 0.55rem 0.9rem; color: var(--dainas-text-primary); font-size: 0.9rem; text-decoration: none; }
    .side-list a:hover { background: var(--dainas-bg-hover); }
    .side-list a[aria-current] { background: var(--dainas-accent-tint); box-shadow: inset 3px 0 var(--dainas-accent); }
    .text { display: flex; flex-direction: column; min-width: 0; overflow-wrap: anywhere; }
    small { min-height: 1.1em; color: var(--dainas-text-muted); }
    .avatar { display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; width: 34px; height: 34px; border-radius: 999px; background: var(--dainas-accent-tint); color: var(--dainas-accent); font-size: 0.78rem; font-weight: 600; }
    [aria-current] .avatar { background: var(--dainas-bg-surface); }
    .avatar.big { width: 72px; height: 72px; font-size: 1.1rem; object-fit: cover; }
    .main { display: flex; flex-direction: column; gap: 1.25rem; min-width: 0; }
    .who { display: flex; align-items: center; gap: 1rem; min-width: 0; overflow-wrap: anywhere; }
    .who h2 { font-size: 1.6rem; }
    .line { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
    dl { margin: 0; }
    dl div { display: flex; flex-wrap: wrap; gap: 0.1rem 1rem; padding: 0.35rem 0; }
    dt { flex: 0 0 8rem; color: var(--dainas-text-secondary); overflow-wrap: anywhere; }
    dd { flex: 1 1 12rem; margin: 0; min-width: 0; overflow-wrap: anywhere; }
    .notes { white-space: pre-wrap; }
    fieldset { display: flex; flex-direction: column; gap: 0.5rem; margin: 0; padding: 0; border: 0; min-width: 0; }
    legend { padding: 0 0 0.35rem; font-size: 0.85rem; font-weight: 600; }
    .kind { width: auto; }
    .grow { flex: 1 1 10rem; width: auto; min-width: 0; }
    .few { width: 5.5rem; }
    .address { display: flex; flex-direction: column; gap: 0.5rem; padding: 0.75rem; border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-subtle); }
    textarea { resize: vertical; }
    .back { display: none; }
    @media (max-width: 860px) {
      .back { display: block; }
      .nobody { display: none; }
    }
  `]
})
export class ContactsComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  readonly id = input<string>();
  readonly atOnce = AT_ONCE;
  readonly kinds = WAY_KINDS;
  readonly kindNames = KIND_NAMES;
  readonly parts = ADDRESS_PARTS;
  readonly notDial = /[^+\d*#,;]/g;
  readonly yes = Boolean;
  readonly encode = encodeURIComponent;
  readonly ways = [
    { name: 'emails', label: 'Mail addresses', one: 'Mail address', type: 'email', first: 'work' },
    { name: 'phones', label: 'Phone numbers', one: 'Phone number', type: 'tel', first: 'mobile' }
  ] as const;
  readonly months = Array.from({ length: 12 }, (_, m) => formatDate(new Date(2026, m, 1), { month: 'long' }));

  readonly contacts = signal<ContactEntry[] | null>(null);
  readonly books = signal<Collection[]>([]);
  readonly incomplete = signal(false);
  readonly words = signal('');
  readonly most = signal(AT_ONCE);
  readonly card = signal<ContactDetails | null>(null);
  readonly editing = signal(false);
  readonly asking = signal(false);
  readonly managing = signal(false);
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  readonly wrong = signal<string | null>(null);
  readonly meanwhile = signal(false);
  form = this.emptyForm();
  private request = 0;
  private loads = 0;
  /** The form for a new one opens, and is not closed by the change of the address. */
  private adding = false;
  private before = '';
  /** Somebody has to say if what was typed may go. */
  readonly leaving = signal<((yes: boolean) => void) | null>(null);

  readonly found = computed(() => {
    const plain = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const words = plain(this.words()).split(/\s+/).filter(Boolean);
    const all = this.contacts() ?? [];
    if (!words.length) return all;
    return all.filter((c) => {
      const text = plain([c.name, c.company, c.job, ...c.emails, ...c.phones, ...c.phones.map((p) => p.replace(/[^\d+]/g, ''))].join('\n'));
      return words.every((w) => text.includes(w));
    });
  });

  constructor() {
    void this.load();
    const hold = (event: Event) => void (this.unsaved() && event.preventDefault());
    window.addEventListener('beforeunload', hold);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('beforeunload', hold));
    effect(() => {
      const id = this.id();
      untracked(() => {
        if (!id && this.adding) return;
        this.adding = false;
        this.editing.set(false);
        this.wrong.set(null);
        if (this.card()?.id !== id) this.card.set(null);
        if (id) void this.open(id);
      });
    });
  }

  private unsaved(): boolean {
    return this.editing() && this.before !== JSON.stringify(this.form);
  }
  /** Asked by the router too, before another page or contact is shown. */
  async mayLeave(): Promise<boolean> {
    if (!this.unsaved() || !this.state.user()) return true;
    this.leaving()?.(false);
    const yes = await new Promise<boolean>((answer) => this.leaving.set(answer));
    this.leaving.set(null);
    if (yes) this.before = JSON.stringify(this.form);
    return yes;
  }
  readonly leave = (): Promise<string | null> => {
    this.leaving()?.(true);
    return Promise.resolve(null);
  };

  async load(): Promise<void> {
    const load = (this.loads += 1);
    try {
      const [books, all] = await Promise.all([this.state.client.listCollections('address-books'), this.state.client.listContacts()]);
      if (load !== this.loads) return;
      this.books.set(books);
      this.contacts.set(all.items);
      this.incomplete.set(all.incomplete);
      this.error.set(null);
    } catch (err) {
      if (load === this.loads) this.error.set(this.state.errorText(err));
    }
  }
  private async open(id: string): Promise<void> {
    const request = (this.request += 1);
    try {
      const card = await this.state.client.getContact(id);
      if (request !== this.request) return;
      const isNew = this.card()?.id !== id;
      this.card.set(card);
      if (isNew) this.focus('contact-name');
    } catch (err) {
      if (request !== this.request) return;
      this.card.set(null);
      this.wrong.set(this.state.errorText(err));
    }
  }
  private focus(id: string): void {
    setTimeout(() => document.getElementById(id)?.focus({ preventScroll: true }));
  }

  initials(name: string): string {
    const words = name.split(/\s+/).filter((w) => /^[\p{L}\d]/u.test(w));
    return ([...(words[0] ?? '?')][0]! + (words.length > 1 ? [...words.at(-1)!][0]! : '')).toUpperCase();
  }
  under(c: ContactEntry): string {
    return [c.job, c.company, c.emails[0], c.phones[0]].find((t) => t && t !== c.name) ?? '';
  }
  label(x: Pick<ContactWay, 'kind' | 'label'>, what: string): string {
    if (x.label) return x.label;
    if (x.kind === 'mobile') return what === 'phone' ? 'Mobile' : `Mobile ${what}`;
    return x.kind === 'other' ? what[0]!.toUpperCase() + what.slice(1) : `${KIND_NAMES[x.kind]} ${what}`;
  }
  birthday(d: string): string {
    const noYear = d.startsWith('--');
    const [y, m, day] = noYear ? [2000, +d.slice(2, 4), +d.slice(5)] : [+d.slice(0, 4), +d.slice(5, 7), +d.slice(8)];
    return formatDate(new Date(y, m - 1, day), { day: 'numeric', month: 'long', ...(noYear ? {} : { year: 'numeric' }) });
  }
  /** Only to the web, whatever another program has written there. */
  link(text: string): string | null {
    try {
      const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
      return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
    } catch {
      return null;
    }
  }
  bookName(b: Collection): string {
    return b.space.kind === 'personal' ? b.name : `${b.name} (${b.space.name})`;
  }
  bookOf(id: string): string {
    const b = this.books().find((x) => x.id === id);
    return b ? this.bookName(b) : '';
  }

  private emptyForm() {
    return {
      bookId: '', given: '', family: '', company: '', job: '', website: '', notes: '', emails: [] as WayForm[], phones: [] as WayForm[], addresses: [] as AddressForm[],
      day: null as number | null, month: null as number | null, year: null as number | null
    };
  }
  async add(): Promise<void> {
    if (!(await this.mayLeave())) return;
    this.adding = true;
    void this.router.navigate(['/contacts']).then(() => {
      this.card.set(null);
      this.form = { ...this.emptyForm(), bookId: this.books()[0]!.id, emails: [{ key: null, kind: 'work', value: '' }], phones: [{ key: null, kind: 'mobile', value: '' }] };
      this.begin();
    });
  }
  edit(): void {
    const c = this.card()!;
    const b = c.birthday;
    const way = ({ key, kind, value }: ContactWay): WayForm => ({ key, kind, value });
    this.form = {
      bookId: c.bookId, given: c.given, family: c.family, company: c.company, job: c.job, website: c.website, notes: c.notes, emails: c.emails.map(way), phones: c.phones.map(way),
      addresses: c.addresses.map(({ label: _, ...a }) => ({ ...a })),
      day: b ? +b.slice(-2) : null, month: b ? +b.slice(-5, -3) : null, year: b && !b.startsWith('--') ? +b.slice(0, 4) : null
    };
    this.begin();
  }
  private begin(): void {
    this.wrong.set(null);
    this.meanwhile.set(false);
    this.before = JSON.stringify(this.form);
    this.editing.set(true);
    this.focus('edit-title');
  }
  addAddress(): void {
    this.form.addresses.push({ key: null, kind: 'home', street: '', city: '', region: '', postcode: '', country: '' });
  }
  stop(): void {
    this.editing.set(false);
    this.wrong.set(null);
    this.focus('contact-name');
  }
  async close(): Promise<void> {
    if (!(await this.mayLeave())) return;
    this.editing.set(false);
    void this.router.navigate(['/contacts']);
  }

  async save(): Promise<void> {
    if (this.busy()) return;
    const { day, month, year, ...f } = this.form;
    if (Boolean(day) !== Boolean(month) || (year && !day)) return this.wrong.set('A birthday needs a day and a month.');
    const two = (n: number) => String(n).padStart(2, '0');
    const filled = (all: WayForm[]) => all.map((w) => ({ ...w, value: w.value.trim() })).filter((w) => w.value);
    const input: CreateContact = { ...f, emails: filled(f.emails), phones: filled(f.phones), birthday: day && month ? `${year ? String(year).padStart(4, '0') : '-'}-${two(month)}-${two(day)}` : null };
    this.busy.set(true);
    this.wrong.set(null);
    this.meanwhile.set(false);
    const c = this.card();
    const at = this.id();
    // Somebody may have gone on to another one before the answer came
    const here = () => this.editing() && this.id() === at && this.card() === c;
    try {
      const saved = c ? await this.state.client.changeContact(c.id, { ...input, version: c.version }) : await this.state.client.createContact(input);
      if (!here()) return void this.load();
      this.card.set(saved);
      this.editing.set(false);
      await this.load();
      if (this.editing() || this.id() !== at) return;
      await this.router.navigate(['/contacts'], { queryParams: { id: saved.id } });
      this.focus('contact-name');
    } catch (err) {
      if (!here()) this.error.set(`What you changed in “${c?.name ?? 'the new contact'}” was not saved. ${this.state.errorText(err)}`);
      else if (err instanceof CloudApiError && err.code === 'CHANGED_MEANWHILE') this.meanwhile.set(true);
      else this.wrong.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
  /** Over what somebody else has stored, after a word about it. */
  async insist(): Promise<void> {
    const old = this.card()!;
    try {
      const now = await this.state.client.getContact(old.id);
      if (this.card() !== old || !this.editing()) return;
      // A key is the place of a line in one version: the same line may be somewhere else now
      const moved = <T extends { key: number | null }>(had: T[], has: T[], key: number | null): number | null => {
        const plain = (x: T) => JSON.stringify({ ...x, key: null });
        const was = had.find((x) => x.key === key);
        return (was && has.find((x) => plain(x) === plain(was))?.key) ?? null;
      };
      for (const w of ['emails', 'phones'] as const) for (const x of this.form[w]) x.key = moved(old[w], now[w], x.key);
      for (const x of this.form.addresses) x.key = moved(old.addresses, now.addresses, x.key);
      this.card.set({ ...old, emails: now.emails, phones: now.phones, addresses: now.addresses, version: now.version });
      await this.save();
    } catch (err) {
      this.meanwhile.set(false);
      this.wrong.set(this.state.errorText(err));
    }
  }
  async again(): Promise<void> {
    await this.open(this.card()!.id);
    this.meanwhile.set(false);
    if (this.card()) this.edit();
    else this.editing.set(false);
    void this.load();
  }
  readonly remove = async (): Promise<string | null> => {
    const c = this.card()!;
    try {
      await this.state.client.removeContact(c.id, c.version);
    } catch (err) {
      return this.state.errorText(err);
    }
    setTimeout(() => {
      void this.close();
      void this.load();
    });
    return null;
  };
}
