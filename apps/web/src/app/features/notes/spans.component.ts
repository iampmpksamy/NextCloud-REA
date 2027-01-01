import { Component, input } from '@angular/core';
import type { Span } from '../../core/markdown';

/** A piece of a note, with what is bold or a link. */
@Component({
  selector: 'app-spans',
  standalone: true,
  template: `@for (s of spans(); track $index) {@if (s.href) {<a [href]="s.href" target="_blank" rel="noopener noreferrer" [class.b]="s.bold" [class.i]="s.italic" [class.s]="s.struck">{{ s.text }}</a>} @else if (s.code) {<code>{{ s.text }}</code>} @else if (s.bold) {<strong [class.i]="s.italic" [class.s]="s.struck">{{ s.text }}</strong>} @else if (s.italic) {<em [class.s]="s.struck">{{ s.text }}</em>} @else if (s.struck) {<s>{{ s.text }}</s>} @else {<span>{{ s.text }}</span>}}`,
  styles: [`
    :host { white-space: pre-wrap; }
    a { color: var(--dainas-accent); }
    code { padding: 0.1em 0.3em; border-radius: 4px; background: var(--dainas-bg-subtle); font-size: 0.9em; }
    .b { font-weight: 700; }
    .i { font-style: italic; }
    .s { text-decoration: line-through; }
  `]
})
export class SpansComponent {
  readonly spans = input.required<Span[]>();
}
