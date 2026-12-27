import { type DainasCloudClient, isTemporary } from '@dainas/cloud-sdk';
import type { BackupOverview } from '@dainas/shared-types';

const MOST_MISSES = 60;

/** Asks about something that is known to run. One lost answer, or a server that starts again, does not end the watching. */
export async function patiently<T>(ask: () => Promise<T>, left: () => boolean): Promise<T> {
  for (let misses = 1; ; misses += 1) {
    try {
      return await ask();
    } catch (err) {
      if (left() || misses >= MOST_MISSES || !isTemporary(err)) throw err;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

/** Asks again until the worker is done, or until the page is left. */
export async function whileRunning(client: DainasCloudClient, show: (b: BackupOverview) => void, left: () => boolean): Promise<BackupOverview> {
  let now = await client.getBackups();
  for (;;) {
    if (!left()) show(now);
    if (!now.running || left()) return now;
    await new Promise((r) => setTimeout(r, 1500));
    now = await patiently(() => client.getBackups(), left);
  }
}
