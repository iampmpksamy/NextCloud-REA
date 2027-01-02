import { Component, ElementRef, inject, input, model, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { TalkSomebody } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

/** Chooses people of this server by name. */
@Component({
  selector: 'app-people-picker',
  standalone: true,
  imports: [FormsModule, DainasIconComponent],
  template: `
    <div class="form-field">
      <label for="people-words">Person</label>
      <input #field id="people-words" name="words" type="search" class="form-input" maxlength="100" autocomplete="off" autofocus placeholder="Name" aria-describedby="people-said" [(ngModel)]="words" (ngModelChange)="soon()" (keydown.enter)="$event.preventDefault()" />
    </div>
    @if (found().length) {
      <ul class="found" aria-label="Found">
        @for (p of found(); track p.id) { <li><button type="button" (click)="choose(p)"><dainas-icon name="plus" [size]="16" /><span>{{ p.name }}</span><small>{{ p.detail }}</small></button></li> }
      </ul>
    }
    <p class="said" id="people-said" role="status">{{ said() }}</p>
    @if (chosen().length) {
      <ul class="chosen" aria-label="Chosen">
        @for (p of chosen(); track p.id) { <li>{{ p.name }} <button type="button" [attr.aria-label]="'Without ' + p.name" (click)="drop(p)"><dainas-icon name="close" [size]="14" /></button></li> }
      </ul>
    }
  `,
  styles: [`
    ul { list-style: none; margin: 0.4rem 0; padding: 0; }
    .found { max-height: 30vh; overflow-y: auto; border: 1px solid var(--dainas-border-subtle); border-radius: var(--dainas-radius-sm); }
    .found button { display: flex; align-items: center; gap: 0.6rem; width: 100%; min-height: 44px; padding: 0 0.8rem; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; }
    .found button:hover { background: var(--dainas-bg-hover); }
    .found span { min-width: 0; overflow-wrap: anywhere; }
    .found small, .said { color: var(--dainas-text-secondary); }
    .said { margin: 0.3rem 0; min-height: 1.3em; font-size: 0.85rem; }
    .chosen { display: flex; flex-wrap: wrap; gap: 0.4rem; }
    .chosen li { display: inline-flex; align-items: center; gap: 0.3rem; padding: 0.15rem 0.3rem 0.15rem 0.7rem; border-radius: 999px; background: var(--dainas-bg-hover); font-size: 0.875rem; overflow-wrap: anywhere; }
    .chosen button { display: grid; place-items: center; width: 24px; height: 24px; border: 0; border-radius: 50%; background: none; color: var(--dainas-text-secondary); cursor: pointer; }
  `]
})
export class PeoplePickerComponent {
  private readonly state = inject(CloudStateService);
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  readonly chosen = model.required<TalkSomebody[]>();
  /** They are there already */
  readonly without = input<string[]>([]);
  readonly found = signal<Array<TalkSomebody & { detail: string }>>([]);
  readonly said = signal('Type at least two letters.');
  words = '';
  private asked = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  soon(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.find(), 200);
  }
  private async find(): Promise<void> {
    const asked = (this.asked += 1);
    const words = this.words.trim();
    if (words.length < 2) {
      this.found.set([]);
      return this.said.set('Type at least two letters.');
    }
    try {
      const all = (await this.state.client.findSharees(words)).filter((s) => s.kind === 'person');
      if (asked !== this.asked) return;
      const left = all.filter((p) => !this.without().includes(p.id) && !this.chosen().some((c) => c.id === p.id));
      this.found.set(left);
      this.said.set(left.length ? (left.length === 1 ? '1 person' : `${left.length} people`) : all.length ? 'Already there.' : 'Nobody with this name.');
    } catch (err) {
      if (asked !== this.asked) return;
      this.found.set([]);
      this.said.set(this.state.errorText(err));
    }
  }
  choose(p: TalkSomebody): void {
    this.chosen.update((all) => [...all, { id: p.id, name: p.name }]);
    this.asked += 1;
    this.words = '';
    this.found.set([]);
    this.said.set(`${p.name} is chosen.`);
    this.field().nativeElement.focus();
  }
  drop(p: TalkSomebody): void {
    this.chosen.update((all) => all.filter((c) => c.id !== p.id));
    this.said.set(`Without ${p.name}.`);
    this.field().nativeElement.focus();
  }
}
