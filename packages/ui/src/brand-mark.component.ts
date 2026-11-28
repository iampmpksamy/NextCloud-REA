import { Component, Input } from '@angular/core';

@Component({
  selector: 'dainas-brand-mark',
  standalone: true,
  template: `
    <span class="brand-mark" [class.compact]="compact" aria-hidden="true">
      <svg viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg">
        <rect x="2" y="2" width="32" height="32" rx="9" fill="currentColor" fill-opacity="0.12" stroke="currentColor" stroke-width="2" />
        <path
          d="M11.5 22.5C9.567 22.5 8 20.933 8 19C8 17.24 9.299 15.783 10.99 15.537C11.617 12.66 14.179 10.5 17.25 10.5C20.785 10.5 23.65 13.365 23.65 16.9C23.65 17.026 23.646 17.152 23.639 17.277C25.54 17.64 27 19.31 27 21.32C27 23.59 25.16 25.43 22.89 25.43H13.5"
          stroke="currentColor"
          stroke-width="2.2"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <circle cx="17.5" cy="18.5" r="2.2" fill="currentColor" />
      </svg>
    </span>
  `,
  styles: [
    `
      .brand-mark {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 34px;
        height: 34px;
        color: var(--dainas-accent);
        flex-shrink: 0;
      }
      .brand-mark.compact {
        width: 28px;
        height: 28px;
      }
      @media (max-width: 639px) {
        .brand-mark.compact {
          width: 24px;
          height: 24px;
        }
      }
      svg {
        width: 100%;
        height: 100%;
      }
    `
  ]
})
export class DainasBrandMarkComponent {
  @Input() compact = false;
}
