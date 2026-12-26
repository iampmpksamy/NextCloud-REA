import { Component, inject, input, output } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { SearchHit } from '@dainas/shared-types';
import { DainasIconComponent } from '@dainas/ui';
import { CloudStateService } from '../../core/cloud-state.service';
import { formatWhen } from '../../core/format';
import { iconOf, viewOf } from '../../core/kinds';
import { StarComponent } from './star.component';
import { TagsComponent } from './tags.component';

/** Items from different places, each with the way to its folder. */
@Component({
  selector: 'app-hits',
  standalone: true,
  imports: [RouterLink, DainasIconComponent, StarComponent, TagsComponent],
  template: `
    <ul class="surface-card rows" [attr.aria-label]="label()">
      @for (h of hits(); track h.id) {
        <li>
          <dainas-icon [name]="iconOf(h)" />
          <div class="text">
            @if (h.kind === 'folder') {
              <a [routerLink]="folderLink(h, h.id)"><strong>{{ h.name }}</strong></a>
            } @else if (viewOf(h) && hasFolder(h)) {
              <a [routerLink]="folderLink(h, h.parentId)" [queryParams]="{ open: h.id }"><strong>{{ h.name }}</strong></a>
            } @else {
              <a [href]="state.client.downloadUrl(h.id)" [attr.download]="h.name"><strong>{{ h.name }}</strong></a>
            }
            <small>
              @if (h.inside) { In the text. }
              @if (hasFolder(h)) { <a [routerLink]="folderLink(h, h.parentId)" [attr.aria-label]="'Folder of ' + h.name + ': ' + place(h)">{{ place(h) }}</a> } @else { {{ place(h) }} }
            </small>
            @if (h.tags?.length) { <app-tags [tags]="h.tags!" /> }
          </div>
          <span class="date">{{ when(h.modifiedAt) }}</span>
          <app-star [item]="h" (changed)="starred.emit({ id: h.id, on: $event })" (failed)="failed.emit($event)" />
        </li>
      }
    </ul>
  `,
  styles: [`
    .date { color: var(--dainas-text-secondary); white-space: nowrap; }
    .text a { color: var(--dainas-text-primary); }
    app-tags { margin-top: 0.3rem; }
    small a { color: inherit; }
    li > dainas-icon { color: var(--dainas-accent); }
    app-star { margin-block: -0.3rem; }
  `]
})
export class HitsComponent {
  readonly state = inject(CloudStateService);
  readonly label = input.required<string>();
  readonly hits = input.required<SearchHit[]>();
  readonly starred = output<{ id: string; on: boolean }>();
  readonly failed = output<string>();
  readonly iconOf = iconOf;
  readonly viewOf = viewOf;
  readonly when = formatWhen;

  /** What was shared as a single file has no folder that could be opened. */
  hasFolder(h: SearchHit): boolean {
    return h.space !== null || h.parentId !== null;
  }

  folderLink(h: SearchHit, folder: string | null): string[] {
    const top = h.space ? this.state.linkTo(h.space.kind === 'personal' ? null : h.space.id) : '/shared';
    return folder ? [top, folder] : [top];
  }

  place(h: SearchHit): string {
    const top = h.space ? (h.space.kind === 'personal' ? 'My files' : h.space.name) : `Shared by ${h.by}`;
    return [top, ...h.folders.map((f) => f.name)].join(' / ');
  }
}
