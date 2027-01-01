import { Component, DestroyRef, ElementRef, afterNextRender, inject, input, output, viewChild } from '@angular/core';

/** A modal box. The browser keeps the focus inside, closes it with Escape and returns the focus. */
@Component({
  selector: 'app-dialog',
  standalone: true,
  template: `
    <dialog #box class="dialog" [class.wide]="wide()" [attr.aria-label]="heading()" (cancel)="onCancel($event)" (close)="onClose()">
      <h2>{{ heading() }}</h2>
      <ng-content />
    </dialog>
  `
})
export class DialogComponent {
  readonly heading = input.required<string>();
  readonly wide = input(false);
  /** While something runs whose result has to be told. */
  readonly locked = input(false);
  readonly closed = output<void>();
  private readonly box = viewChild.required<ElementRef<HTMLDialogElement>>('box');

  constructor() {
    const before = document.activeElement;
    afterNextRender(() => this.box().nativeElement.showModal());
    // Closed by the page and not by the browser: then nobody has given the focus back
    inject(DestroyRef).onDestroy(() =>
      setTimeout(() => {
        if (document.activeElement === document.body && before instanceof HTMLElement && before.isConnected) before.focus();
      })
    );
  }

  /** Not written into the template: Angular takes a result of `false` there for "do not close". */
  onCancel(event: Event): void {
    if (this.locked()) event.preventDefault();
  }

  onClose(): void {
    // Browsers close it after a second Escape, whatever the page says
    if (this.locked()) this.box().nativeElement.showModal();
    else this.closed.emit();
  }
}
