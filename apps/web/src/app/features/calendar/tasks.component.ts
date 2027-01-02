import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CloudApiError } from '@dainas/cloud-sdk';
import { type Collection, PRIORITIES, type Task, type TaskPriority } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatDate, formatTime, formatWhen } from '../../core/format';
import { DialogComponent } from '../files/dialog.component';
import { clockOf, dateOf, keyOf, monday, plusDays, ZONE } from './dates';

const DAY = 86_400_000;

/** What has to be done. The same entries as in every CalDAV app. */
@Component({
  selector: 'app-tasks',
  standalone: true,
  imports: [FormsModule, DainasIconComponent, DialogComponent],
  template: `
    <div class="page-stack tasks">
      <div class="page-header">
        <h1>Tasks</h1>
        <div class="tools">
          <div class="segment" role="group" aria-label="Whose tasks">
            <button type="button" [attr.aria-pressed]="!team()" (click)="team.set(false)">My tasks</button>
            <button type="button" [attr.aria-pressed]="team()" (click)="team.set(true)">Team</button>
          </div>
          <button type="button" class="btn btn-primary" [disabled]="!lists().length" (click)="begin(null)"><dainas-icon name="plus" [size]="18" /> Add task</button>
        </div>
      </div>
      <div aria-live="polite">
        @if (done(); as d) { <div class="alert-banner" data-tone="success"><span>“{{ d.title }}” is done.{{ d.repeats ? ' It moved to its next date.' : '' }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="undo(d)">Undo</button></div> }
      </div>
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span><button type="button" class="btn btn-secondary btn-sm" (click)="load()">Try again</button></div> }
      @if (incomplete()) { <div class="alert-banner" data-tone="warning"><span>There are more tasks than can be shown here.</span></div> }
      @for (g of groups(); track g.label) {
        <section class="surface-card">
          <h2 [id]="'group-' + $index">{{ g.label }}</h2>
          <ul [attr.aria-labelledby]="'group-' + $index">
            @for (t of g.tasks; track t.id) {
              <li [class.done]="t.doneAt">
                <input type="checkbox" [id]="'box-' + t.id" [checked]="t.doneAt !== null" [disabled]="working() === t.id" [attr.aria-label]="'Done: ' + t.title" (change)="tick(t, $event)" />
                <button type="button" class="open" (click)="begin(t)">{{ t.title || 'No title' }}@if (t.repeats) { <dainas-icon name="repeat" [size]="14" /><span class="hidden"> repeats</span> }</button>
                @if (t.priority === 'high' && !t.doneAt) { <span class="tag">Important</span> }
                @if (nameOf(t); as n) { <span class="tag">{{ n }}</span> }
                <span class="when" [class.late]="late(t)">{{ when(t) }}</span>
              </li>
            }
          </ul>
        </section>
      } @empty {
        @if (!error()) { <p class="surface-card" role="status">{{ !tasks() ? 'Loading…' : team() ? (lists().length ? 'Nothing to do for your teams.' : 'Here are the tasks of your workspaces. You have no workspace with a calendar yet.') : 'Nothing to do. Add a task, or write one in any app that is connected.' }}</p> }
      }
    </div>
    @if (dialog(); as d) {
      <app-dialog [heading]="removing() ? 'Delete task' : d === 'new' ? 'New task' : 'Edit task'" [locked]="busy()" [unsaved]="unsaved" (closed)="dialog.set(null)">
        <form (ngSubmit)="removing() ? remove() : save()">
          @if (removing()) {
            <p>“{{ title }}” will be gone in every app that shows it. This cannot be undone.</p>
          } @else {
            <div class="form-field">
              <label for="task-title">What has to be done?</label>
              <input id="task-title" name="title" type="text" class="form-input" maxlength="500" autocomplete="off" autofocus required [(ngModel)]="title" />
            </div>
            <div class="field-pair">
              <div class="form-field">
                <label for="task-date">Date</label>
                <input id="task-date" name="date" type="date" class="form-input" [(ngModel)]="date" />
              </div>
              <div class="form-field">
                <label for="task-time">Time, if it matters</label>
                <input id="task-time" name="time" type="time" class="form-input" [disabled]="!date" [(ngModel)]="time" />
              </div>
              <div class="form-field">
                <label for="task-priority">Priority</label>
                <select id="task-priority" name="priority" class="form-input" [(ngModel)]="priority">@for (p of priorities; track p) { <option [value]="p">{{ p[0]!.toUpperCase() + p.slice(1) }}</option> }</select>
              </div>
              <div class="form-field">
                <label for="task-list">Calendar</label>
                <select id="task-list" name="list" class="form-input" [(ngModel)]="calendarId">@for (c of calendars(); track c.id) { <option [value]="c.id">{{ c.name }}{{ c.space.kind === 'personal' ? '' : ' (' + c.space.name + ')' }}</option> }</select>
              </div>
            </div>
            <div class="form-field">
              <label for="task-notes">Notes</label>
              <textarea id="task-notes" name="notes" class="form-input" rows="3" maxlength="20000" [(ngModel)]="notes"></textarea>
            </div>
          }
          @if (meanwhile()) {
            <div class="alert-banner" data-tone="warning" role="alert">
              <span>Somebody changed this task in the meantime. Nothing of yours is stored yet. The new state takes the place of what you typed.</span>
              <button type="button" class="btn btn-secondary btn-sm" (click)="again()">Show the new state</button>
              @if (!removing()) { <button type="button" class="btn btn-secondary btn-sm" (click)="insist()">Save mine instead</button> }
            </div>
          } @else if (wrong()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ wrong() }}</span></div> }
          <div class="dialog-actions">
            @if (removing()) {
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="removing.set(false)">Back</button>
              <button type="submit" class="btn btn-danger" [disabled]="busy()">Delete</button>
            } @else {
              @if (d !== 'new') { <button type="button" class="btn delete" [disabled]="busy()" (click)="wrong.set(null); removing.set(true)">Delete</button> }
              <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="dialog.set(null)">Cancel</button>
              <button type="submit" class="btn btn-primary" [disabled]="busy()">{{ d === 'new' ? 'Add' : 'Save' }}</button>
            }
          </div>
        </form>
      </app-dialog>
    }
  `,
  styles: [`
    .tasks { max-width: 880px; margin-left: 0; }
    .tools { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    section { padding: 1rem; }
    h2 { margin: 0 0 0.4rem; font-size: 1rem; }
    ul { list-style: none; margin: 0; padding: 0; }
    li { display: flex; flex-wrap: wrap; align-items: center; gap: 0.3rem 0.75rem; min-height: 44px; }
    li input { width: 20px; height: 20px; flex-shrink: 0; accent-color: var(--dainas-accent); }
    .open { flex: 1 1 10rem; min-width: 0; min-height: 32px; padding: 0.2rem 0; border: 0; background: none; color: var(--dainas-text-primary); font: inherit; font-size: 0.925rem; text-align: left; overflow-wrap: anywhere; cursor: pointer; }
    .open:hover { text-decoration: underline; }
    .open dainas-icon { vertical-align: -2px; color: var(--dainas-text-muted); }
    .done .open { color: var(--dainas-text-muted); }
    .when { font-size: 0.875rem; color: var(--dainas-text-secondary); }
    .late { color: var(--dainas-danger); }
    .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    .delete { margin-right: auto; background: none; color: var(--dainas-danger); }
    textarea { resize: vertical; }
  `]
})
export class TasksComponent {
  private readonly state = inject(CloudStateService);
  readonly priorities = PRIORITIES;
  readonly tasks = signal<Task[] | null>(null);
  readonly calendars = signal<Collection[]>([]);
  readonly team = signal(false);
  readonly error = signal<string | null>(null);
  readonly incomplete = signal(false);
  readonly working = signal<string | null>(null);
  readonly done = signal<(Task & { next: Task }) | null>(null);
  readonly dialog = signal<'new' | Task | null>(null);
  readonly removing = signal(false);
  readonly busy = signal(false);
  readonly wrong = signal<string | null>(null);
  readonly meanwhile = signal(false);
  private request = 0;
  private before = '';
  readonly unsaved = (): boolean => !this.removing() && this.before !== this.typed();
  title = '';
  date = '';
  time = '';
  priority: TaskPriority = 'normal';
  calendarId = '';
  notes = '';

