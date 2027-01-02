import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { CloudApiError } from '@dainas/cloud-sdk';
import type { TalkCall, TalkNews, TalkPart } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { TalkService } from './talk.service';

export type Reached = 'connecting' | 'connected' | 'lost';
/** What two browsers tell each other through the server */
type Told = { description: RTCSessionDescriptionInit } | { candidate: RTCIceCandidateInit } | { again: true };

/** The way to one other browser. Of two, the one that came later begins. */
interface Way {
  pc: RTCPeerConnection;
  place: number;
  begins: boolean;
  stream: MediaStream;
  voice: HTMLAudioElement;
  /** What arrives is worked on one after the other */
  work: Promise<void>;
  /** Parts of the address that came before the description */
  early: RTCIceCandidateInit[];
  lost: ReturnType<typeof setTimeout> | undefined;
}
/** Connecting anew goes on by itself. After this time the person is told that it does not work. */
const LOST_MS = 30_000;
const AGAIN_MS = 4000;
const RING_MS = 2500;
/** The server lets it ring for 45 seconds. After this time the page asks whether it still does. */
const RINGS_MS = 60_000;
const RETRY_MS = 2000;

/** Calls, for every page: they go on while somebody looks at something else. Voices and pictures never touch the server. */
@Injectable({ providedIn: 'root' })
export class CallService {
  private readonly state = inject(CloudStateService);
  private readonly talk = inject(TalkService);
  private readonly router = inject(Router);

  readonly calls = signal<Record<string, TalkCall>>({});
  /** The conversation whose call this page is in */
  readonly room = signal<string | null>(null);
  readonly current = computed(() => this.calls()[this.room() ?? ''] ?? null);
  readonly peer = signal('');
  readonly others = computed(() => this.current()?.people.filter((p) => p.peer !== this.peer()) ?? []);
  readonly me = computed(() => this.state.user()?.id ?? '');
  private readonly ignored = signal<string[]>([]);
  /** The one that rings here */
  readonly incoming = computed(() => Object.values(this.calls()).find((c) => c.ringing.includes(this.me()) && !this.ignored().includes(c.id) && c.room !== this.coming()) ?? null);

  readonly starting = signal(false);
  /** The conversation whose call is being begun or answered */
  readonly coming = signal<string | null>(null);
  readonly muted = signal(false);
  readonly camera = signal(false);
  readonly sharing = signal(false);
  readonly hand = signal(false);
  /** Without one this person only listens */
  readonly microphone = signal(false);
  /** What the others see of this person */
  readonly own = signal<MediaStream | null>(null);
  readonly pictures = signal<Record<string, MediaStream>>({});
  readonly reached = signal<Record<string, Reached>>({});
  readonly seconds = signal(0);
  /** What does not work, in words */
  readonly problem = signal<string | null>(null);
  /** Why it is over, until the next one */
  readonly over = signal<{ room: string; text: string } | null>(null);
  /** No TURN server: then only people in the same network find each other */
  readonly near = signal(false);

  private readonly ways = new Map<string, Way>();
  private ice: RTCIceServer[] = [];
  private place = 0;
  private voice: MediaStreamTrack | null = null;
  private film: MediaStreamTrack | null = null;
  private screen: MediaStreamTrack | null = null;
  private line: string | null = null;
  private joining = false;
  /** What others said while this page was just joining */
  private early: Array<Extract<TalkNews, { type: 'signal' }>> = [];
  /** The browser is asking for it */
  private readonly asking = new Set<'camera' | 'screen'>();
  /** Counts the calls, so that what belongs to an old one is thrown away */
  private turn = 0;
  private clock: ReturnType<typeof setInterval> | undefined;

  constructor() {
    this.talk.listen((news) => this.hear(news));
    effect(() => {
      this.me();
      untracked(() => {
        this.stop();
        this.calls.set({});
        this.over.set(null);
      });
    });
    effect((done) => {
      if (!this.incoming() || this.starting()) return;
      const end = ring();
      const late = setTimeout(() => void this.refresh(), RINGS_MS);
      done(() => {
        end();
        clearTimeout(late);
      });
    });
    effect(() => {
      if (!this.talk.out()) return;
      untracked(() => {
        this.calls.set({});
        if (this.room()) this.end('Your session ended, and so did the call.');
        else this.stop();
      });
    });
    window.addEventListener('pagehide', () => {
      const room = this.room();
      if (room) void this.state.client.leaveTalkCall(room, this.peer()).catch(() => undefined);
    });
  }

