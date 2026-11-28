import { Component, inject } from '@angular/core';
import type { DensityMode, ThemeMode } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-appearance-settings',
  standalone: true,
  imports: [StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Theme & Appearance</h1>
          <p class="page-subtitle">
            Choose Light, Dark, or System appearance with 6DAiNAS neon-blue accessible contrast.
          </p>
        </div>
        <dainas-status-badge tone="accent">Active: {{ state.theme() }}</dainas-status-badge>
      </div>

      <section class="surface-card pref-section">
        <h2>Color Theme</h2>
        <div class="option-grid" role="radiogroup" aria-label="Color theme">
          @for (opt of themeOptions; track opt.id) {
            <button
              type="button"
              role="radio"
              [attr.aria-checked]="state.theme() === opt.id"
              class="option-card"
              [class.selected]="state.theme() === opt.id"
              (click)="selectTheme(opt.id)"
            >
              <strong>{{ opt.label }}</strong>
              <span>{{ opt.desc }}</span>
            </button>
          }
        </div>
      </section>

      <section class="surface-card pref-section">
        <h2>Explorer Density</h2>
        <div class="option-grid" role="radiogroup" aria-label="File list density">
          @for (d of densityOptions; track d.id) {
            <button
              type="button"
              role="radio"
              [attr.aria-checked]="state.density() === d.id"
              class="option-card"
              [class.selected]="state.density() === d.id"
              (click)="selectDensity(d.id)"
            >
              <strong>{{ d.label }}</strong>
              <span>{{ d.desc }}</span>
            </button>
          }
        </div>
      </section>
    </div>
  `,
  styles: [
    `
      .pref-section {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
      }
      .pref-section h2 {
        margin: 0;
        font-size: 1rem;
      }
      .option-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
        gap: 0.75rem;
      }
      .option-card {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
        padding: 0.9rem;
        border-radius: var(--dainas-radius-md);
        border: 1px solid var(--dainas-border-subtle);
        background: var(--dainas-bg-subtle);
        color: var(--dainas-text-primary);
        text-align: left;
        cursor: pointer;
        font-family: inherit;
      }
      .option-card span {
        font-size: 0.82rem;
        color: var(--dainas-text-secondary);
      }
      .option-card.selected {
        border-color: var(--dainas-accent);
        background: var(--dainas-accent-tint);
      }
    `
  ]
})
export class AppearanceSettingsComponent {
  readonly state = inject(CloudStateService);

  readonly themeOptions: Array<{ id: ThemeMode; label: string; desc: string }> = [
    { id: 'light', label: 'Light', desc: 'High-clarity neutral daytime workspace' },
    { id: 'dark', label: 'Dark', desc: 'Deep slate surface with neon-blue focus accents' },
    { id: 'system', label: 'System', desc: 'Follows your operating system preference' }
  ];

  readonly densityOptions: Array<{ id: DensityMode; label: string; desc: string }> = [
    { id: 'comfortable', label: 'Comfortable', desc: 'Generous row spacing for desktop & touch' },
    { id: 'compact', label: 'Compact', desc: 'Higher information density in file tables' }
  ];

  selectTheme(mode: ThemeMode): void {
    void this.state.setTheme(mode);
  }

  selectDensity(density: DensityMode): void {
    void this.state.setDensity(density);
  }
}