  readonly lists = computed(() => this.calendars().filter((c) => (c.space.kind !== 'personal') === this.team()));
  readonly groups = computed(() => {
    const ids = new Set(this.lists().map((c) => c.id));
    const mine = (this.tasks() ?? []).filter((t) => ids.has(t.calendarId));
    const today = keyOf(new Date());
    const sunday = plusDays(monday(today), 6);
    const rank = (t: Task) => PRIORITIES.indexOf(t.priority);
    const open = mine.filter((t) => !t.doneAt).sort((a, b) => (a.dueLocal ?? '9').localeCompare(b.dueLocal ?? '9') || rank(a) - rank(b) || a.title.localeCompare(b.title));
    const day = (t: Task) => t.dueLocal?.slice(0, 10);
    return [
      { label: 'Today', tasks: open.filter((t) => t.dueLocal && day(t)! <= today) },
      { label: 'This week', tasks: open.filter((t) => t.dueLocal && day(t)! > today && day(t)! <= sunday) },
      { label: 'Later', tasks: open.filter((t) => t.dueLocal && day(t)! > today && day(t)! > sunday) },
      { label: 'No date', tasks: open.filter((t) => !t.dueLocal) },
      { label: 'Done today', tasks: mine.filter((t) => t.doneAt && keyOf(new Date(t.doneAt)) === today).sort((a, b) => b.doneAt!.localeCompare(a.doneAt!)) }
    ].filter((g) => g.tasks.length);
  });

