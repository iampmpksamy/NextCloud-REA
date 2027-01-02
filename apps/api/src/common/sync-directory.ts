import fs from 'node:fs/promises';

/** A new name survives a power cut only after its folder was written too. */
export async function syncDirectory(dir: string): Promise<void> {
  // Windows refuses this for folders. The server is not made for Windows; there it only runs in the tests of the sync program
  if (process.platform === 'win32') return;
  const handle = await fs.open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