  // ── What the person does ──

  /** Begins a call, or answers it. The camera stays off until it is turned on. */
  async start(room: string): Promise<void> {
    if (this.starting() || this.room() === room) return;
    // The one that this person sees now. If it is over by then, no other one begins in its place.
    const wanted = this.calls()[room]?.id;
    if (this.room()) this.leave();
    const turn = (this.turn += 1);
    this.starting.set(true);
    this.coming.set(room);
    this.over.set(null);
    this.problem.set(null);
    try {
      await this.listenOnly(turn);
      if (turn !== this.turn) return;
      this.peer.set(crypto.randomUUID());
      this.room.set(room);
      await this.join(wanted);
      if (turn !== this.turn) return;
      let began = 0;
      this.clock = setInterval(() => {
        if (this.current()?.answered) began ||= Date.now();
        if (began) this.seconds.set(Math.floor((Date.now() - began) / 1000));
      }, 1000);
    } catch (err) {
      if (turn !== this.turn) return;
      this.stop();
      this.over.set({ room, text: this.state.errorText(err) });
    } finally {
      if (turn === this.turn) {
        this.starting.set(false);
        this.coming.set(null);
      }
    }
  }
  /** Asks for the microphone. Without it the person can still listen. */
  private async listenOnly(turn: number): Promise<void> {
    if (!navigator.mediaDevices) {
      this.problem.set('Browsers allow the microphone and the camera only at an address with https. You can listen.');
      return;
    }
    try {
      const [track] = (await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })).getAudioTracks();
      if (turn !== this.turn) return void track!.stop();
      this.voice = track!;
      this.microphone.set(true);
      track!.onended = () => {
        if (this.voice !== track) return;
        this.microphone.set(false);
        this.problem.set('The microphone is gone. You can still listen.');
      };
    } catch (err) {
      if (turn === this.turn) this.problem.set(`${(err as Error).name === 'NotAllowedError' ? 'The microphone is not allowed.' : 'No microphone was found.'} You can listen.`);
    }
  }

  /** Also while it is still being begun */
  leave(): void {
    const room = this.room();
    if (room) void this.state.client.leaveTalkCall(room, this.peer()).catch(() => undefined);
    this.stop();
  }
  /** After "Connection lost" */
  async rejoin(): Promise<void> {
    const room = this.room();
    if (!room) return;
    // Without leaving, which would end a call of two. The server puts this page in the place of the old one.
    this.stop();
    await this.start(room);
  }
  async decline(call: TalkCall): Promise<void> {
    this.ignore(call);
    if (this.coming() === call.room) this.stop();
    await this.state.client.declineTalkCall(call.room).catch(() => undefined);
  }
  /** It goes on ringing on the other devices. */
  ignore(call: TalkCall): void {
    this.ignored.update((all) => [...all.slice(-50), call.id]);
  }

  toggleVoice(): void {
    this.muted.update((m) => !m);
    if (this.voice) this.voice.enabled = !this.muted();
    this.say();
  }
  toggleHand(): void {
    this.hand.update((h) => !h);
    this.say();
  }
  async toggleCamera(): Promise<void> {
    const turn = this.turn;
    if (this.asking.has('camera')) return;
    if (this.camera()) {
      this.film?.stop();
      this.film = null;
    } else {
      this.asking.add('camera');
      try {
        // Small, because it goes out once for each of the others
        const [track] = (await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 960 }, height: { ideal: 540 }, frameRate: { ideal: 24 } } })).getVideoTracks();
        if (turn !== this.turn) return void track!.stop();
        this.film = track!;
        track!.onended = () => this.film === track && void this.toggleCamera();
      } catch (err) {
        if (turn === this.turn) this.problem.set((err as Error).name === 'NotAllowedError' ? 'The camera is not allowed.' : 'No camera can be used.');
        return;
      } finally {
        this.asking.delete('camera');
      }
    }
    this.camera.set(Boolean(this.film));
    this.show();
  }
  async toggleScreen(): Promise<void> {
    const turn = this.turn;
    if (this.asking.has('screen')) return;
    if (this.sharing()) {
      this.screen?.stop();
      this.screen = null;
    } else {
      this.asking.add('screen');
      try {
        const [track] = (await navigator.mediaDevices.getDisplayMedia({ video: true })).getVideoTracks();
        if (turn !== this.turn) return void track!.stop();
        this.screen = track!;
        // With the button of the browser
        track!.onended = () => this.screen === track && void this.toggleScreen();
      } catch (err) {
        // Whoever closes the choice of the browser has changed their mind
        if (turn === this.turn && (err as Error).name !== 'NotAllowedError') this.problem.set('The screen cannot be shared from this browser.');
        return;
      } finally {
        this.asking.delete('screen');
      }
    }
    this.sharing.set(Boolean(this.screen));
    this.show();
  }
  /** One picture goes out: the screen, or else the camera. */
  private show(): void {
    const track = this.screen ?? this.film;
    this.own.set(track ? new MediaStream([track]) : null);
    for (const way of this.ways.values()) {
      void senderOf(way.pc, 'video')?.replaceTrack(track).catch(() => undefined);
      this.limit(way);
    }
    this.say();
  }
  private say(): void {
    const room = this.room();
    if (room) this.talk.say({ type: 'me', room, muted: this.muted() || !this.microphone(), camera: this.camera(), sharing: this.sharing(), hand: this.hand() });
  }

  // ── What the server says ──

  private hear(news: TalkNews): void {
    if (news.type === 'ready' && news.line) {
      this.line = news.line;
      void this.refresh();
      if (this.room() && !this.starting()) void this.comeBack();
    } else if (news.type === 'call') {
      const { room, call, why } = news;
      this.calls.update(({ [room]: _, ...all }) => (call ? { ...all, [room]: call } : all));
      if (room === this.room() && !this.joining) this.follow(why);
    } else if (news.type === 'signal' && news.room === this.room()) {
      if (this.joining) return void this.early.push(news);
      const way = this.ways.get(news.from) ?? this.open(news.from, news.place, false);
      way.work = way.work.then(() => this.take(news.from, way, news.data as Told)).catch(() => undefined);
    }
  }
  /** The line was lost and is there again. An error of the server does not end a call in which the voices still go. */
  private async comeBack(): Promise<void> {
    const { turn, line } = this;
    try {
      await this.join(this.current()?.id, true);
    } catch (err) {
      if (turn !== this.turn || line !== this.line || !this.talk.ready()) return;
      const { statusCode: status } = err as CloudApiError;
      if (status >= 400 && status < 500 && status !== 429) return this.end(this.state.errorText(err));
      setTimeout(() => turn === this.turn && line === this.line && void this.comeBack(), RETRY_MS);
    }
  }
  /** Those that began before this page was open */
  private async refresh(): Promise<void> {
    try {
      const calls = await this.state.client.listTalkCalls();
      // The one that this page is in is told when it joins
      this.calls.update((all) => ({ ...Object.fromEntries(calls.map((c) => [c.room, c])), ...(this.current() ? { [this.room()!]: all[this.room()!]! } : {}) }));
    } catch {
      // The next one is told on the line
    }
  }
  private async join(wanted: string | undefined, again = false): Promise<void> {
    const room = this.room()!;
    const turn = this.turn;
    const line = this.talk.ready() ? this.line : null;
    if (!line) throw new CloudApiError(0, 'LINE_REQUIRED', 'There is no connection for calls. Load the page again, or ask the administrator whether a proxy is in the way.');
    this.joining = true;
    const before = new Set(this.ways.values());
    try {
      const { call, ice } = await this.state.client.joinTalkCall(room, { peer: this.peer(), line, muted: this.muted() || !this.microphone(), camera: this.camera(), ...(wanted ? { call: wanted } : {}), again });
      if (turn !== this.turn) return void this.state.client.leaveTalkCall(room, this.peer());
      this.ice = ice;
      this.near.set(!ice.length);
      if (call) this.calls.update((all) => ({ ...all, [room]: call }));
    } finally {
      if (turn === this.turn) this.joining = false;
    }
    this.follow('ended');
    for (const news of this.early.splice(0)) this.hear(news);
    if (again) {
      this.say();
      for (const way of this.ways.values()) way.pc.setConfiguration({ iceServers: this.ice });
      for (const [peer, way] of this.ways) if (before.has(way)) this.connectAnew(peer, way);
    }
  }
  /** Connects to everybody who is there, and to nobody else. */
  private follow(why: string): void {
    const call = this.current();
    const own = call?.people.find((p) => p.peer === this.peer());
    if (!call || !own) {
      const elsewhere = call?.people.some((p) => p.id === this.me());
      return this.end(elsewhere ? 'You are in this call on another device.' : WHY[why] ?? (call ? 'You are not in this call any more.' : 'The call has ended.'));
    }
    // Was taken out meanwhile, or the server started anew: the others have let go of their ends
    if (own.place !== this.place) for (const peer of [...this.ways.keys()]) this.close(peer);
    this.place = own.place;
    const there = new Map(this.others().map((p) => [p.peer, p]));
    for (const [peer, way] of this.ways) if (there.get(peer)?.place !== way.place) this.close(peer);
    for (const p of there.values()) if (!this.ways.has(p.peer)) this.open(p.peer, p.place, own.place > p.place);
  }

  // ── From browser to browser ──

  private open(peer: string, place: number, begins: boolean): Way {
    this.close(peer);
    const pc = new RTCPeerConnection({ iceServers: this.ice });
    const way: Way = { pc, place, begins, stream: new MediaStream(), voice: new Audio(), work: Promise.resolve(), early: [], lost: undefined };
    way.voice.autoplay = true;
    this.ways.set(peer, way);
    this.note(peer, 'connecting');
    pc.ontrack = ({ track }) => {
      if (track.kind === 'audio') {
        way.voice.srcObject = new MediaStream([track]);
        void way.voice.play().catch(() => {
          const text = 'The browser does not play the sound yet. Click anywhere on this page.';
          this.problem.set(text);
          const play = () => {
            for (const { voice } of this.ways.values()) void voice.play().catch(() => undefined);
            if (this.problem() === text) this.problem.set(null);
          };
          document.addEventListener('click', play, { once: true });
        });
      } else {
        way.stream = new MediaStream([track]);
        this.pictures.update((all) => ({ ...all, [peer]: way.stream }));
      }
    };
    pc.onicecandidate = ({ candidate }) => candidate && this.tell(peer, { candidate: candidate.toJSON() });
    pc.onconnectionstatechange = () => {
      if (this.ways.get(peer) !== way) return;
      if (pc.connectionState === 'connected') {
        clearTimeout(way.lost);
        way.lost = undefined;
        this.note(peer, 'connected');
        this.limit(way);
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        if (this.reached()[peer] === 'connected') this.note(peer, 'connecting');
        this.watch(peer, way);
        if (pc.connectionState === 'failed') setTimeout(() => this.connectAnew(peer, way), AGAIN_MS);
      }
    };
    this.watch(peer, way);
    if (begins) {
      for (const kind of ['audio', 'video'] as const) pc.addTransceiver(kind, { direction: 'sendrecv' });
      void this.offer(peer, way);
    }
    return way;
  }
  private watch(peer: string, way: Way): void {
    way.lost ??= setTimeout(() => this.ways.get(peer) === way && this.note(peer, 'lost'), LOST_MS);
  }
  /** Only the one who begins offers, so the two never do it at once. The other one asks for it. */
  private connectAnew(peer: string, way: Way): void {
    if (this.ways.get(peer) !== way || way.pc.connectionState === 'connected') return;
    if (way.begins) void this.offer(peer, way, true);
    else this.tell(peer, { again: true });
  }
  private async offer(peer: string, way: Way, iceRestart = false): Promise<void> {
    way.work = way.work
      .then(async () => {
        if (this.ways.get(peer) !== way) return;
        await this.fill(way);
        await way.pc.setLocalDescription(await way.pc.createOffer({ iceRestart }));
        this.tell(peer, { description: way.pc.localDescription!.toJSON() as RTCSessionDescriptionInit });
      })
      .catch(() => undefined);
    await way.work;
  }
  private async take(peer: string, way: Way, told: Told): Promise<void> {
    if (this.ways.get(peer) !== way) return;
    const { pc } = way;
    if ('again' in told) {
      if (way.begins && pc.connectionState !== 'connected') void this.offer(peer, way, true);
    } else if ('candidate' in told) {
      if (pc.remoteDescription) await pc.addIceCandidate(told.candidate).catch(() => undefined);
      else way.early.push(told.candidate);
    } else {
      // An answer to an offer that was replaced by another one
      if (told.description.type === 'answer' && pc.signalingState !== 'have-local-offer') return;
      await pc.setRemoteDescription(told.description);
      for (const candidate of way.early.splice(0)) await pc.addIceCandidate(candidate).catch(() => undefined);
      if (told.description.type !== 'offer') return;
      for (const t of pc.getTransceivers()) t.direction = 'sendrecv';
      await this.fill(way);
      await pc.setLocalDescription(await pc.createAnswer());
      this.tell(peer, { description: pc.localDescription!.toJSON() as RTCSessionDescriptionInit });
    }
  }
  private async fill(way: Way): Promise<void> {
    await senderOf(way.pc, 'audio')?.replaceTrack(this.voice);
    await senderOf(way.pc, 'video')?.replaceTrack(this.screen ?? this.film);
  }
  /** Everybody gets a copy of their own, so a browser would take all of a home connection. Letters on a screen need more. */
  private limit(way: Way): void {
    const sender = senderOf(way.pc, 'video');
    const how = sender?.getParameters();
    if (!how?.encodings?.length) return;
    how.encodings[0]!.maxBitrate = this.screen ? 2_500_000 : 1_000_000;
    void sender!.setParameters(how).catch(() => undefined);
  }
  private tell(to: string, data: Told): void {
    const room = this.room();
    if (room) this.talk.say({ type: 'signal', room, to, data });
  }
  private note(peer: string, how: Reached): void {
    this.reached.update((all) => ({ ...all, [peer]: how }));
  }
  private close(peer: string): void {
    const way = this.ways.get(peer);
    if (!way) return;
    this.ways.delete(peer);
    clearTimeout(way.lost);
    way.pc.close();
    way.voice.srcObject = null;
    this.pictures.update(({ [peer]: _, ...all }) => all);
    this.reached.update(({ [peer]: _, ...all }) => all);
  }

  /** The others ended it, or the server did. */
  private end(text: string): void {
    const room = this.room()!;
    this.stop();
    this.over.set({ room, text });
    if (this.router.url === `/talk/${room}/call`) void this.router.navigate(['/talk', room]);
  }
  /** Nothing is heard or seen of this person any more. */
  private stop(): void {
    this.turn += 1;
    for (const peer of [...this.ways.keys()]) this.close(peer);
    for (const track of [this.voice, this.film, this.screen]) track?.stop();
    this.voice = this.film = this.screen = null;
    clearInterval(this.clock);
    this.joining = false;
    this.early = [];
    this.coming.set(null);
    this.room.set(null);
    this.own.set(null);
    this.problem.set(null);
    this.seconds.set(0);
    for (const s of [this.muted, this.camera, this.sharing, this.hand, this.microphone, this.starting]) s.set(false);
  }
}

