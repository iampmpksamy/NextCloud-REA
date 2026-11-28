import { Component, Input } from '@angular/core';

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

@Component({
  selector: 'dainas-status-badge',
  standalone: true,
  template: `
    <span class="badge" [attr.data-tone]="tone">
      @if (dot) {
        <span class="dot" aria-hidden="true"></span>
      }
      <ng-content />
    </span>
  `,
  styles: [
    `
      .badge {
        display: inline-flex;
        align-items: center;
        gap: 0.375rem;
        padding: 0.2rem 0.6rem;
        border-radius: 9999px;
        font-size: 0.75rem;
        font-weight: 600;
        line-height: 1.4;
        border: 1px solid var(--dainas-border-subtle);
        background: var(--dainas-bg-subtle);
        color: var(--dainas-text-secondary);
        white-space: nowrap;
      }
      .dot {
        width: 7px;
        height: 7px;
        border-radius: 9999px;
        background: currentColor;
      }
      .badge[data-tone='accent'] {
        background: var(--dainas-accent-tint);
        color: var(--dainas-accent);
        border-color: transparent;
      }
      .badge[data-tone='success'] {
        background: var(--dainas-success-tint);
        color: var(--dainas-success);
        border-color: transparent;
      }
      .badge[data-tone='warning'] {
        background: var(--dainas-warning-tint);
        color: var(--dainas-warning);
        border-color: transparent;
      }
      .badge[data-tone='danger'] {
        background: var(--dainas-danger-tint);
        color: var(--dainas-danger);
        border-color: transparent;
      }
    `
  ]
})
export class StatusBadgeComponent {
  @Input() tone: BadgeTone = 'neutral';
  @Input() dot = false;
}
