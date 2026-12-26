import { Component, inject, input, output, signal } from '@angular/core';
import type { FileItem } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';

/** Marks an item as a favourite, or takes the mark away. */
@Component({
  selector: 'app-star',
  standalone: true,
  imports: [DainasIconComponent],
  template: `
    <button type="button" class="icon-button" [class.on]="item().favourite" [attr.aria-pressed]="item().favourite === true" [attr.aria-label]="'Favourite ' + item().name"
      [title]="item().favourite ? 'Remove from favourites' : 'Add to favourites'" [disabled]="busy()" (click)="toggle()">
      <dainas-icon name="star" [size]="18" [filled]="item().favourite === true" />
    </button>
  `,
  styles: ['.on, .on dainas-icon { color: var(--dainas-accent); }']
})
export class StarComponent {
  private readonly state = inject(CloudStateService);
  readonly item = input.required<Pick<FileItem, 'id' | 'name' | 'favourite'>>();
  readonly changed = output<boolean>();
  readonly failed = output<string>();
  readonly busy = signal(false);

  async toggle(): Promise<void> {
    const on = !this.item().favourite;
    this.busy.set(true);
    try {
      await this.state.client.setFavourite(this.item().id, on);
      this.changed.emit(on);
    } catch (err) {
      this.failed.emit(this.state.errorText(err));
    } finally {
      this.busy.set(false);
    }
  }
}