const WHY: Record<string, string> = { declined: 'Declined.', missed: 'Nobody answered.' };

const senderOf = (pc: RTCPeerConnection, kind: string) => pc.getTransceivers().find((t) => t.receiver.track.kind === kind)?.sender;

/** Two soft tones, again and again. Browsers stay silent until somebody has used the page; the dialog is there all the same. */
function ring(): () => void {
  let audio: AudioContext;
  try {
    audio = new AudioContext();
  } catch {
    return () => undefined;
  }
  const once = () => {
    for (const [at, tone] of [[0, 587], [0.35, 784]] as const) {
      const [source, volume] = [audio.createOscillator(), audio.createGain()];
      const from = audio.currentTime + at;
      source.frequency.value = tone;
      volume.gain.setValueAtTime(0, from);
      volume.gain.linearRampToValueAtTime(0.15, from + 0.03);
      volume.gain.linearRampToValueAtTime(0, from + 0.3);
      source.connect(volume).connect(audio.destination);
      source.start(from);
      source.stop(from + 0.32);
    }
  };
  once();
  const timer = setInterval(once, RING_MS);
  return () => {
    clearInterval(timer);
    void audio.close();
  };
}

/** What is written on the picture of somebody */
export function partOf(p: TalkPart, reached: Reached | undefined): string {
  const what = [p.sharing ? 'sharing the screen' : '', p.muted ? 'muted' : '', p.hand ? 'hand raised' : '', p.away || reached === 'connecting' ? 'connecting…' : reached === 'lost' ? 'connection lost' : ''];
  return [p.name, ...what].filter(Boolean).join(', ');
}
export const clock = (seconds: number): string => [...(seconds >= 3600 ? [Math.floor(seconds / 3600)] : []), Math.floor(seconds / 60) % 60, seconds % 60].map((n) => String(n).padStart(2, '0')).join(':');
