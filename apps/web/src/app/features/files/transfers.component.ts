import { afterEveryRender, Component, computed, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import type { UnfinishedUpload } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { formatBytes, formatWhen } from '../../core/format';
import { type Choice, type Question, TransfersService } from '../../core/transfers.service';
import { DialogComponent } from './dialog.component';

/** Lies over every page, so that uploads and their questions stay visible. */
@Component({
  selector: 'app-transfers',
  standalone: true,
  imports: [FormsModule, RouterLink, DainasIconComponent, DialogComponent],
  template: `
    @if (service.transfers().length || service.unfinished().length) {
      <section class="surface-card transfers" aria-label="Uploads">
        <div class="head">
          <h2 #heading tabindex="-1">Uploads</h2>
          @if (service.transfers().length > 1) { <small>{{ service.finished() }} of {{ service.transfers().length }}</small> }
          <span class="space"></span>
          @if (service.transfers().length > 1 && service.moving()) {
            <button type="button" class="btn btn-secondary btn-sm" (click)="service.pauseAll()">Pause all</button>
          } @else if (service.paused() > 1) {
            <button type="button" class="btn btn-secondary btn-sm" (click)="service.resumeAll()">Continue all</button>
          }
          @if (service.failed() > 1) {
            <button type="button" class="btn btn-secondary btn-sm" (click)="service.retryAll()">Try all again</button>
          }
          @if (service.transfers().length && !service.busy()) {
            <button type="button" class="btn btn-secondary btn-sm" (click)="service.clear()">Clear</button>
          } @else if (service.transfers().length > 1) {
            <button type="button" class="btn btn-secondary btn-sm" (click)="service.cancelAll()">Cancel all</button>
          }
          <button type="button" class="icon-button" [attr.aria-label]="small() ? 'Show the uploads' : 'Make the uploads small'" [attr.aria-expanded]="!small()" (click)="small.set(!small())"><dainas-icon [name]="small() ? 'plus' : 'minus'" [size]="18" /></button>
        </div>
        <p class="sr-only" role="status">{{ summary() }}</p>
        @if (service.away()) { <p>The server cannot be reached. The uploads go on when it is back.</p> }
        @if (!small()) {
        <div class="list">
          @for (t of service.shown(); track t.id) {
            <div class="transfer" [attr.data-state]="t.state">
              <div class="text">
                <span class="name" [title]="t.name">{{ t.name }}</span>
                @if (['checking', 'sending', 'finishing', 'paused'].includes(t.state)) {
                  <progress [value]="t.sent" [max]="t.size || 1" [attr.aria-label]="'Upload of ' + t.name"></progress>
                }
                @switch (t.state) {
                  @case ('sending') { <small>{{ bytes(t.sent) }} of {{ bytes(t.size) }}{{ t.secondsLeft ? ', ' + left(t.secondsLeft) : '' }}</small> }
                  @case ('checking') { <small>Comparing</small> }
                  @case ('finishing') { <small>Finishing</small> }
                  @case ('paused') { <small>Paused at {{ percent(t.sent, t.size) }}</small> }
                  @case ('waiting') { <small>Waiting</small> }
                  @case ('done') { <small>Uploaded</small> }
                  @case ('skipped') { <small>Not uploaded</small> }
                  @case ('failed') { <small class="failed">{{ t.message }}</small> }
                }
              </div>
              <!-- One button for all states, so that the focus stays on it -->
              @if (['waiting', 'checking', 'sending', 'paused'].includes(t.state) || (t.state === 'failed' && !t.final)) {
                @let next = t.state === 'paused' ? GO_ON : t.state === 'failed' ? AGAIN : PAUSE;
                <button type="button" class="icon-button" [attr.aria-label]="next.label + ' ' + t.name" [title]="next.title" (click)="next === PAUSE ? service.pause(t.id) : service.resume(t.id)"><dainas-icon [name]="next.icon" [size]="18" /></button>
              }
              @if (!['done', 'skipped', 'finishing'].includes(t.state)) {
                <button type="button" class="icon-button" [attr.aria-label]="'Cancel ' + t.name" title="Cancel" (click)="service.cancel(t.id)"><dainas-icon name="close" [size]="18" /></button>
              } @else if (t.link) {
                <a class="icon-button" [routerLink]="t.link" [attr.aria-label]="'Show the folder of ' + t.name" title="Show the folder"><dainas-icon name="folderopen" [size]="18" /></a>
              }
            </div>
          }
          @if (service.unfinished().length) {
            <h3>Not finished</h3>
            <p>The browser has forgotten {{ service.unfinished().length === 1 ? 'this file' : 'these files' }}. Choose {{ service.unfinished().length === 1 ? 'it' : 'them' }} again, then the upload goes on where it stopped.</p>
            @if (wrong()) { <p class="failed" role="alert">{{ wrong() }}</p> }
            @for (u of service.unfinished(); track u.id) {
              <div class="transfer">
                <div class="text">
                  <span class="name" [title]="u.name">{{ u.name }}</span>
                  <small>{{ percent(u.received, u.size) }} of {{ bytes(u.size) }} arrived, for “{{ u.where }}”. Kept until {{ day(u.expiresAt) }}</small>
                </div>
                <button type="button" class="btn btn-secondary btn-sm" [attr.aria-label]="'Choose ' + u.name + ' again'" (click)="picker.click()">Choose</button>
                <input #picker type="file" multiple hidden [attr.aria-label]="'File to go on with ' + u.name" (change)="chosen(u, picker)" />
                <button type="button" class="icon-button" [attr.aria-label]="'Give up ' + u.name" title="Give up" (click)="giveUp(u)"><dainas-icon name="close" [size]="18" /></button>
              </div>
            }
            <button type="button" class="btn btn-secondary btn-sm" (click)="service.notNow()">Not now</button>
          }
        </div>
        }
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
        gap: 0.35rem;
        min-height: 44px;
        padding: 0.3rem 0;
      }
      .transfer + .transfer {
        border-top: 1px solid var(--dainas-border-subtle);
      }
      .space {
        flex: 1;
      }
      .head {
        flex-wrap: wrap;
        gap: 0.4rem;
      }
      .text {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
      }
      .name {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      small,
      p {
        color: var(--dainas-text-secondary);
      }
      progress {
        width: 100%;
        height: 6px;
        accent-color: var(--dainas-accent);
      }
      h3 {
        margin: 0.6rem 0 0;
        font-size: 0.9rem;
      }
      p {
        margin: 0.2rem 0;
        font-size: 0.85rem;
      }
      .failed {
        color: var(--dainas-danger);
        overflow-wrap: anywhere;
      }
    `
  ]
})
export class TransfersComponent {
  readonly service = inject(TransfersService);
  readonly when = formatWhen;
  readonly day = (iso: string) => formatWhen(iso).replace(/^Today .*/, 'today');
  readonly bytes = formatBytes;
  readonly small = signal(false);
  readonly wrong = signal<string | null>(null);

