import { Component, DestroyRef, ElementRef, HostListener, inject, signal, viewChild } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import type { Notification } from '@dainas/shared-types';
import { DainasIconComponent, type IconName } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatWhen } from '../../core/format';

const ASK_EVERY = 60_000;
const ICONS: Record<Notification['kind'], IconName> = { share: 'share', workspace: 'users', backup: 'archive', lock: 'lock' };

/** The bell in the top bar, and the list beside the page. */
@Component({
  selector: 'app-notifications',
  standalone: true,
  imports: [RouterLink, DainasIconComponent],
  template: `
    <button type="button" class="bell" id="bell" aria-controls="notifications" [attr.aria-expanded]="open()" [attr.aria-label]="unread() ? 'Notifications, ' + unread() + ' unread' : 'Notifications'" title="Notifications" (click)="open() ? close() : show()">
      <dainas-icon name="bell" [size]="20" />
      @if (unread()) { <span class="count" aria-hidden="true">{{ unread() > 99 ? '99+' : unread() }}</span> }
    </button>
    @if (open()) {
      <section id="notifications" class="panel" role="dialog" aria-labelledby="notifications-title">
        <header>
          <h2 #heading id="notifications-title" tabindex="-1">Notifications</h2>
          <button type="button" class="icon-button" aria-label="Close notifications" (click)="close()"><dainas-icon name="close" [size]="18" /></button>
        </header>
        <div class="line">
          <span role="status">{{ items() ? (unread() ? unread() + ' unread' : 'Nothing unread') : '' }}</span>
          @if (unread()) { <button type="button" class="as-link" (click)="readAll()">Mark all read</button> }
        </div>
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span> <button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button></div>
        }
        @if (items(); as all) {
          <ul aria-label="Notifications">
            @for (n of all; track n.id) {
              <li [class.unread]="!n.read">
                <dainas-icon [name]="icons[n.kind]" [size]="20" />
                <div class="text">
                  <button type="button" class="as-link title" (click)="go(n)">{{ title(n) }}</button>
                  <small>{{ details(n) }} {{ when(n.createdAt) }}</small>
                  @if (!n.read) { <small class="new"><span class="dot" aria-hidden="true"></span> New</small> }
                </div>
                <button type="button" class="icon-button" [attr.aria-label]="'Remove: ' + title(n)" title="Remove" (click)="remove(n)"><dainas-icon name="close" [size]="16" /></button>
              </li>
            } @empty {
              <li class="none">There is nothing new.</li>
            }
          </ul>
        } @else if (!error()) {
          <p role="status">Loading…</p>
        }
        <a routerLink="/settings/notifications" (click)="open.set(false)">Notification settings</a>
      </section>
    }
  `,
  styles: [`
    .bell { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 36px; height: 36px; padding: 0; border: 0; border-radius: var(--dainas-radius-sm); background: none; color: var(--dainas-text-primary); cursor: pointer; }
    .bell:hover, .bell[aria-expanded='true'] { background: var(--dainas-bg-hover); }
    .count { position: absolute; top: 0; right: -2px; min-width: 17px; height: 17px; padding: 0 4px; border-radius: 999px; background: var(--dainas-accent); color: var(--dainas-text-on-accent); font-size: 0.68rem; font-weight: 700; line-height: 17px; text-align: center; }
    .panel { position: fixed; top: 58px; right: 0; bottom: 0; width: min(360px, 100vw); overflow-y: auto; display: flex; flex-direction: column; gap: 0.75rem; padding: 1rem; background: var(--dainas-bg-surface); border-left: 1px solid var(--dainas-border-strong); box-shadow: var(--dainas-shadow-md); white-space: normal; z-index: 44; }
    header, .line { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
    h2 { margin: 0; font-size: 1.05rem; }
    h2:focus { outline: none; }
    .line { color: var(--dainas-text-secondary); font-size: 0.85rem; min-height: 24px; }
    .as-link { border: 0; background: none; padding: 0; min-height: 24px; font: inherit; font-weight: 600; color: var(--dainas-accent); cursor: pointer; }
    ul { list-style: none; margin: 0; padding: 0; }
    li { display: flex; align-items: flex-start; gap: 0.7rem; padding: 0.7rem 0; border-bottom: 1px solid var(--dainas-border-subtle); }
    li > dainas-icon { color: var(--dainas-accent); margin-top: 0.15rem; }
    .text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 0.15rem; overflow-wrap: anywhere; }
    .title { color: var(--dainas-text-primary); font-weight: 500; text-align: left; }
    .title:hover { text-decoration: underline; }
    .unread .title { font-weight: 700; }
    small { color: var(--dainas-text-secondary); }
    .new { display: inline-flex; align-items: center; gap: 0.35rem; color: var(--dainas-accent); font-weight: 600; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dainas-accent); }
    .none { color: var(--dainas-text-secondary); border: 0; }
    a { color: var(--dainas-accent); font-weight: 600; font-size: 0.875rem; }
  `]
})
export class NotificationsComponent {
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  readonly open = signal(false);
  readonly items = signal<Notification[] | null>(null);
  readonly unread = signal(0);
  readonly error = signal<string | null>(null);
  readonly icons = ICONS;
  readonly when = formatWhen;
  private request = 0;
  private asked = 0;
  private loading = 0;