  constructor() {
    void this.load();
    // Done on a phone in the meantime, for example
    const look = () => void (document.visibilityState === 'visible' && !this.busy() && !this.working() && this.load());
    document.addEventListener('visibilitychange', look);
    inject(DestroyRef).onDestroy(() => document.removeEventListener('visibilitychange', look));
  }

  async load(): Promise<void> {
    const request = (this.request += 1);
    try {
      const [calendars, tasks] = await Promise.all([this.state.client.listCollections('calendars'), this.state.client.listTasks(ZONE)]);
      if (request !== this.request) return;
      this.calendars.set(calendars);
      this.tasks.set(tasks.items);
      this.incomplete.set(tasks.incomplete);
      this.error.set(null);
    } catch (err) {
      if (request === this.request) this.error.set(this.state.errorText(err));
    }
  }

  /** The list it belongs to, where that is not plain. */
  nameOf(t: Task): string | null {
    const c = this.calendars().find((x) => x.id === t.calendarId);
    return !c || this.lists().length < 2 ? null : c.space.kind === 'personal' ? c.name : c.space.name;
  }
  private daysLate(t: Task): number {
    return t.dueLocal ? Math.round((dateOf(keyOf(new Date())).getTime() - dateOf(t.dueLocal).getTime()) / DAY) : 0;
  }
  late(t: Task): boolean {
    return !t.doneAt && t.dueLocal !== null && (this.daysLate(t) > 0 || (t.dueLocal.length > 10 && t.dueLocal < clockOf(new Date())));
  }
  when(t: Task): string {
    if (t.doneAt) return formatTime(new Date(t.doneAt));
    if (!t.dueLocal) return '';
    const days = this.daysLate(t);
    if (days > 0) return days === 1 ? '1 day late' : `${days} days late`;
    const time = t.due && t.due.length > 10 ? formatTime(new Date(t.due)) : '';
    if (days === 0) return time || 'Today';
    const date = dateOf(t.dueLocal);
    return `${days > -7 ? formatDate(date, { weekday: 'short' }) : formatWhen(date.toISOString())}${time ? ` ${time}` : ''}`;
  }

