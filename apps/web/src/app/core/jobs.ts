import type { DainasCloudClient } from '@dainas/cloud-sdk';
import type { BackupOverview } from '@dainas/shared-types';

/** Asks again until the worker is done, or until the page is left. */
export async function whileRunning(client: DainasCloudClient, show: (b: BackupOverview) => void, left: () => boolean): Promise<BackupOverview> {
  for (;;) {
    const now = await client.getBackups();
    if (!left()) show(now);
    if (!now.running || left()) return now;
    await new Promise((r) => setTimeout(r, 1500));
  }
}
