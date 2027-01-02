import { Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { DainasIconComponent } from '@dainas/ui';
import { CallService, clock, partOf } from './call.service';
import { TalkService } from './talk.service';
import { initials } from './words';

/** The call itself. It goes on when this page is left. */
@Component({
  selector: 'app-call',
  standalone: true,
  imports: [RouterLink, DainasIconComponent],
  template: `
    <section aria-labelledby="call-heading">
      <header>
        <h1 id="call-heading">{{ name() }}</h1>
        @if (inside()) {
          @if (call.current()?.answered) { <span class="time" role="timer" aria-label="Time in this call">{{ clock(call.seconds()) }}</span> }
          @if (call.sharing()) {
            <span class="shares" role="status">You are sharing your screen</span>
            <button type="button" class="btn btn-secondary btn-sm" (click)="call.toggleScreen()">Stop sharing</button>
          }
        }
      </header>
      @if (call.problem(); as text) { <div class="alert-banner" data-tone="warning" role="alert"><span>{{ text }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="call.problem.set(null)">Close</button></div> }
      @if (lost(); as names) {
        <div class="alert-banner" data-tone="error" role="alert">
          <span>There is no connection to {{ names }}.{{ call.near() ? ' Calls between two networks need a TURN server, and this cloud has none yet. An administrator can add it.' : '' }}</span>
          <button type="button" class="btn btn-secondary btn-sm" (click)="call.rejoin()">Join again</button>
        </div>
      }
      @if (inside()) {
        <div class="tiles" [attr.data-many]="call.others().length + 1">
          @for (p of call.others(); track p.peer) {
            <div class="tile">
              @if (p.camera || p.sharing) { <video autoplay playsinline muted [class.whole]="p.sharing" [srcObject]="call.pictures()[p.peer] ?? null" [attr.aria-label]="(p.sharing ? 'Screen of ' : 'Picture of ') + p.name"></video> }
              @else { <span class="face" aria-hidden="true">{{ initials(p.name) }}</span> }
              <p><dainas-icon [name]="p.muted ? 'micoff' : 'mic'" [size]="16" /> {{ partOf(p, call.reached()[p.peer]) }}</p>
            </div>
          }
          <div class="tile">
            @if (call.own(); as own) { <video autoplay playsinline muted [class.whole]="call.sharing()" [class.mirror]="!call.sharing()" [srcObject]="own" aria-label="Your picture"></video> }
            @else { <span class="face" aria-hidden="true"><dainas-icon name="user" [size]="32" /></span> }
            <p><dainas-icon [name]="silent() ? 'micoff' : 'mic'" [size]="16" /> You{{ silent() ? ', muted' : '' }}{{ call.hand() ? ', hand raised' : '' }}</p>
          </div>
        </div>
        @if (waits(); as text) { <p class="waits" role="status">{{ text }}</p> }
        <div class="does" role="toolbar" aria-label="Call">
          <button type="button" [disabled]="!call.microphone()" (click)="call.toggleVoice()"><span><dainas-icon [name]="silent() ? 'micoff' : 'mic'" [size]="22" /></span>{{ !call.microphone() ? 'No microphone' : call.muted() ? 'Unmute' : 'Mute' }}</button>
          <button type="button" (click)="call.toggleCamera()"><span><dainas-icon [name]="call.camera() ? 'video' : 'videooff'" [size]="22" /></span>{{ call.camera() ? 'Stop video' : 'Start video' }}</button>
          @if (canShare) { <button type="button" (click)="call.toggleScreen()"><span><dainas-icon name="screenshare" [size]="22" /></span>{{ call.sharing() ? 'Stop sharing' : 'Share screen' }}</button> }
          <button type="button" (click)="call.toggleHand()"><span><dainas-icon name="hand" [size]="22" /></span>{{ call.hand() ? 'Lower hand' : 'Raise hand' }}</button>
          <a [routerLink]="['/talk', id()]"><span><dainas-icon name="chat" [size]="22" /></span>Chat</a>
          <button type="button" class="leave" [routerLink]="['/talk', id()]" (click)="call.leave()"><span><dainas-icon name="phoneoff" [size]="22" /></span>Leave</button>
        </div>
      } @else {
        <div class="out">
          @if (call.starting()) { <p role="status">Connecting. Your browser may ask for the microphone.</p><p><button type="button" class="btn btn-secondary" (click)="call.leave()">Cancel</button></p> }
          @else {
            <p role="status">{{ call.over()?.room === id() ? call.over()!.text : 'You are not in this call.' }}</p>
            <p><button type="button" class="btn btn-primary" (click)="call.start(id())"><dainas-icon name="phone" [size]="18" /> {{ call.calls()[id()] ? 'Join' : 'Call' }}</button> <a class="btn btn-secondary" [routerLink]="['/talk', id()]">Back to the messages</a></p>
          }
        </div>
      }
    </section>
  `,
  styles: [`
    :host { position: fixed; inset: 0; z-index: 50; }
    section { display: flex; flex-direction: column; height: 100%; overflow-y: auto; background: var(--dainas-bg-canvas); }
    header { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; min-height: 60px; padding: 0.5rem 1.5rem; background: var(--dainas-bg-surface); border-bottom: 1px solid var(--dainas-border-subtle); }
    h1 { flex: 1; min-width: 8rem; margin: 0; font-size: 1.05rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .time { font-variant-numeric: tabular-nums; color: var(--dainas-text-secondary); }
    .shares { padding: 0.2rem 0.5rem; border-radius: var(--dainas-radius-sm); background: var(--dainas-warning-tint); color: var(--dainas-warning); font-size: 0.85rem; font-weight: 600; }
    .alert-banner { margin: 0.5rem 1.5rem; }
    .tiles { flex: 1 0 auto; display: grid; gap: 1rem; padding: 1.5rem; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: minmax(110px, 1fr); max-width: 1200px; width: 100%; margin: 0 auto; }
    .tiles[data-many="1"] { grid-template-columns: 1fr; }
    .tiles:is([data-many="5"], [data-many="6"], [data-many="7"], [data-many="8"]) { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .tile { position: relative; display: grid; place-items: center; min-height: 0; overflow: hidden; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-md); background: var(--dainas-bg-hover); }
    video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .whole { object-fit: contain; background: #000; }
    .mirror { transform: scaleX(-1); }
    .face { display: grid; place-items: center; width: 72px; height: 72px; border-radius: 50%; background: var(--dainas-bg-surface); color: var(--dainas-accent); font-size: 1.3rem; font-weight: 700; }
    .tile p { position: absolute; left: 0.75rem; bottom: 0.75rem; max-width: calc(100% - 1.5rem); display: flex; align-items: center; gap: 0.4rem; margin: 0; padding: 0.25rem 0.5rem; border-radius: var(--dainas-radius-sm); background: var(--dainas-bg-surface); font-size: 0.8rem; font-weight: 600; overflow-wrap: anywhere; }
    .waits { margin: 0 1.5rem 1rem; text-align: center; color: var(--dainas-text-secondary); }
    .does { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.5rem 1.5rem; padding: 0.9rem 1rem; background: var(--dainas-bg-surface); border-top: 1px solid var(--dainas-border-subtle); }
    .does > * { display: flex; flex-direction: column; align-items: center; gap: 0.35rem; min-width: 4.8rem; padding: 0; border: 0; background: none; color: var(--dainas-text-primary); font: inherit; font-size: 0.78rem; text-decoration: none; cursor: pointer; }
    .does > :disabled { color: var(--dainas-text-secondary); cursor: default; }
    .does span { display: grid; place-items: center; width: 44px; height: 44px; border: 1px solid var(--dainas-border-control); border-radius: var(--dainas-radius-sm); }
    .does > :hover:not(:disabled) span { background: var(--dainas-bg-hover); }
    .does .leave span, .does .leave:hover span { border-color: var(--dainas-danger); background: var(--dainas-danger); color: var(--dainas-bg-surface); }
    .out { flex: 1; display: grid; place-content: center; justify-items: center; padding: 1rem; text-align: center; }
    .out .btn { margin: 0.25rem; }
    @media (max-width: 700px) {
      .tiles { padding: 0.75rem; gap: 0.5rem; }
      .tiles:is([data-many="2"]) { grid-template-columns: 1fr; }
      .tiles:is([data-many="5"], [data-many="6"], [data-many="7"], [data-many="8"]) { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .does { gap: 0.5rem; }
    }
  `]
})
export class CallComponent {
  readonly call = inject(CallService);
  private readonly talk = inject(TalkService);
  readonly id = input.required<string>();
  readonly clock = clock;
  readonly partOf = partOf;
  readonly initials = initials;
  readonly canShare = Boolean(navigator.mediaDevices?.getDisplayMedia);
  readonly inside = computed(() => this.call.room() === this.id() && Boolean(this.call.current()));
  readonly name = computed(() => this.talk.rooms()?.find((r) => r.id === this.id())?.name ?? this.call.calls()[this.id()]?.by.name ?? 'Call');
  readonly silent = computed(() => this.call.muted() || !this.call.microphone());
  readonly lost = computed(() => this.call.others().filter((p) => this.call.reached()[p.peer] === 'lost').map((p) => p.name).join(', '));
  readonly waits = computed(() => {
    const c = this.call.current()!;
    if (this.call.others().length) return '';
    if (!c.ringing.length) return 'Nobody else is here.';
    const room = this.talk.rooms()?.find((r) => r.id === this.id());
    // Before anything was written nobody is told who is there
    return room?.last && !room.group && !room.online ? `Calling ${room.name}, who has no page of this cloud open. It rings when they open one; otherwise they see that they missed a call.` : 'Calling…';
  });
}
