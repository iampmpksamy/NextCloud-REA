import { Component, ElementRef, afterNextRender, input, output, viewChild } from '@angular/core';

/** A modal box. The browser keeps the focus inside, closes it with Escape and returns the focus. */
@Component({
  selector: 'app-dialog',
  standalone: true,
  template: `
    <dialog #box class="dialog" [attr.aria-label]="heading()" (close)="closed.emit()">
      <h2>{{ heading() }}</h2>
      <ng-content />
    </dialog>
  `
})
export class DialogComponent {
  readonly heading = input.required<string>();
  readonly closed = output<void>();
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');

  constructor() {
    afterNextRender(() => this.box().nativeElement.showModal());
  }
}