  percent(part: number, of: number): string {
    return `${of ? Math.floor((part / of) * 100) : 0}%`;
  }

  /** Rounded, because it is a guess. */
  left(seconds: number): string {
    if (seconds < 60) return `about ${Math.max(5, Math.ceil(seconds / 5) * 5)} seconds left`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return minutes === 1 ? 'about a minute left' : `about ${minutes} minutes left`;
    const hours = Math.round(minutes / 60);
    return hours === 1 ? 'about an hour left' : `about ${hours} hours left`;
  }

  chosen(u: UnfinishedUpload, picker: HTMLInputElement): void {
    const files = [...(picker.files ?? [])];
    picker.value = '';
    this.wrong.set(files.length ? this.service.goOn(u, files) : null);
  }

  async giveUp(u: UnfinishedUpload): Promise<void> {
    this.wrong.set(await this.service.giveUp(u));
  }

  forAll = false;
  readonly PAUSE = { label: 'Pause', title: 'Pause', icon: 'pause' } as const;
  readonly GO_ON = { label: 'Continue', title: 'Continue', icon: 'play' } as const;
  readonly AGAIN = { label: 'Try again:', title: 'Try again', icon: 'refresh' } as const;
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  /** For screen readers: not every step, only what somebody has to know. */
  readonly summary = computed(() => {
    const all = this.service.transfers();
    if (!all.length) return '';
    const [failed, done] = [all.filter((t) => t.state === 'failed').length, all.filter((t) => t.state === 'done').length];
    const trouble = failed ? `${failed} failed.` : '';
    if (this.service.moving()) return trouble;
    return `${this.service.paused() ? 'Uploads are paused.' : `Uploads finished: ${done} uploaded.`} ${trouble}`.trim();
  });

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    let last: HTMLElement | null = null;
    element.addEventListener('focusin', (e) => (last = e.target as HTMLElement));
    element.addEventListener('focusout', (e) => {
      if ((e.target as HTMLElement).isConnected && e.relatedTarget) last = null;
    });
    // A button that goes away takes the focus with it
    afterEveryRender(() => {
      if (!last || last.isConnected) return;
      last = null;
      // After a dialog, which gives the focus back by itself
      setTimeout(() => {
        if (document.activeElement === document.body) this.heading()?.nativeElement.focus();
      });
    });
  }

  answer(q: Question, choice: Choice): void {
    const { forAll } = this;
    this.forAll = false; // The next question begins without it
    q.answer(choice, forAll);
  }
}
