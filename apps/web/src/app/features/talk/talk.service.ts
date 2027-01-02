import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { isTemporary } from '@dainas/cloud-sdk';
import type { TalkEntry, TalkNews, TalkSaid, TalkSomebody } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';

/** A message that is not stored on the server yet. */
export interface Outgoing {
  id: string;
  room: string;
  text: string;
  file: TalkSomebody | null;
  at: string;
  /** In words, if it was not sent */
  wrong: string | null;
  /** It is tried again by itself as soon as the server answers */
  later: boolean;
  /** The person wants it gone. Because it may have arrived all the same, it is deleted on the server too. */
  discarded?: true;
}
export interface Draft {
  text: string;
  files: TalkSomebody[];
}

/** After a lost line: so long until the next try */
const TRIES_MS = [1000, 2000, 5000, 15_000, 30_000, 60_000];
/** Without a line, for example behind a proxy that does not let it through */
/** Ends of a line: the page says that its person has signed out, and the server says that the session is over */
const SIGNED_OUT = 4000;
const SESSION_OVER = 4401;
const ASK_MS = 15_000;
/** The server says something every 25 seconds. A line that is silent for longer has died, and nobody has told the browser. */
const SILENT_MS = 60_000;
const KEY = 'dainas_talk_outgoing';

/** The line to the server, for every page: it says what is new. And what is on its way there. */
@Injectable({ providedIn: 'root' })
export class TalkService {
  private readonly state = inject(CloudStateService);
  readonly rooms = signal<TalkEntry[] | null>(null);
  readonly error = signal<string | null>(null);
  readonly unread = computed(() => (this.rooms() ?? []).reduce((n, r) => n + r.unread, 0));
  readonly outgoing = signal<Outgoing[]>([]);
  /** What is typed and not sent, for each conversation */
  readonly drafts = new Map<string, Draft>();
  private readonly listeners = new Set<(news: TalkNews) => void>();
  private socket: WebSocket | null = null;
  /** What is said on the line arrives */
  readonly ready = signal(false);
  private tries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private looking: ReturnType<typeof setTimeout> | undefined;
  private looked = 0;
  private request = 0;
  private heard = 0;
  private sending = false;
  private anew = false;
  private resends = 0;
  private resending: ReturnType<typeof setTimeout> | undefined;
  private who: string | null = null;

  constructor() {
    effect(() => {
      const user = this.state.user()?.id ?? null;
      untracked(() => this.change(user));
    });
    // Another network: what was open there is gone
    window.addEventListener('online', () => {
      if (!this.who) return;
      this.hangUp();
      this.connect();
      void this.sendAll();
    });
    document.addEventListener('visibilitychange', () => {
      if (this.who && document.visibilityState === 'visible' && (!this.socket || this.dead())) this.connect();
    });
    setInterval(() => {
      if (this.who && this.dead()) this.connect();
      if (!this.who || this.ready() || document.hidden || this.state.isOffline() || this.state.sessionEnded()) return;
      void this.look();
      // Whoever shows a conversation asks for what is new there
      this.tell({ type: 'ready' });
    }, ASK_MS);
  }

  /** Nothing of this stays for the next person at this browser. */
  private change(user: string | null): void {
    if (user === this.who) return;
    const before = this.who;
    this.who = user;
    this.request += 1;
    clearTimeout(this.timer);
    clearTimeout(this.looking);
    this.looking = undefined;
    clearTimeout(this.resending);
    this.hangUp(true);
    this.tries = this.resends = 0;
    this.rooms.set(null);
    this.error.set(null);
    this.drafts.clear();
    if (before) store(null);
    this.outgoing.set(user ? stored(user) : []);
    if (!user) return;
    void this.load(true);
    this.connect();
  }

  // ── The line ──

  /** Grows when the server has ended the session of this page */
  readonly out = signal(0);

  listen(hear: (news: TalkNews) => void): () => void {
    this.listeners.add(hear);
    return () => this.listeners.delete(hear);
  }
  /** For calls. Without a line it is lost, and the page joins anew once there is one. */
  say(what: TalkSaid): void {
    if (this.ready()) this.socket!.send(JSON.stringify(what));
  }
  private tell(news: TalkNews): void {
    for (const hear of this.listeners) hear(news);
  }

