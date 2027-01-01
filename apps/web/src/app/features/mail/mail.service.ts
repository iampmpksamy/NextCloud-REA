import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { MailLetter, MailPlace, MailSending } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';

/** A mail, and where its draft lies. */
export interface Written {
  box: string;
  letter: MailLetter;
  place: MailPlace | null;
  /** See `MailLetter.form` */
  form?: string | undefined;
}
export interface Outgoing {
  id: string;
  subject: string;
  box: string;
  place: MailPlace | null;
  /** Nothing after the page was loaded anew. Then only the draft has the text. */
  letter: MailLetter | null;
  form?: string | undefined;
  state: MailSending;
  /** Until then it can be called back. */
  until: number;
  /** In words, if nobody knows what became of it. */
  wrong?: string;
}

const LOOK_EVERY_MS = 1000;
const MOST_LOOKS = 180;
const GONE_AFTER_MS = 5000;
/** Only says that it is worth asking. What is on its way is known to the server. */
const FLAG = 'dainas-mail-sending';

/** What is on its way, for every page, and what goes back into the form. */
@Injectable({ providedIn: 'root' })
export class MailService {
  private readonly state = inject(CloudStateService);
  readonly outgoing = signal<Outgoing[]>([]);
  /** Counts up when drafts or sent mails have changed. */
  readonly changed = signal(0);
  /** The dialogs that are open. What lies behind the last one cannot be clicked. */
  readonly layers = signal<object[]>([]);
  private back: Written | null = null;

  constructor() {
    // Nothing of this stays for the next person at this browser
    effect(() => {
      if (this.state.user()) return void untracked(() => this.restore());
      this.outgoing.set([]);
      this.back = null;
    });
  }

  /** After the page was loaded anew: nobody should believe that a mail has left which was refused meanwhile. */
  private async restore(): Promise<void> {
    if (!flagged()) return;
    try {
      const open = await this.state.client.openMailSendings();
      if (!open.length && !this.outgoing().length) flag(false);
      for (const { id, about, sending } of open) if (!this.find(id)) this.add({ id, subject: about.subject, box: about.account, place: about.place, letter: null }, sending);
    } catch {
      // The flag stays, so the next page asks again
    }
  }

  tell(): void {
    this.changed.update((n) => n + 1);
  }

  /** For the form, which opens next. */
  putBack({ box, letter, place, form }: Outgoing): void {
    if (letter) this.back = { box, letter, place, form };
  }
  /** Only for the form that was opened for this mail, and never for another one. */
  takeBack(id: string): Written | null {
    const back = this.back;
    this.back = null;
    return back?.letter.id === id ? back : null;
  }

  follow({ box, letter, place, form }: Written, state: MailSending): void {
    flag(true);
    this.add({ id: letter.id, subject: letter.subject, box, place, letter, form }, state);
  }
  private add(o: Omit<Outgoing, 'state' | 'until' | 'wrong'>, state: MailSending): void {
    this.outgoing.update((all) => [...all.filter((x) => x.id !== o.id), { ...o, state, until: Date.now() + (state.state === 'waiting' ? state.left : 0) }]);
    this.tell();
    void this.watch(o.id);
  }
  /** It was called back, but the form for it could not open, or somebody else did it. */
  leftAmongDrafts(o: Outgoing): void {
    if (this.back?.letter.id === o.id) this.back = null;
    this.outgoing.update((all) => [...all.filter((x) => x.id !== o.id), { ...o, state: { state: 'cancelled' }, wrong: 'Not sent. It lies among the drafts.' }]);
  }

  /** The person has seen how it ended: no page says it again. */
  async heard(id: string): Promise<void> {
    this.dismiss(id);
    await this.state.client.mailHeard(id).catch(() => undefined);
  }
  /** The notice about the end of this mail is on the page. */
  ended(id: string): boolean {
    return ['failed', 'unsure'].includes(this.find(id)?.state.state ?? '');
  }
  dismiss(id: string): void {
    // The flag stays: another tab can have one of its own on its way
    this.outgoing.update((all) => all.filter((o) => o.id !== id));
  }

  private note(id: string, change: Partial<Outgoing>): void {
    this.outgoing.update((all) => all.map((o) => (o.id === id ? { ...o, ...change } : o)));
  }
  private find(id: string): Outgoing | undefined {
    return this.outgoing().find((o) => o.id === id);
  }

  private async watch(id: string): Promise<void> {
    for (let looks = 0; looks < MOST_LOOKS; looks += 1) {
      const o = this.find(id);
      if (!o || o.wrong) return;
      if (!['preparing', 'waiting', 'sending'].includes(o.state.state)) return this.settled(o);
      await new Promise((r) => setTimeout(r, Math.max(LOOK_EVERY_MS, o.until + 300 - Date.now())));
      if (!this.find(id)) return;
      try {
        const { sending: state, place } = await this.state.client.mailSending(id);
        this.note(id, { state, ...(place ? { place } : {}), ...(state.state === 'waiting' ? { until: Date.now() + state.left } : {}) });
      } catch (err) {
        // Without a connection it is asked again. An answer that says it is unknown is final.
        if (err instanceof CloudApiError && err.statusCode === 404) return this.note(id, { wrong: this.state.errorText(err) });
      }
    }
    this.note(id, { wrong: 'The server does not answer. Look among the sent mails and the drafts whether this mail has left.' });
  }

  private settled(o: Outgoing): void {
    this.tell();
    // Not by this page, or it never heard that it had worked
    if (o.state.state === 'cancelled') this.leftAmongDrafts(o);
    if (o.state.state === 'sent' && o.state.kept) setTimeout(() => this.dismiss(o.id), GONE_AFTER_MS);
  }

  /** True: it did not leave, and its text can be changed again. */
  async callBack(o: Outgoing): Promise<boolean> {
    const state = await this.state.client.callBackMail(o.id);
    if (state.state === 'cancelled') {
      this.dismiss(o.id);
      this.putBack(o);
      return true;
    }
    this.note(o.id, { state, until: Date.now() });
    return false;
  }
}

function flagged(): boolean {
  try {
    return localStorage.getItem(FLAG) !== null;
  } catch {
    return false;
  }
}
function flag(on: boolean): void {
  try {
    if (on) localStorage.setItem(FLAG, '1');
    else localStorage.removeItem(FLAG);
  } catch {
    // Without a place to remember it, only this page knows
  }
}
