import { describe, expect, it } from 'vitest';
import { Turns } from '../../apps/api/src/common/turns';

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('Turns for heavy work', () => {
  it('lets one person not hold up another, and goes on after a failure', async () => {
    const turns = new Turns(1, 2);
    const log: string[] = [];
    const ends: Record<string, (ok: boolean) => void> = {};
    const work = (who: string, name: string) =>
      turns.run(who, () => {
        log.push(name);
        return new Promise<void>((done, wrong) => (ends[name] = (ok) => (ok ? done() : wrong(new Error(name)))));
      }).catch(() => undefined);
    const all = [work('tom', 't1'), work('tom', 't2'), work('lena', 'l1'), work('mira', 'm1')];
    await settle();
    expect(log).toEqual(['t1', 'l1']); // Not Tom's second one
    ends['l1']!(false);
    await settle();
    expect(log).toEqual(['t1', 'l1', 'm1']);
    ends['t1']!(true);
    await settle();
    ends['t2']!(true);
    ends['m1']!(true);
    await Promise.all(all);
    expect(log).toEqual(['t1', 'l1', 'm1', 't2']);
  });

  it('refuses when too much waits, instead of collecting it', async () => {
    const turns = new Turns(1, 1, 2);
    let end: () => void = () => undefined;
    const first = turns.run('tom', () => new Promise<void>((done) => (end = done)));
    const more = [turns.run('tom', settle), turns.run('tom', settle)];
    await expect(turns.run('tom', settle)).rejects.toMatchObject({ status: 429 });
    end();
    await Promise.all([first, ...more]);
  });
});