  /** `out`: for the server this person is not in a call any more. Otherwise it waits for the page to come back. */
  private hangUp(out = false): void {
    const socket = this.socket;
    this.socket = null;
    this.ready.set(false);
    if (out) socket?.close(SIGNED_OUT);
    else socket?.close();
  }
  /** Then it also ends. */
  private dead(): boolean {
    if (!this.socket || Date.now() - this.heard < SILENT_MS) return false;
    this.hangUp();
    return true;
  }
  private connect(): void {
    clearTimeout(this.timer);
    const who = this.who;
    void this.state.client.talkTicket().then(
      (ticket) => {
        if (who !== this.who || this.socket) return;
        const socket = (this.socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/v1/talk/signaling`, ['dainas-talk', ticket]));
        this.heard = Date.now();
        socket.onmessage = (event) => {
          if (socket !== this.socket) return;
          this.heard = Date.now();
          this.hear(JSON.parse(String(event.data)) as TalkNews);
        };
        socket.onclose = ({ code }) => {
          if (socket !== this.socket) return;
          this.socket = null;
          this.ready.set(false);
          if (code === SESSION_OVER) {
            this.out.update((n) => n + 1);
            // Asked for loudly, so that the page says it
            void this.load();
          }
          this.again();
        };
      },
      () => who === this.who && !this.socket && this.again()
    );
  }
  private again(): void {
    clearTimeout(this.timer);
    // Not all at the same moment when the server comes back
    const wait = TRIES_MS[Math.min(this.tries, TRIES_MS.length - 1)]! * (0.7 + Math.random() * 0.6);
    this.tries += 1;
    this.timer = setTimeout(() => this.connect(), wait);
  }

  private hear(news: TalkNews): void {
    if (news.type === 'alive') return;
    if (news.type === 'ready') {
      this.ready.set(true);
      this.tries = 0;
      void this.look();
      void this.sendAll();
    } else if (news.type !== 'call' && news.type !== 'signal' && (news.type !== 'seen' || news.person === this.who)) this.soon();
    this.tell(news);
  }
  /** Many things at once are asked about once. */
  private soon(): void {
    this.looking ??= setTimeout(() => void this.look(), Math.max(150, 1000 - (Date.now() - this.looked)));
  }
  private look(): Promise<void> {
    clearTimeout(this.looking);
    this.looking = undefined;
    this.looked = Date.now();
    return this.load(true);
  }

  /** `quietly`: asked by the page itself. Then an error disturbs nobody. */
  async load(quietly = false): Promise<void> {
    const request = (this.request += 1);
    try {
      const rooms = await this.state.client.listTalkRooms(quietly);
      if (request !== this.request) return;
      this.rooms.set(rooms);
      this.error.set(null);
    } catch (err) {
      if (request === this.request && (!quietly || !this.rooms())) this.error.set(this.state.errorText(err));
    }
  }
  /** The person has just read it here. */
  read(room: string): void {
    this.rooms.update((all) => all?.map((r) => (r.id === room ? { ...r, unread: 0 } : r)) ?? null);
  }

  // ── Sending ──

  /** Until the server has it, it stays in `outgoing`. */
  send(room: string, text: string, file: TalkSomebody | null): Promise<void> {
    this.keep([...this.outgoing(), { id: crypto.randomUUID(), room, text, file, at: new Date().toISOString(), wrong: null, later: false }]);
    this.resends = 0;
    return this.sendAll();
  }
  retry(id: string): Promise<void> {
    this.note(id, { wrong: null, later: false });
    this.resends = 0;
    return this.sendAll();
  }
  discard(o: Outgoing): void {
    if (!o.later) return this.forget(o.id);
    this.note(o.id, { discarded: true });
    void this.sendAll();
  }
  private forget(id: string): void {
    this.keep(this.outgoing().filter((o) => o.id !== id));
  }
  /** What the last message with a file could not do. Shown until the next one. */
  readonly notShared = signal<{ room: string; name: string } | null>(null);

  /**
   * One after the other, so that they arrive in the order in which they were written. If one cannot go out now, those
   * after it in the same conversation wait too. Then it is tried again after a while.
   */
  private async sendAll(): Promise<void> {
    if (this.sending) return void (this.anew = true);
    this.sending = true;
    clearTimeout(this.resending);
    try {
      do {
        this.anew = false;
        const waits = new Set<string>();
        for (let o; (o = this.outgoing().find((x) => !waits.has(x.room) && (!x.wrong || x.later))); ) {
          if (await this.sendOne(o)) this.resends = 0;
          else waits.add(o.room);
        }
      } while (this.anew);
    } finally {
      this.sending = false;
    }
    if (!this.outgoing().some((o) => o.later)) return;
    this.resending = setTimeout(() => void this.sendAll(), TRIES_MS[Math.min(this.resends, TRIES_MS.length - 1)]!);
    this.resends += 1;
  }
  /** False: it has to wait. */
  private async sendOne(o: Outgoing): Promise<boolean> {
    const who = this.who;
    if (!o.discarded) this.note(o.id, { wrong: null, later: false });
    try {
      if (o.discarded) await this.state.client.removeTalkMessage(o.room, o.id);
      else {
        const sent = await this.state.client.sendTalkMessage(o.room, { id: o.id, text: o.text, ...(o.file ? { file: o.file.id } : {}) });
        if (who !== this.who) return true;
        this.tell({ type: 'message', room: o.room, message: sent.message });
        if (o.file) this.notShared.set(sent.notShared ? { room: o.room, name: o.file.name } : null);
      }
      if (who !== this.who) return true;
      this.forget(o.id);
      this.soon();
      return true;
    } catch (err) {
      if (who !== this.who) return true;
      const later = isTemporary(err);
      // It never arrived, or is gone already
      if (o.discarded && !later) this.forget(o.id);
      else if (!later) this.note(o.id, { wrong: this.state.errorText(err) });
      else this.keep(this.outgoing().map((x) => (x.room === o.room && (!x.wrong || x.later) ? { ...x, wrong: this.state.errorText(err), later } : x)));
      return !later;
    }
  }
  private note(id: string, change: Partial<Outgoing>): void {
    this.keep(this.outgoing().map((o) => (o.id === id ? { ...o, ...change } : o)));
  }
  private keep(all: Outgoing[]): void {
    this.outgoing.set(all);
    store(this.who && all.length ? { who: this.who, all } : null);
  }
}

/** Only in this tab, and until it is closed: then a page that is loaded anew still has them. */
function store(what: { who: string; all: Outgoing[] } | null): void {
  try {
    if (what) sessionStorage.setItem(KEY, JSON.stringify(what));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Then only this page knows
  }
}
function stored(who: string): Outgoing[] {
  try {
    const kept = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as { who: string; all: Outgoing[] } | null;
    // It may have been on its way. Sending it again does no harm, because it keeps its id.
    return kept?.who === who ? kept.all.map((o) => ({ ...o, wrong: o.wrong ?? 'Not sent yet.', later: o.wrong === null || o.later })) : [];
  } catch {
    return [];
  }
}
