import { Component, input, output, signal } from '@angular/core';
import { DialogComponent } from './dialog.component';

/** Asks before something that cannot be taken back. `work` says what went wrong, or null. */
@Component({
  selector: 'app-ask',
  standalone: true,
  imports: [DialogComponent],
  template: `
    <app-dialog [heading]="heading()" [locked]="busy()" (closed)="closed.emit()">
      <form (submit)="go($event)">
        <p>{{ text() }}</p>
        @if (error()) {
          <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div>
        }
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="closed.emit()">Cancel</button>
          <button type="submit" class="btn btn-danger" [disabled]="busy()">{{ action() }}</button>
        </div>
      </form>
    </app-dialog>
  `
})
export class AskComponent {
  readonly heading = input.required<string>();
  readonly text = input.required<string>();
  readonly action = input.required<string>();
  readonly work = input.required<() => Promise<string | null>>();
  readonly closed = output<void>();
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);

  async go(event: Event): Promise<void> {
    event.preventDefault();
    if (this.busy()) return;
    this.busy.set(true);
    const wrong = await this.work()();
    this.busy.set(false);
    this.error.set(wrong);
    if (!wrong) this.closed.emit();
  }
}