  constructor() {
    void this.ask();
    const timer = setInterval(() => void this.ask(), ASK_EVERY);
    const back = () => {
      if (!document.hidden && Date.now() - this.asked > ASK_EVERY / 2) void this.ask();
    };
    document.addEventListener('visibilitychange', back);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
      this.request += 1;
    });
  }

  title(n: Notification): string {
    if (n.kind === 'share') return `${n.by ?? 'Somebody'} shared ${n.item.name}`;
    if (n.kind === 'workspace') return `${n.by ?? 'An administrator'} added you to ${n.workspace.name}`;
    if (n.kind === 'lock') return `${n.by ?? 'Somebody'} ended your lock on ${n.item.name}`;
    return n.title;
  }

  details(n: Notification): string {
    if (n.kind === 'share') return `${n.rights === 'edit' ? 'You can edit.' : 'You can view.'}${n.through ? ` Through ${n.through}.` : ''}`;
    if (n.kind === 'workspace') return 'You see all its files.';
    if (n.kind === 'lock') return `“${n.reason}” Others can change the file now.`;
    return n.text;
  }

  /** In the background: an error is no reason to disturb anybody. */
  private async ask(): Promise<void> {
    if (this.loading || document.hidden || this.state.isOffline() || this.state.sessionEnded() || this.state.accountChanged()) return;
    this.asked = Date.now();
    const request = (this.request += 1);
    const list = await this.state.client.listNotifications(true).catch(() => null);
    if (!list || request !== this.request) return;
    this.items.set(list.items);
    this.unread.set(list.unread);
    this.error.set(null);
  }

  async load(): Promise<void> {
    const request = (this.request += 1);
    this.loading += 1;
    try {
      const list = await this.state.client.listNotifications();
      if (request !== this.request) return;
      this.items.set(list.items);
      this.unread.set(list.unread);
      this.error.set(null);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      this.loading -= 1;
    }
  }

  show(): void {
    this.open.set(true);
    void this.load();
    setTimeout(() => this.heading()?.nativeElement.focus());
  }

  close(): void {
    this.open.set(false);
    this.element.nativeElement.querySelector<HTMLElement>('.bell')?.focus();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.open() && !document.querySelector('dialog[open]')) this.close();
  }

  @HostListener('document:click', ['$event.target'])
  onClick(target: EventTarget | null): void {
    // What was clicked may be gone from the page by now
    if (this.open() && target instanceof Element && target.isConnected && !target.closest('app-notifications')) this.open.set(false);
  }

  private async change(work: () => Promise<void>): Promise<void> {
    try {
      await work();
      await this.load();
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }

  readAll(): Promise<void> {
    const newest = this.items()?.[0];
    if (!newest) return Promise.resolve();
    this.heading()?.nativeElement.focus(); // The button goes away
    return this.change(() => this.state.client.readNotifications({ until: newest.createdAt })); // Not what came since
  }

  remove(n: Notification): Promise<void> {
    this.heading()?.nativeElement.focus(); // The button goes away
    return this.change(() => this.state.client.removeNotification(n.id));
  }

  go(n: Notification): void {
    this.open.set(false);
    if (!n.read) void this.change(() => this.state.client.readNotifications({ ids: [n.id] }));
    if (n.kind === 'workspace') void this.router.navigate(['/w', n.workspace.id, 'files']);
    else if (n.kind === 'backup') void this.router.navigate(['/admin/backup']);
    else if (n.kind === 'lock') void this.router.navigate(['/search'], { queryParams: { q: n.item.name } });
    else if (n.item.kind === 'folder') void this.router.navigate(['/shared', n.item.id]);
    else void this.router.navigate(['/shared'], { queryParams: { view: 'with-me', item: n.shareId } });
  }
}
