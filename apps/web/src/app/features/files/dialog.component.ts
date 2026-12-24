import { Component, ElementRef, afterNextRender, input, output, viewChild } from '@angular/core';

/** A modal box. The browser keeps the focus inside, closes it with Escape and returns the focus. */
@Component({
  selector: 'app-dialog',
  standalone: true,
  template: `
    <dialog #box class="dialog" [attr.aria-label]="heading()" (cancel)="locked() && $event.preventDefault()" (close)="onClose()">
      <h2>{{ heading() }}</h2>
      <ng-content />
    </dialog>
  `
})
export class DialogComponent {
  readonly heading = input.required<string>();
  /** While something runs whose result has to be told. */
  readonly locked = input(false);
  readonly closed = output<void>();
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');

  constructor() {
    afterNextRender(() => this.box().nativeElement.showModal());
  }

  onClose(): void {
    // Browsers close it after a second Escape, whatever the page says
    if (this.locked()) this.box().nativeElement.showModal();
    else this.closed.emit();
  }
}
