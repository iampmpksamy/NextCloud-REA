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

it('gives somebody new the next turn, however long the lists of several others are', async () => {
  const turns = new Turns(2, 3, 200);
  const order: string[] = [];
  const job = (who: string) => turns.run(who, () => new Promise<void>((r) => setTimeout(() => (order.push(who), r()), 5)));
  const all = ['a', 'b'].flatMap((who) => Array.from({ length: 30 }, () => job(who)));
  await new Promise((r) => setTimeout(r, 12));
  const before = order.length;
  await job('c');
  expect(order.length - before).toBeLessThan(9);
  await Promise.all(all);
  // And the two share the turns
  const half = order.slice(0, 30).filter((w) => w === 'a').length;
  expect(half).toBeGreaterThan(10);
  expect(half).toBeLessThan(20);
});
