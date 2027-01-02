import { Component, computed, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink } from '@angular/router';
import { DainasIconComponent } from '@dainas/ui';
import { filter, map } from 'rxjs';
import { DialogComponent } from '../files/dialog.component';
import { CallService, clock } from './call.service';
import { TalkService } from './talk.service';
import { initials } from './words';

/** For every page: a call that comes in, and the one that goes on while something else is open. */
@Component({
  selector: 'app-call-bar',
  standalone: true,
  imports: [RouterLink, DainasIconComponent, DialogComponent],
  template: `
    @if (call.room() && elsewhere()) {
      <aside aria-label="Your call">
        <dainas-icon name="phone" [size]="18" />
        <span class="name"><b>{{ name(call.room()!) }}</b><small>{{ clock(call.seconds()) }}{{ call.sharing() ? ', your screen is shared' : '' }}{{ silent() ? ', muted' : '' }}</small></span>
        <button type="button" class="btn btn-secondary btn-sm" [disabled]="!call.microphone()" (click)="call.toggleVoice()">{{ call.muted() ? 'Unmute' : 'Mute' }}</button>
        <a class="btn btn-secondary btn-sm" [routerLink]="['/talk', call.room(), 'call']">Back to the call</a>
        <button type="button" class="btn btn-danger btn-sm" (click)="call.leave()">Leave</button>
      </aside>
    }
    @if (call.incoming(); as c) {
      <app-dialog heading="Incoming call" (closed)="call.ignore(c)">
        <div class="from">
          <span class="face" aria-hidden="true">{{ initials(c.by.name) }}</span>
          <!-- It gets the focus: whoever is typing at this moment must not answer with the next key -->
          <div tabindex="-1" autofocus><strong>{{ c.by.name }}</strong><br />{{ name(c.room) === c.by.name ? 'Calls you' : 'Call in ' + name(c.room) }}</div>
        </div>
        <p>Your camera stays off until you turn it on.{{ call.room() ? ' You leave the call that you are in.' : '' }}</p>
        <div class="answers">
          <button type="button" class="btn btn-primary" (click)="answer(c.room)"><dainas-icon name="phone" [size]="18" /> Answer</button>
          <button type="button" class="btn btn-danger" (click)="call.decline(c)"><dainas-icon name="phoneoff" [size]="18" /> Decline</button>
          <button type="button" class="btn btn-secondary" (click)="reply(c)">Reply with a message</button>
        </div>
      </app-dialog>
    }
  `,
  styles: [`
    :host { display: contents; }
    /* Above the page and not over it: the field for the next message is at the bottom */
    aside { position: sticky; z-index: 30; top: 66px; display: flex; align-items: center; gap: 0.6rem; height: 3.5rem; padding: 0 0.75rem; border: 1px solid var(--dainas-border-control); border-radius: var(--dainas-radius-md); background: var(--dainas-bg-surface); box-shadow: var(--dainas-shadow-md); }
    aside .btn { flex-shrink: 0; }
    .name { flex: 1; min-width: 0; display: flex; flex-direction: column; font-weight: 600; }
    .name b, .name small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    small { font-weight: 400; color: var(--dainas-text-secondary); font-variant-numeric: tabular-nums; }
    .from { display: flex; align-items: center; gap: 1rem; }
    .from strong { font-size: 1.15rem; }
    .from > div { outline: 0; }
    .face { flex-shrink: 0; display: grid; place-items: center; width: 64px; height: 64px; border-radius: 50%; background: var(--dainas-bg-hover); color: var(--dainas-accent); font-weight: 700; }
    .answers { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 1rem; }
    @media (max-width: 700px) { aside { gap: 0.4rem; padding: 0 0.5rem; } aside > dainas-icon { display: none; } }
    @media (max-width: 480px) { aside { flex-wrap: wrap; align-content: center; gap: 0.25rem 0.4rem; height: 5.5rem; } .name { flex: 1 0 100%; flex-direction: row; gap: 0.5rem; align-items: baseline; } }
  `]
})
export class CallBarComponent {
  readonly call = inject(CallService);
  private readonly talk = inject(TalkService);
  private readonly router = inject(Router);
  readonly clock = clock;
  readonly initials = initials;
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)), { initialValue: this.router.url });
  readonly elsewhere = computed(() => this.url() !== `/talk/${this.call.room()}/call`);
  readonly silent = computed(() => this.call.muted() || !this.call.microphone());

  name(room: string): string {
    return this.talk.rooms()?.find((r) => r.id === room)?.name ?? this.call.calls()[room]?.by.name ?? 'Call';
  }
  async answer(room: string): Promise<void> {
    void this.call.start(room);
    await this.router.navigate(['/talk', room, 'call']);
  }
  async reply(c: NonNullable<ReturnType<typeof this.call.incoming>>): Promise<void> {
    void this.call.decline(c);
    await this.router.navigate(['/talk', c.room]);
  }
}
