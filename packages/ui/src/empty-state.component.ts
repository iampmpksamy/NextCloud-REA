import { Component, Input } from '@angular/core';

@Component({
  selector: 'dainas-empty-state',
  standalone: true,
  template: `
    <section class="empty-card" [attr.role]="tone === 'error' ? 'alert' : 'status'">
      <div class="empty-icon" [attr.data-tone]="tone" aria-hidden="true">
        @if (tone === 'error') {
          !
        } @else {
          ☁
        }
      </div>
      <h3>{{ title }}</h3>
      <p>{{ description }}</p>
      <div class="empty-actions">
        <ng-content />
      </div>
    </section>
  `,
  styles: [
    `
      .empty-card {
        display: flex;
        flex-direction: column;
        align-items: center;
        text-align: center;
        padding: 2.25rem 1.5rem;
        border: 1px dashed var(--dainas-border-strong);
        border-radius: var(--dainas-radius-lg);
        background: var(--dainas-bg-surface);
        gap: 0.65rem;
      }
      .empty-icon {
        width: 44px;
        height: 44px;
        border-radius: 12px;
        display: grid;
        place-items: center;
        font-weight: 700;
        font-size: 1.15rem;
        background: var(--dainas-accent-tint);
        color: var(--dainas-accent);
      }
      .empty-icon[data-tone='error'] {
        background: var(--dainas-danger-tint);
        color: var(--dainas-danger);
      }
      h3 {
        margin: 0.25rem 0 0;
        font-size: 1.05rem;
        color: var(--dainas-text-primary);
      }
      p {
        margin: 0;
        max-width: 46ch;
        font-size: 0.9rem;
        color: var(--dainas-text-secondary);
      }
      .empty-actions {
        margin-top: 0.5rem;
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem;
        justify-content: center;
      }
    `
  ]
})
export class EmptyStateComponent {
  @Input({ required: true }) title!: string;
  @Input({ required: true }) description!: string;
  @Input() tone: 'neutral' | 'error' = 'neutral';
}
