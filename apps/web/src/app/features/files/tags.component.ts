import { Component, input } from '@angular/core';
import type { TagRef } from '@dainas/shared-types';

/** The tags of one item, as words. */
@Component({
  selector: 'app-tags',
  standalone: true,
  template: `
    @for (t of shown(); track t.id) { <span class="tag"><span class="sr-only">Tag </span>{{ t.name }}</span> }
    @if (tags().length > most()) { <span class="tag" [title]="rest()">+{{ tags().length - most() }}<span class="sr-only"> more tags: {{ rest() }}</span></span> }
  `,
  styles: [':host { display: flex; flex-wrap: wrap; gap: 0.3rem; min-width: 0; } :host(.one-line) { flex-wrap: nowrap; overflow: hidden; }']
})
export class TagsComponent {
  readonly tags = input.required<TagRef[]>();
  readonly most = input(100);
  readonly shown = () => this.tags().slice(0, this.most());
  readonly rest = () => this.tags().slice(this.most()).map((t) => t.name).join(', ');
}
