import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { ACTIVITY_DAYS, ActivityEvent, ActivityList, ActivityType } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { byDay } from '../../core/days';
import { formatTime } from '../../core/format';
import { folderLink } from '../../core/places';
import { ZONE } from '../calendar/dates';

@Component({
  selector: 'app-activity',
  standalone: true,
  imports: [FormsModule, RouterLink],
  template: `
    <div class="page-stack activity">
      <div class="page-header"><div><h1>Activity</h1><p class="page-subtitle">What happened to the files that you can open.</p></div></div>
      <div class="filters">
        <div class="form-field"><label for="activity-type">Show</label>
          <select id="activity-type" class="form-input" [ngModel]="type()" (ngModelChange)="type.set($event)"><option value="">All activity</option><option value="added">Added</option><option value="changed">Changed</option><option value="shared">Shared</option></select></div>
        <div class="form-field"><label for="activity-person">By</label>
          <select id="activity-person" class="form-input" [ngModel]="person()" (ngModelChange)="person.set($event)"><option value="">Everyone</option>@for (p of list()?.people ?? []; track p.id) { <option [value]="p.id">{{ p.id === me() ? 'You' : p.displayName }}</option> }</select></div>
        <div class="form-field"><label for="activity-days">Period</label>
          <select id="activity-days" class="form-input" [ngModel]="days()" (ngModelChange)="days.set($event)"><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select></div>
      </div>
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button></div> }
      @else if (groups().length) {
        <div class="surface-card" [attr.aria-busy]="loading()">
          @for (g of groups(); track g.key) {
            <section [attr.aria-labelledby]="'day-' + g.key">
              <h2 [id]="'day-' + g.key">{{ g.label }}</h2>
              <ul>
                @for (e of g.items; track $index) {
                  <li>
                    <span class="avatar" aria-hidden="true">{{ initials(e.who?.displayName) }}</span>
                    <span class="text">{{ name(e) }} {{ verb(e) }}
                      @if (e.files > 1) { {{ e.files }} files in <a [routerLink]="folderLink(e.item, e.item.parentId)">{{ folder(e) }}</a> }
                      @else { <a [routerLink]="['/item', e.item.id]">{{ e.item.name }}</a>{{ rest(e) }} }
                    </span>
                    <time [attr.datetime]="e.at">{{ time(e.at) }}</time>
                  </li>
                }
              </ul>
            </section>
          }
        </div>
        @if (list()!.incomplete) { <p class="page-subtitle">There is more than can be shown here. Choose a shorter period, or one person.</p> }
      } @else { <p class="surface-card" role="status">{{ !list() ? 'Loading…' : 'Nothing happened in this time.' }}</p> }
      <p class="page-subtitle">This is worked out from the versions of your files. Versions are kept for a limited time, so older changes disappear here too.</p>
    </div>
  `,
  styles: [`
    h1 { margin: 0; }
    .activity { max-width: 900px; margin-left: 0; }
    .filters { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 220px)); gap: 0.75rem; }
    section + section { margin-top: 1rem; padding-top: 1rem; border-top: 1px solid var(--dainas-border-subtle); }
    h2 { margin: 0 0 0.25rem; font-size: 1rem; }
    ul { list-style: none; margin: 0; padding: 0; }
    li { display: flex; align-items: center; gap: 0.75rem; min-height: 46px; padding: 0.3rem 0; }
    .avatar { display: inline-flex; flex: 0 0 32px; align-items: center; justify-content: center; height: 32px; border-radius: 999px; background: var(--dainas-accent-tint); color: var(--dainas-accent); font-size: 0.75rem; font-weight: 600; }
    .text { flex: 1; min-width: 0; overflow-wrap: anywhere; font-size: 0.925rem; }
    a { color: var(--dainas-text-primary); font-weight: 600; }
    time { color: var(--dainas-text-secondary); font-family: var(--dainas-font-mono, monospace); font-size: 0.8rem; white-space: nowrap; }
  `]
})
export class ActivityComponent {
  private readonly state = inject(CloudStateService);
  readonly type = signal<ActivityType | ''>('');
  readonly person = signal('');
  readonly days = signal<(typeof ACTIVITY_DAYS)[number]>('7');
  readonly list = signal<ActivityList | null>(null);
  readonly loading = signal(false);
  readonly error = signal<string | null>(null);
  readonly me = computed(() => this.state.user()?.id);
  readonly groups = computed(() => byDay(this.list()?.items ?? []));
  readonly folderLink = folderLink;
  private request = 0;

  constructor() {
    effect(() => {
      this.type();
      this.person();
      this.days();
      untracked(() => void this.load());
    });
  }
  async load(): Promise<void> {
    const request = (this.request += 1);
    this.loading.set(true);
    try {
      const list = await this.state.client.listActivity({ zone: ZONE, days: this.days(), ...(this.type() ? { type: this.type() as ActivityType } : {}), ...(this.person() ? { person: this.person() } : {}) });
      if (request !== this.request) return;
      this.list.set(list);
      this.error.set(null);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    } finally {
      if (request === this.request) this.loading.set(false);
    }
  }

  initials(name = '?'): string {
    const words = name.split(/\s+/).filter(Boolean);
    return ([...(words[0] ?? '?')][0]! + (words.length > 1 ? [...words.at(-1)!][0]! : '')).toUpperCase();
  }
  name(e: ActivityEvent): string {
    return e.who ? (e.who.id === this.me() ? 'You' : e.who.displayName) : 'Somebody';
  }
  verb(e: ActivityEvent): string {
    return e.what === 'shared' && e.to?.kind === 'link' ? 'made a public link to' : e.what;
  }
  rest(e: ActivityEvent): string {
    if (e.what === 'shared') return e.to === null ? ' with you' : e.to && e.to.kind !== 'link' ? ` with ${e.to.name}` : '';
    const folder = e.item.folders.at(-1)?.name;
    return e.what === 'added' && folder ? ` to ${folder}` : '';
  }
  folder(e: ActivityEvent): string {
    return e.item.folders.at(-1)?.name ?? (!e.item.space ? 'Shared' : e.item.space.kind === 'personal' ? 'My files' : e.item.space.name);
  }
  time(iso: string): string {
    return formatTime(new Date(iso));
  }
}
