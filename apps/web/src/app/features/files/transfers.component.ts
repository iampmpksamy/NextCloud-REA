import { Component, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DainasIconComponent } from '@dainas/ui';
import { formatWhen } from '../../core/format';
import { type Choice, type Question, TransfersService } from '../../core/transfers.service';
import { DialogComponent } from './dialog.component';

/** Lies over every page, so that uploads and their questions stay visible. */
@Component({
  selector: 'app-transfers',
  standalone: true,
  imports: [FormsModule, DainasIconComponent, DialogComponent],
  template: `
    @if (service.transfers().length) {
      <section class="surface-card transfers" aria-label="Uploads">
        <div class="head">
          <h2>Uploads</h2>
          @if (service.transfers().length > 1) { <small>{{ service.finished() }} of {{ service.transfers().length }}</small> }
          @if (!service.busy()) {
            <button type="button" class="btn btn-secondary btn-sm" (click)="service.clear()">Clear</button>
          } @else if (service.transfers().length > 1) {
            <button type="button" class="btn btn-secondary btn-sm" (click)="service.cancelAll()">Cancel all</button>
          }
        </div>
        <div class="list">
          @for (t of service.shown(); track t.id) {
            <div class="transfer">
              <span class="name">{{ t.name }}</span>
              @switch (t.state) {
                @case ('sending') {
                  <progress [value]="t.sent" [max]="t.size || 1" [attr.aria-label]="'Upload of ' + t.name"></progress>
                  <button type="button" class="icon-button" [attr.aria-label]="'Cancel ' + t.name" (click)="t.abort.abort()"><dainas-icon name="close" [size]="18" /></button>
                }
                @case ('waiting') { <small>Waiting</small> }
                @case ('done') { <small>Uploaded</small> }
                @case ('skipped') { <small>Not uploaded</small> }
                @case ('failed') { <small class="failed">{{ t.message }}</small> }
              }
            </div>
          }
        </div>
      </section>
    }

    @if (service.question(); as q) {
      <app-dialog heading="This name is already used" (closed)="answer(q, 'skip')">
        <p>“{{ q.existing.name }}” is already in this folder, changed {{ when(q.existing.modifiedAt) }}.</p>
        @if (service.transfers().length > 1) {
          <label class="check"><input type="checkbox" [(ngModel)]="forAll" /> Do the same for all others that are already there</label>
        }
        <div class="dialog-actions">
          <button type="button" class="btn btn-secondary" (click)="answer(q, 'skip')">Skip</button>
          <button type="button" class="btn btn-secondary" (click)="answer(q, 'both')">Keep both</button>
          @if (q.existing.kind === 'file') {
            <button type="button" class="btn btn-primary" (click)="answer(q, 'replace')">Replace</button>
          }
        </div>
      </app-dialog>
    }
  `,
  styles: [
    `
      .transfers {
        position: fixed;
        right: 1rem;
        bottom: 1rem;
        z-index: 40;
        width: min(380px, calc(100vw - 2rem));
        padding: 0.75rem 1rem;
        box-shadow: var(--dainas-shadow-lg, 0 8px 30px rgb(0 0 0 / 0.2));
      }
      .head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        min-height: 36px;
      }
      h2 {
        margin: 0;
        font-size: 1rem;
      }
      .list {
        max-height: 40vh;
        overflow-y: auto;
      }
      .transfer {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        min-height: 40px;
      }
      .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      progress {
        width: 35%;
        accent-color: var(--dainas-accent);
      }
      .failed {
        color: var(--dainas-danger);
        max-width: 60%;
      }
    `
  ]
})
export class TransfersComponent {
  readonly service = inject(TransfersService);
  readonly when = formatWhen;
  forAll = false;

  answer(q: Question, choice: Choice): void {
    const { forAll } = this;
    this.forAll = false; // The next question begins without it
    q.answer(choice, forAll);
  }
}
