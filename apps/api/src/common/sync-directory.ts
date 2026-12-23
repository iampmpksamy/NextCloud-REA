import fs from 'node:fs/promises';

/** A new name survives a power cut only after its folder was written too. */
export async function syncDirectory(dir: string): Promise<void> {
  const handle = await fs.open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
