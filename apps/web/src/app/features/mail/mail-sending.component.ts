import { Component, DestroyRef, type OnInit, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { draftText } from './letters';
import { MailService, type Outgoing } from './mail.service';

/**
 * Lies over every page: a mail can be called back also after going somewhere else. Each dialog has one of its own,
 * because nothing outside an open dialog can be clicked.
 */
@Component({
  selector: 'app-mail-sending',
  standalone: true,
  imports: [DainasIconComponent],
  template: `
    <div class="all" role="status">
      @for (o of visible() ? service.outgoing() : []; track o.id) {
        <div class="surface-card one" [attr.data-state]="o.state.state">
          <span><strong>{{ o.subject || 'Mail without a subject' }}</strong><br /><span>{{ text(o) }}</span></span>
          @if (o.state.state === 'waiting' && !o.wrong) { <button type="button" class="btn btn-secondary btn-sm" (click)="undo(o)">Undo</button> }
          @if (o.state.state === 'failed' || (o.state.state === 'cancelled' && (o.letter || o.place))) { <button type="button" class="btn btn-secondary btn-sm" (click)="open(o)">Open the draft</button> }
          @if (final(o)) { <button type="button" class="icon-button" aria-label="Close" (click)="service.heard(o.id)"><dainas-icon name="close" [size]="18" /></button> }
        </div>
      }
    </div>
  `,
  styles: [`
    .all { position: fixed; left: 50%; bottom: 1rem; z-index: 41; display: flex; flex-direction: column; gap: 0.5rem; width: min(460px, calc(100vw - 2rem)); transform: translateX(-50%); pointer-events: none; }
    .one { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; padding: 0.7rem 1rem; box-shadow: var(--dainas-shadow-lg, 0 8px 30px rgb(0 0 0 / 0.2)); font-size: 0.9rem; pointer-events: auto; }
    .one span { min-width: 0; overflow-wrap: anywhere; }
    .one[data-state='failed'], .one[data-state='unsure'] { border-color: var(--dainas-danger, #b42318); }
  `]
})
export class MailSendingComponent implements OnInit {
  readonly inDialog = input(false);
  readonly service = inject(MailService);
  private readonly state = inject(CloudStateService);
  private readonly router = inject(Router);
  private readonly failed = signal<string | null>(null);
  readonly visible = computed(() => {
    const top = this.service.layers().at(-1);
    return top ? top === this : !this.inDialog();
  });
  private readonly destroyed = inject(DestroyRef);

  ngOnInit(): void {
    if (!this.inDialog()) return;
    this.service.layers.update((all) => [...all, this]);
    this.destroyed.onDestroy(() => this.service.layers.update((all) => all.filter((l) => l !== this)));
  }

  final(o: Outgoing): boolean {
    return !!o.wrong || !['preparing', 'waiting', 'sending'].includes(o.state.state);
  }

  text(o: Outgoing): string {
    if (o.wrong) return o.wrong;
    const s = o.state;
    switch (s.state) {
      case 'waiting': return this.failed() ?? 'Is sent in a few seconds.';
      case 'preparing':
      case 'sending': return 'Is being sent…';
      case 'sent': return s.kept ? 'Sent.' : 'Sent. The mailbox did not take a copy, so the text stays among the drafts.';
      case 'failed': return `Not sent. ${s.message}`;
      case 'unsure': return 'The connection broke off at the last moment. Nobody can say whether this mail has left. Ask the recipient before you send it again.';
      case 'cancelled': return 'Not sent.';
    }
  }

  async undo(o: Outgoing): Promise<void> {
    this.failed.set(null);
    try {
      if (await this.service.callBack(o)) await this.show(o);
    } catch (err) {
      this.failed.set(`It could not be called back. ${this.state.errorText(err)}`);
    }
  }
  open(o: Outgoing): void {
    void this.service.heard(o.id);
    this.service.putBack(o);
    void this.show(o);
  }
  private async show(o: Outgoing): Promise<void> {
    const queryParams = { box: o.box, back: o.id, ...(o.place ? { draft: draftText(o.box, o.place) } : {}) };
    // The page that is open may want to stay, for example because of a text that cannot be saved
    if (!(await this.router.navigate(['/mail/new'], { queryParams }))) this.service.leftAmongDrafts(o);
  }
}
