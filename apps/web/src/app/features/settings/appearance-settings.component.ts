import { Component, computed, inject } from '@angular/core';
import type { DensityMode, Region, ThemeMode } from '@dainas/shared-types';
import { StatusBadgeComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatFull } from '../../core/format';

@Component({
  selector: 'app-appearance-settings',
  standalone: true,
  imports: [StatusBadgeComponent],
  template: `
    <div class="page-stack">
      <div class="page-header">
        <div>
          <h1>Appearance</h1>
          <p class="page-subtitle">
            Saved to your account, so every browser looks the same.
          </p>
        </div>
        <dainas-status-badge tone="accent">Active: {{ state.theme() }}</dainas-status-badge>
      </div>

      <section class="surface-card pref-section">
        <h2>Theme</h2>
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
        <h2>File list</h2>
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

      <section class="surface-card pref-section">
        <h2>Region</h2>
        <div class="form-field region">
          <label for="region">Dates and times</label>
          <select id="region" class="form-input" [value]="state.region()" (change)="chooseRegion($event)">
            @for (r of regions; track r.id) {
              <option [value]="r.id" [selected]="r.id === state.region()">{{ r.label }}</option>
            }
          </select>
          <span class="field-hint">Example: {{ example() }}. The pages themselves are in English.</span>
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
      .region {
        max-width: 22rem;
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
  readonly regions: Array<{ id: Region; label: string }> = [
    { id: 'system', label: 'Like this browser' },
    { id: 'en-IN', label: 'India' },
    { id: 'en-GB', label: 'United Kingdom' },
    { id: 'en-US', label: 'United States' }
  ];
  private readonly now = new Date().toISOString();
  readonly example = computed(() => (this.state.region(), formatFull(this.now)));

  chooseRegion(event: Event): void {
    this.state.chooseRegion((event.target as HTMLSelectElement).value as Region);
  }

  readonly themeOptions: Array<{ id: ThemeMode; label: string; desc: string }> = [
    { id: 'light', label: 'Light', desc: 'Dark text on a bright page' },
    { id: 'dark', label: 'Dark', desc: 'Bright text on a dark page' },
    { id: 'system', label: 'System', desc: 'Changes with your device' }
  ];

  readonly densityOptions: Array<{ id: DensityMode; label: string; desc: string }> = [
    { id: 'comfortable', label: 'Comfortable', desc: 'More space, easier to touch' },
    { id: 'compact', label: 'Compact', desc: 'More files on the screen' }
  ];

  selectTheme(mode: ThemeMode): void {
    this.state.setTheme(mode);
  }

  selectDensity(density: DensityMode): void {
    this.state.setDensity(density);
  }
}
