import { Component, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import type { TalkEntry, TalkSomebody } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { filter, map } from 'rxjs';
import { CloudStateService } from '../../core/cloud-state.service';
import { dayName } from '../../core/days';
import { formatTime } from '../../core/format';
import { DialogComponent } from '../files/dialog.component';
import { PeoplePickerComponent } from './people-picker.component';
import { TalkService } from './talk.service';
import { initials, inWords } from './words';

/** All conversations, and beside them the one that is open. */
@Component({
  selector: 'app-talk',
  standalone: true,
  imports: [FormsModule, RouterLink, RouterLinkActive, RouterOutlet, DainasIconComponent, DialogComponent, PeoplePickerComponent],
  template: `
    <div class="talk" [class.inside]="inside()">
      <section class="side" aria-labelledby="talk-heading">
        <header>
          <h1 id="talk-heading">Talk</h1>
          <button type="button" class="btn btn-secondary btn-sm" (click)="begin()"><dainas-icon name="plus" [size]="18" /> New</button>
        </header>
        @if (talk.error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ talk.error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="talk.load()">Try again</button></div> }
        <nav aria-label="Conversations">
          @if (!talk.error() && !talk.rooms()?.length) { <p class="none" role="status">{{ talk.rooms() ? 'No conversations yet. Choose New to write to somebody.' : 'Loading…' }}</p> }
          <ul>
            @for (r of talk.rooms(); track r.id) {
              <li>
                <a [routerLink]="['/talk', r.id]" routerLinkActive="active" ariaCurrentWhenActive="page">
                  <span class="face" [class.online]="r.online" aria-hidden="true">{{ initials(r.name) }}</span>
                  <span class="what">
                    <span class="line"><strong>{{ r.name }}</strong>@if (r.last) { <small>{{ when(r.last.at) }}</small> }</span>
                    <span class="line"><span class="last">{{ last(r) }}</span>@if (r.unread) { <b>{{ r.unread > 99 ? '99+' : r.unread }} new</b> }</span>
                  </span>
                  @if (r.online) { <span class="hidden">online</span> }
                </a>
              </li>
            }
          </ul>
        </nav>
      </section>
      <div class="room">
        <router-outlet />
        @if (!inside()) { <p class="nobody">Choose a conversation.</p> }
      </div>
    </div>
    @if (open()) {
      <app-dialog heading="New conversation" [locked]="busy()" [unsaved]="unsaved" (closed)="open.set(false)">
        <form (ngSubmit)="start()">
          <app-people-picker [(chosen)]="people" />
          @if (people().length > 1) {
            <div class="form-field">
              <label for="group-name">Name of the group</label>
              <input id="group-name" name="name" type="text" class="form-input" maxlength="100" autocomplete="off" required [(ngModel)]="name" />
            </div>
          }
          @if (wrong()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ wrong() }}</span></div> }
          <div class="dialog-actions">
            <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="open.set(false)">Cancel</button>
            <button type="submit" class="btn btn-primary" [disabled]="busy() || !people().length">{{ people().length > 1 ? 'Make group' : 'Start' }}</button>
          </div>
        </form>
      </app-dialog>
    }
  `,
  styles: [`
    .talk { display: grid; grid-template-columns: minmax(240px, 320px) minmax(0, 1fr); height: calc(100dvh - 58px - 3.5rem - var(--dainas-call-bar, 0px)); min-height: 420px; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-lg); background: var(--dainas-bg-surface); overflow: hidden; }
    .side { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--dainas-border-subtle); }
    header { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.9rem 1rem; }
    h1 { margin: 0; font-size: 1.25rem; }
    nav { flex: 1; overflow-y: auto; }
    ul { list-style: none; margin: 0; padding: 0; }
    a { display: flex; align-items: center; gap: 0.75rem; min-height: 68px; padding: 0.5rem 1rem; color: var(--dainas-text-primary); text-decoration: none; }
    a:hover { background: var(--dainas-bg-hover); }
    a.active { background: var(--dainas-accent-tint); }
    a:focus-visible { outline-offset: -3px; }
    .face { position: relative; flex-shrink: 0; display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; background: var(--dainas-bg-hover); color: var(--dainas-accent); font-size: 0.8rem; font-weight: 700; }
    .online::after { content: ''; position: absolute; right: 0; bottom: 0; width: 11px; height: 11px; border: 2px solid var(--dainas-bg-surface); border-radius: 50%; background: var(--dainas-success); }
    .what { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.2rem; }
    .line { display: flex; align-items: baseline; gap: 0.5rem; }
    strong, .last { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    strong { font-weight: 600; }
    small, .last { color: var(--dainas-text-secondary); font-size: 0.82rem; }
    b { flex-shrink: 0; color: var(--dainas-accent); font-size: 0.8rem; }
    .none { padding: 0.5rem 1rem; color: var(--dainas-text-secondary); }
    .room { display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--dainas-bg-canvas); }
    .nobody { margin: auto; color: var(--dainas-text-secondary); }
    .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    @media (max-width: 860px) {
      .talk { grid-template-columns: minmax(0, 1fr); height: calc(100dvh - 58px - 2.75rem - var(--dainas-call-bar, 0px)); }
      .inside .side, .talk:not(.inside) .room { display: none; }
      .side { border-right: 0; }
    }
  `]
})
export class TalkComponent {
  readonly talk = inject(TalkService);
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map((e) => e.urlAfterRedirects)), { initialValue: this.router.url });
  readonly inside = computed(() => /^\/talk\/./.test(this.url()));
  readonly open = signal(false);
  readonly busy = signal(false);
  readonly wrong = signal<string | null>(null);
  readonly people = signal<TalkSomebody[]>([]);
  name = '';
  readonly initials = initials;
  readonly unsaved = (): boolean => this.people().length > 1 || this.name.trim() !== '';

  constructor() {
    void this.talk.load();
  }
  when(at: string): string {
    const d = new Date(at);
    const day = dayName(d);
    return day === 'Today' ? formatTime(d) : day;
  }
  last(r: TalkEntry): string {
    if (!r.last) return 'Nothing written yet';
    return inWords(r.last, this.state.user()!.id, r.group);
  }
  begin(): void {
    this.people.set([]);
    this.name = '';
    this.wrong.set(null);
    this.open.set(true);
  }
  async start(): Promise<void> {
    const people = this.people();
    if (this.busy() || !people.length) return;
    this.busy.set(true);
    this.wrong.set(null);
    try {
      const { id } = await this.state.client.openTalkRoom(people.length > 1 ? { name: this.name, people: people.map((p) => p.id) } : { person: people[0]!.id });
      void this.talk.load(true);
      this.open.set(false);
      await this.router.navigate(['/talk', id]);
    } catch (err) {
      this.wrong.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
