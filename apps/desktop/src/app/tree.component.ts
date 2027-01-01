import { Component, computed, effect, input, output, signal } from '@angular/core';
import { DainasIconComponent } from '@dainas/ui';
import type { Tree, TreeFolder } from './bridge';
import { size } from './words';

/** Folders of the server with boxes: ticked ones are on this computer. */
@Component({
  selector: 'app-tree',
  standalone: true,
  imports: [DainasIconComponent],
  template: `
    <ul class="tree" aria-label="Folders on the server">
      @for (row of rows(); track row.f.id) {
        <li [style.padding-left.rem]="0.6 + row.depth * 1.6">
          @if (row.kids) {
            <button type="button" class="icon-button turn" [attr.aria-expanded]="row.open" [attr.aria-label]="'Folders in ' + row.f.name" (click)="turn(row.f.id)">
              <span [class.open]="row.open"><dainas-icon name="chevr" [size]="16" /></span>
            </button>
          } @else {
            <span class="turn"></span>
          }
          <label>
            <input type="checkbox" [checked]="row.here && !row.mixed" [indeterminate]="row.mixed" (change)="tick(row.f.id)" />
            <dainas-icon name="folder" [size]="18" />
            <span class="name">{{ row.f.name }}</span>
          </label>
          <span class="muted">{{ size(row.f.bytes) }}</span>
        </li>
      } @empty {
        <li class="muted none">There are no folders on the server yet. All files come to this computer.</li>
      }
    </ul>
    <p class="sum" aria-live="polite">Selected {{ size(selected()) }}. {{ size(tree().free) }} free on this disk.</p>
    @if (tree().onDemand !== null) {
      <label class="demand">
        <input type="checkbox" aria-describedby="demand" [checked]="onDemand()" (change)="demand($event)" />
        <span>Download files only when I open them</span>
      </label>
      <p id="demand" class="muted">All names are shown, and a file comes from the server when a program opens it. That needs a connection and this app running. What is on this computer already stays.</p>
    }
    @if (selected() > tree().free && !onDemand()) {
      <p class="notice" data-tone="warning"><dainas-icon name="info" /><span class="words">That is more than this disk has room for.</span></p>
    }
    @if (tooMany(); as n) {
      <p class="notice" data-tone="warning">
        <dainas-icon name="info" />
        <span class="words">This system watches at most {{ tree().mostWatched }} folders, and your selection has {{ n }}. Changes here may be noticed some seconds later.</span>
      </p>
    }
  `,
  styles: [
    `
      :host { display: flex; flex-direction: column; gap: 0.8rem; min-height: 0; }
      .tree { list-style: none; margin: 0; padding: 0; border: 1px solid var(--dainas-border-control); border-radius: var(--dainas-radius-md); background: var(--dainas-bg-surface); overflow-y: auto; }
      li { display: flex; align-items: center; gap: 0.35rem; min-height: 44px; padding-right: 0.9rem; }
      li + li { border-top: 1px solid var(--dainas-border-subtle); }
      li.none { padding: 0.8rem; }
      label { display: flex; align-items: center; gap: 0.6rem; flex: 1; min-width: 0; min-height: 44px; cursor: pointer; }
      label dainas-icon { color: var(--dainas-accent); }
      .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      input { width: 18px; height: 18px; margin: 0; accent-color: var(--dainas-accent); }
      .turn { width: 28px; height: 28px; flex-shrink: 0; }
      .turn span { display: inline-flex; transition: transform 120ms; }
      .turn span.open { transform: rotate(90deg); }
      .demand { flex: none; }
      .sum { font-size: 0.9rem; }
    `
  ]
})
export class TreeComponent {
  readonly tree = input.required<Tree>();
  /** The highest folders that are to stay on the server only. */
  readonly changed = output<string[]>();
  readonly demanded = output<boolean>();
  protected readonly onDemand = signal(false);
  protected readonly size = size;
  private readonly out = signal<ReadonlySet<string>>(new Set());
  private readonly opened = signal<ReadonlySet<string>>(new Set());
  private readonly byId = computed(() => new Map(this.tree().folders.map((f) => [f.id, f])));
  private readonly kids = computed(() => {
    const kids = new Map<string | null, TreeFolder[]>();
    for (const f of this.tree().folders) kids.set(f.parent, [...(kids.get(f.parent) ?? []), f]);
    for (const list of kids.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return kids;
  });

  protected readonly rows = computed(() => {
    const [out, opened, kids] = [this.out(), this.opened(), this.kids()];
    /** Something below is left out. */
    const above = new Set<string>();
    for (const id of out) for (const a of this.way(id).slice(1)) above.add(a);
    const rows: Array<{ f: TreeFolder; depth: number; here: boolean; mixed: boolean; open: boolean; kids: boolean }> = [];
    const add = (parent: string | null, depth: number, here: boolean) => {
      for (const f of kids.get(parent) ?? []) {
        const on = here && !out.has(f.id);
        const open = opened.has(f.id);
        rows.push({ f, depth, here: on, mixed: on && above.has(f.id), open, kids: kids.has(f.id) });
        if (open) add(f.id, depth + 1, on);
      }
    };
    add(null, 0, true);
    return rows;
  });

  protected readonly selected = computed(() => {
    const all = this.tree().looseBytes + (this.kids().get(null) ?? []).reduce((n, f) => n + f.bytes, 0);
    return [...this.out()].reduce((n, id) => n - (this.byId().get(id)?.bytes ?? 0), all);
  });

  protected readonly tooMany = computed(() => {
    const here = this.tree().folders.filter((f) => !this.way(f.id).some((id) => this.out().has(id))).length;
    const most = this.tree().mostWatched;
    return most !== null && here > most ? here : 0;
  });

  constructor() {
    effect(() => this.onDemand.set(this.tree().onDemand === true));
    effect(() => {
      const folders = this.byId();
      const isOut = (f: TreeFolder) => !f.here && (f.parent === null || folders.get(f.parent)?.here !== false);
      this.out.set(new Set(this.tree().folders.filter(isOut).map((f) => f.id)));
    });
  }

  /** From a folder up to the top. */
  private way(id: string): string[] {
    const way: string[] = [];
    let at: string | null = id;
    while (at !== null) {
      way.push(at);
      at = this.byId().get(at)?.parent ?? null;
    }
    return way;
  }

  protected demand(e: Event): void {
    this.onDemand.set((e.target as HTMLInputElement).checked);
    this.demanded.emit(this.onDemand());
  }

  protected turn(id: string): void {
    this.opened.update((all) => {
      const next = new Set(all);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected tick(id: string): void {
    const next = new Set(this.out());
    const way = this.way(id);
    const top = way.find((a) => next.has(a));
    if (top === undefined) {
      // All of it goes, so what is below needs no mark of its own
      for (const o of next) if (this.way(o).includes(id)) next.delete(o);
      next.add(id);
    } else {
      // Of a folder that is left out only this part comes: everything beside the way to it stays out
      next.delete(top);
      const steps = way.slice(0, way.indexOf(top));
      for (const step of steps) {
        for (const f of this.kids().get(this.byId().get(step)!.parent) ?? []) if (!steps.includes(f.id)) next.add(f.id);
      }
    }
    this.out.set(next);
    this.changed.emit([...next]);
  }
}
