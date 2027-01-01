import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { CloudStateService } from './cloud-state.service';

const ASK_AGAIN_MS = 60_000;

/** What the office server can open, if there is one. Asked once for each person, so that lists know which names open. */
@Injectable({ providedIn: 'root' })
export class OfficeService {
  private readonly state = inject(CloudStateService);
  private readonly kinds = signal<Record<string, 'edit' | 'view'>>({});

  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    effect(() => {
      if (this.state.user()) return void untracked(() => this.ask());
      clearTimeout(this.timer);
      this.kinds.set({});
    });
  }

  private async ask(again = false): Promise<void> {
    const who = this.state.user()?.id;
    clearTimeout(this.timer);
    const kinds = await this.state.client.officeKinds(again).catch(() => null);
    if (who !== this.state.user()?.id) return;
    this.kinds.set(kinds ?? {});
    // Until then files are downloaded, as on a server without an office server. It may only be starting.
    if (!kinds) this.timer = setTimeout(() => void this.ask(true), ASK_AGAIN_MS);
  }

  opens(name: string): 'edit' | 'view' | null {
    const dot = name.lastIndexOf('.');
    return dot < 0 ? null : (this.kinds()[name.slice(dot + 1).toLowerCase()] ?? null);
  }
}
