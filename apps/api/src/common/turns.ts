import { HttpStatus } from '@nestjs/common';
import { fail } from './errors';

/**
 * For work that keeps the database busy. Only a few run at the same time, and only some of one person, so
 * that the others still get a connection. Whoever waits here holds none.
 */
export class Turns {
  private readonly waiting: Array<{ who: string; go: () => void }> = [];
  private readonly running = new Map<string, number>();
  /** When somebody had the last turn, for those who are waiting or running. */
  private readonly served = new Map<string, number>();
  private turn = 0;
  private total = 0;

  constructor(
    private readonly each: number,
    private readonly all: number,
    private readonly mostWaiting = 30
  ) {}

  async run<T>(who: string, work: () => Promise<T>): Promise<T> {
    if (this.waiting.filter((w) => w.who === who).length >= this.mostWaiting) {
      fail(HttpStatus.TOO_MANY_REQUESTS, 'BUSY', 'You have started too much at once. Wait until some of it is done.');
    }
    await new Promise<void>((go) => {
      this.waiting.push({ who, go });
      this.next();
    });
    try {
      return await work();
    } finally {
      this.total -= 1;
      const left = this.running.get(who)! - 1;
      if (left) this.running.set(who, left);
      else this.running.delete(who);
      if (!left && !this.waiting.some((w) => w.who === who)) this.served.delete(who);
      this.next();
    }
  }

  private next(): void {
    while (this.total < this.all) {
      // Whoever has the fewest running, and among those the one who waited longest for a turn. Long lists give no advantage.
      let i = -1;
      let best = [this.each, 0];
      for (const [at, { who }] of this.waiting.entries()) {
        const rank = [this.running.get(who) ?? 0, this.served.get(who) ?? 0];
        if (rank[0]! < best[0]! || (i >= 0 && rank[0] === best[0] && rank[1]! < best[1]!)) [i, best] = [at, rank];
      }
      if (i < 0) return;
      const [{ who, go }] = this.waiting.splice(i, 1) as [{ who: string; go: () => void }];
      this.total += 1;
      this.served.set(who, (this.turn += 1));
      this.running.set(who, (this.running.get(who) ?? 0) + 1);
      go();
    }
  }
}