  async tick(t: Task, event: Event): Promise<void> {
    const box = event.target as HTMLInputElement;
    const done = box.checked;
    const boxes = [...document.querySelectorAll<HTMLInputElement>('.tasks li input')];
    const at = boxes.indexOf(box);
    const beside = boxes[at + 1]?.id ?? boxes[at - 1]?.id;
    this.working.set(t.id);
    this.error.set(null);
    this.done.set(null);
    try {
      const next = await this.state.client.changeTask(t.id, { done, timeZone: ZONE, version: t.version });
      this.put(next);
      if (done) this.done.set({ ...t, next });
      // It went to another list, and the keys go on with the next one
      this.focus(done && next.doneAt && beside ? beside : box.id);
    } catch (err) {
      box.checked = !done;
      this.error.set(this.state.errorText(err));
      if (err instanceof CloudApiError && err.code === 'CHANGED_MEANWHILE') this.tasks.set((await this.state.client.listTasks(ZONE).catch(() => null))?.items ?? this.tasks());
    } finally {
      this.working.set(null);
      if (!done) box.checked = false;
    }
  }
  /** One that repeats is open again with its next date: then only the date goes back. */
  async undo(d: Task & { next: Task }): Promise<void> {
    this.done.set(null);
    try {
      this.put(await this.state.client.changeTask(d.id, { ...(d.next.doneAt ? { done: false } : { due: d.dueLocal }), timeZone: ZONE, version: d.next.version }));
      this.focus(`box-${d.id}`);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    }
  }
  private focus(id: string): void {
    setTimeout(() => {
      if (document.activeElement === document.body) document.getElementById(id)?.focus();
    });
  }
  private put(t: Task): void {
    this.request += 1; // A list that is still on its way is older
    this.tasks.update((all) => (all!.some((x) => x.id === t.id) ? all!.map((x) => (x.id === t.id ? t : x)) : [...all!, t]));
  }

  begin(t: Task | null): void {
    this.title = t?.title ?? '';
    this.date = t?.dueLocal?.slice(0, 10) ?? '';
    this.time = t?.dueLocal?.slice(11, 16) ?? '';
    this.priority = t?.priority ?? 'normal';
    this.calendarId = t?.calendarId ?? this.lists()[0]!.id;
    this.notes = t?.notes ?? '';
    this.removing.set(false);
    this.wrong.set(null);
    this.meanwhile.set(false);
    this.before = this.typed();
    this.dialog.set(t ?? 'new');
  }
  private typed(): string {
    return JSON.stringify([this.title, this.date, this.time, this.priority, this.calendarId, this.notes]);
  }
  /** As it is stored now. Null: it is gone, or the server cannot be asked. */
  private async newest(): Promise<Task | null> {
    const id = (this.dialog() as Task).id;
    await this.load();
    const t = this.error() ? null : this.tasks()!.find((x) => x.id === id);
    if (t) return t;
    this.meanwhile.set(false);
    this.wrong.set(this.error() ?? 'This task is not there any more.');
    return null;
  }
  async again(): Promise<void> {
    const t = await this.newest();
    if (t) this.begin(t);
  }
  /** Over what somebody else has stored, after a word about it. */
  async insist(): Promise<void> {
    const t = this.dialog() as Task;
    const now = await this.newest();
    if (!now) return;
    this.dialog.set({ ...t, version: now.version });
    await this.save();
  }
  save(): Promise<void> {
    const due = this.date ? (this.time ? `${this.date}T${this.time}` : this.date) : null;
    const fields = { title: this.title, notes: this.notes, priority: this.priority, calendarId: this.calendarId, timeZone: ZONE };
    const t = this.dialog() as 'new' | Task;
    return this.run(async () => {
      // A date that stays is not sent: it may be one in another time zone
      if (t === 'new') this.put(await this.state.client.createTask({ ...fields, due }));
      else this.put(await this.state.client.changeTask(t.id, { ...fields, ...(due === t.dueLocal ? {} : { due }), version: t.version }));
      this.team.set(this.calendars().find((c) => c.id === this.calendarId)?.space.kind !== 'personal');
    });
  }
  remove(): Promise<void> {
    const t = this.dialog() as Task;
    return this.run(async () => {
      await this.state.client.removeTask(t.id, t.version);
      this.tasks.update((all) => all!.filter((x) => x.id !== t.id));
      this.done.set(null);
    });
  }
  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.wrong.set(null);
    this.meanwhile.set(false);
    try {
      await action();
      this.dialog.set(null);
    } catch (err) {
      if (err instanceof CloudApiError && err.code === 'CHANGED_MEANWHILE') this.meanwhile.set(true);
      else this.wrong.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
