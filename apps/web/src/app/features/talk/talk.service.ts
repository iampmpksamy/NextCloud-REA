import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { isTemporary } from '@dainas/cloud-sdk';
import type { TalkEntry, TalkNews, TalkSomebody } from '@dainas/shared-types';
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
}
export interface Draft {
  text: string;
  files: TalkSomebody[];
}

/** After a lost line: so long until the next try */
const TRIES_MS = [1000, 2000, 5000, 15_000, 30_000, 60_000];
/** Without a line, for example behind a proxy that does not let it through */
const ASK_MS = 15_000;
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
  private ready = false;
  private tries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private looking: ReturnType<typeof setTimeout> | undefined;
  private looked = 0;
  private request = 0;
  private sending = false;
  private who: string | null = null;

  constructor() {
    effect(() => {
      const user = this.state.user()?.id ?? null;
      untracked(() => this.change(user));
    });
    const now = () => {
      if (!this.who || document.visibilityState !== 'visible') return;
      if (!this.socket) this.connect();
    };
    window.addEventListener('online', now);
    document.addEventListener('visibilitychange', now);
    setInterval(() => {
      if (!this.who || this.ready || document.hidden || this.state.isOffline() || this.state.sessionEnded()) return;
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
    this.socket?.close();
    this.socket = null;
    this.ready = false;
    this.tries = 0;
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

  listen(hear: (news: TalkNews) => void): () => void {
    this.listeners.add(hear);
    return () => this.listeners.delete(hear);
  }
  private tell(news: TalkNews): void {
    for (const hear of this.listeners) hear(news);
  }

  private connect(): void {
    clearTimeout(this.timer);
    const who = this.who;
    void this.state.client.talkTicket().then(
      (ticket) => {
        if (who !== this.who || this.socket) return;
        const socket = (this.socket = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/v1/talk/signaling`));
        socket.onopen = () => socket.send(ticket);
        socket.onmessage = (event) => {
          if (socket === this.socket) this.hear(JSON.parse(String(event.data)) as TalkNews);
        };
        socket.onclose = () => {
          if (socket !== this.socket) return;
          this.socket = null;
          this.ready = false;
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
    if (news.type === 'ready') {
      this.ready = true;
      this.tries = 0;
      void this.look();
      void this.sendAll();
    } else if (news.type !== 'seen' || news.person === this.who) this.soon();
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
    return this.sendAll();
  }
  retry(id: string): Promise<void> {
    this.note(id, { wrong: null, later: false });
    return this.sendAll();
  }
  /** It may have arrived all the same, if only the answer got lost. Then it is deleted there. */
  discard(o: Outgoing): void {
    this.forget(o.id);
    if (o.later) void this.state.client.removeTalkMessage(o.room, o.id).catch(() => undefined);
  }
  private forget(id: string): void {
    this.keep(this.outgoing().filter((o) => o.id !== id));
  }
  /** What the last message with a file could not do. Shown until the next one. */
  readonly notShared = signal<{ room: string; name: string } | null>(null);

  /** One after the other, so that they arrive in the order in which they were written. */
  private async sendAll(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      const tried = new Set<string>();
      for (;;) {
        const o = this.outgoing().find((x) => !tried.has(x.id) && (!x.wrong || x.later));
        if (!o) return;
        tried.add(o.id);
        this.note(o.id, { wrong: null, later: false });
        const who = this.who;
        try {
          const sent = await this.state.client.sendTalkMessage(o.room, { id: o.id, text: o.text, ...(o.file ? { file: o.file.id } : {}) });
          if (who !== this.who) return;
          this.tell({ type: 'message', room: o.room, message: sent.message });
          this.forget(o.id);
          if (o.file) this.notShared.set(sent.notShared ? { room: o.room, name: o.file.name } : null);
          this.soon();
        } catch (err) {
          if (who !== this.who) return;
          this.note(o.id, { wrong: this.state.errorText(err), later: isTemporary(err) });
        }
      }
    } finally {
      this.sending = false;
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
