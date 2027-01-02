import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { FileItem } from '@dainas/shared-types';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatWhen } from '../../core/format';
import { DialogComponent } from './dialog.component';

/** Who is changing a file, and what can be done meanwhile. */
@Component({
  selector: 'app-lock-dialog',
  standalone: true,
  imports: [FormsModule, DialogComponent],
  template: `
    <app-dialog [heading]="item().name + ' is locked'" [locked]="busy()" (closed)="closed.emit()">
      @if (item().lock; as lock) {
        <p><strong>{{ own() ? 'You are' : lock.by.displayName + ' is' }} changing this file.</strong><br />
          Since {{ since() }} with {{ lock.with }}. The lock ends at {{ until() }} if {{ own() ? 'you stop' : lock.by.displayName + ' stops' }}.</p>
        <p>You can read it, or work on a copy. Your copy never replaces the original by itself.</p>
        <div class="ways">
          @if (readAt(); as address) {
            <a class="btn btn-primary" [href]="address" [attr.download]="item().name" (click)="closed.emit()">Download to read</a>
          } @else {
            <button type="button" class="btn btn-primary" (click)="read.emit()">Open to read</button>
          }
          <button type="button" class="btn btn-secondary" (click)="copy.emit()">Make a copy</button>
        </div>
        @if (own()) {
          <form (ngSubmit)="end()">
            <p class="page-subtitle">If the program there is still open, others can change the file while you work.</p>
            <button type="submit" class="btn btn-secondary btn-sm" [disabled]="busy()">End my lock</button>
          </form>
        } @else if (manages()) {
          <form (ngSubmit)="end()">
            <p class="page-subtitle">You manage this place. Ending the lock can cost {{ lock.by.displayName }} unsaved work. {{ lock.by.displayName }} is told, and it is logged.</p>
            <div class="form-field">
              <label for="lock-reason">Why</label>
              <input id="lock-reason" name="lock-reason" class="form-input" autocomplete="off" maxlength="300" required [(ngModel)]="reason" />
            </div>
            <button type="submit" class="btn btn-danger btn-sm" [disabled]="busy() || !reason.trim()">End the lock</button>
          </form>
        }
      }
      @if (error()) { <div class="alert-banner" data-tone="error" role="alert"><span>{{ error() }}</span></div> }
      <div class="dialog-actions"><button type="button" class="btn btn-secondary" [disabled]="busy()" (click)="closed.emit()">Close</button></div>
    </app-dialog>
  `,
  styles: [`
    p + p, .ways { margin-top: 0.75rem; }
    .ways { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    form { display: flex; flex-direction: column; align-items: flex-start; gap: 0.7rem; margin-top: 1rem; padding-top: 1rem; border-top: 1px solid var(--dainas-border-subtle); }
    form .form-field { width: 100%; }
    form p { margin: 0; }
  `]
})
export class LockDialogComponent {
  private readonly state = inject(CloudStateService);
  readonly item = input.required<FileItem>();
  /** Owners and managers may end the lock of somebody else. */
  readonly manages = input(false);
  /** For what the browser cannot show. */
  readonly readAt = input<string | null>(null);
  readonly closed = output<void>();
  readonly read = output<void>();
  readonly copy = output<void>();
  readonly ended = output<void>();
  readonly own = computed(() => this.item().lock?.by.id === this.state.user()?.id);
  readonly since = computed(() => formatWhen(this.item().lock!.since).replace(/^Today/, 'today'));
  readonly until = computed(() => new Date(this.item().lock!.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  readonly busy = signal(false);
  readonly error = signal<string | null>(null);
  reason = '';

  async end(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await this.state.client.endLock(this.item().id, this.own() ? undefined : this.reason.trim());
      this.ended.emit();
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
