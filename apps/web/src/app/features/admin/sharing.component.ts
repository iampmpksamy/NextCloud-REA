import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CloudStateService } from '../../core/cloud-state.service';
import { wrongNumber } from '../../core/number-fields';

@Component({
  selector: 'app-sharing',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="page-stack">
      <h1>Sharing</h1>
      @if (loaded()) {
        <form class="surface-card stack" (ngSubmit)="save()">
          <h2>Public links</h2>
          <label class="check"><input type="checkbox" name="links" [(ngModel)]="links" /> People may make links for others without an account</label>
          @if (links) {
            <label class="check"><input type="checkbox" name="end" [(ngModel)]="end" /> Links need an end date</label>
            @if (end) {
              <div class="form-field">
                <label for="max-days">Longest time, in days</label>
                <input id="max-days" name="max-days" type="number" min="1" max="3650" class="form-input" required [(ngModel)]="maxDays" />
              </div>
            }
            <label class="check"><input type="checkbox" name="password" [(ngModel)]="passwordRequired" /> Links need a password</label>
            <p class="page-subtitle">End date and password hold for new links, and when a link is changed.</p>
          } @else {
            <p class="page-subtitle">All existing links stop at once. They work again when you turn this on, unless they have ended.</p>
          }
          <div><button type="submit" class="btn btn-primary" [disabled]="busy()">Save</button></div>
        </form>
      }
      <div aria-live="polite">
        @if (error()) { <div class="alert-banner" data-tone="error"><span>{{ error() }}</span></div> }
        @else if (saved()) { <div class="alert-banner" data-tone="success"><span>Saved.</span></div> }
      </div>
    </div>
  `,
  styles: ['.stack { max-width: 34rem; } .stack p { margin: 0; } h2 { margin: 0; font-size: 1.05rem; }']
})
export class SharingComponent {
  private readonly state = inject(CloudStateService);
  links = true;
  end = true;
  maxDays = 90;
  passwordRequired = false;
  readonly loaded = signal(false);
  readonly busy = signal(false);
  readonly saved = signal(false);
  readonly error = signal<string | null>(null);

  constructor() {
    void this.state.client.getSharePolicy().then(
      (p) => {
        [this.links, this.end, this.maxDays, this.passwordRequired] = [p.links, p.maxDays !== null, p.maxDays ?? 90, p.passwordRequired];
        this.loaded.set(true);
      },
      (err: unknown) => this.error.set(this.state.errorText(err))
    );
  }

  async save(): Promise<void> {
    this.saved.set(false);
    this.error.set(wrongNumber());
    if (this.error()) return;
    this.busy.set(true);
    try {
      await this.state.client.saveSharePolicy({ links: this.links, maxDays: this.end ? this.maxDays : null, passwordRequired: this.passwordRequired });
      this.saved.set(true);
    } catch (err) {
      this.error.set(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
