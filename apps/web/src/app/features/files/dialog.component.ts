import { Component, DestroyRef, ElementRef, afterNextRender, inject, input, output, signal, viewChild } from '@angular/core';
import { MailSendingComponent } from '../mail/mail-sending.component';

/** A modal box. The browser keeps the focus inside, closes it with Escape and returns the focus. */
@Component({
  selector: 'app-dialog',
  standalone: true,
  imports: [MailSendingComponent],
  template: `
    <dialog #box class="dialog" [class.wide]="wide()" [attr.aria-label]="heading()" (cancel)="onCancel($event)" (close)="onClose()">
      <h2>{{ heading() }}</h2>
      <ng-content />
      @if (asking()) {
        <div class="alert-banner" data-tone="warning" role="alert">
          <span>What you changed here is not saved.</span>
          <button type="button" class="btn btn-secondary btn-sm" (click)="asking.set(false)">Keep editing</button>
          <button type="button" class="btn btn-secondary btn-sm" (click)="closed.emit()">Close without saving</button>
        </div>
      }
      <app-mail-sending [inDialog]="true" />
    </dialog>
  `
})
export class DialogComponent {
  readonly heading = input.required<string>();
  readonly wide = input(false);
  /** While something runs whose result has to be told. */
  readonly locked = input(false);
  /** True if something was typed that closing would throw away: then Escape asks first. */
  readonly unsaved = input<() => boolean>(() => false);
  readonly asking = signal(false);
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
    else if (this.mustAsk()) {
      event.preventDefault();
      this.ask();
    }
  }

  onClose(): void {
    // Browsers close it after a second Escape, whatever the page says
    if (this.locked()) this.box().nativeElement.showModal();
    else if (this.mustAsk()) {
      this.box().nativeElement.showModal();
      this.ask();
    } else this.closed.emit();
  }

  /** A second Escape is an answer. */
  private mustAsk(): boolean {
    return !this.asking() && this.unsaved()();
  }
  private ask(): void {
    this.asking.set(true);
    setTimeout(() => this.box().nativeElement.querySelector(':scope > .alert-banner')?.scrollIntoView({ block: 'nearest' }));
  }
}
