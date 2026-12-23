import { Component, inject, input, model } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

@Component({
  selector: 'app-recovery-codes',
  standalone: true,
  imports: [FormsModule, DainasIconComponent],
  template: `
    <p class="page-subtitle">Each one works once if you lose your phone. They are shown only now. Nobody else can see them, not even an administrator.</p>
    <ul class="codes mono" aria-label="Recovery codes">
      @for (code of codes(); track code) {
        <li>{{ code }}</li>
      }
    </ul>
    <div><button type="button" class="btn btn-secondary btn-sm" (click)="download()"><dainas-icon name="download" /> Download</button></div>
    <label class="check"><input type="checkbox" name="codes-saved" [(ngModel)]="saved" /> I have saved the codes</label>
  `,
  styles: [`
    :host { display: flex; flex-direction: column; gap: 0.9rem; }
    .codes { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(7rem, 1fr)); gap: 0.4rem 1rem; }
  `]
})
export class RecoveryCodesComponent {
  private readonly state = inject(CloudStateService);
  readonly codes = input.required<string[]>();
  readonly saved = model(false);

  download(): void {
    const text = `Recovery codes for ${this.state.user()?.username} on ${location.origin}\nEach one works once.\n\n${this.codes().join('\n')}\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: '6dainas-recovery-codes.txt' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
