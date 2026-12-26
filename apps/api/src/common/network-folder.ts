import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Kinds of folders that lie on another machine. They answer "saved" before the other machine has
 * saved, may lose the connection between two steps, and do not always rename in one step.
 */
const NETWORK = /^(nfs\d?|cifs|smb\d?|smbfs|smb3|afs|ceph|9p|davfs|glusterfs|lustre|fuse\.(sshfs|rclone|s3fs|goofys|gcsfuse|glusterfs|ceph|davfs2?|smbnetfs|curlftpfs|juicefs|gvfsd-fuse))$/;

/** Linux writes a space as \040. */
const plain = (text: string) => text.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8)));

/** The kind of network folder that `dir` lies on, or null. `mounts` is what Linux says in /proc/self/mountinfo. */
export function networkKind(mounts: string, dir: string): string | null {
  let best = { length: -1, kind: '' };
  for (const line of mounts.split('\n')) {
    const [left, right] = line.split(' - ');
    const point = left?.split(' ')[4];
    const kind = right?.split(' ')[0];
    if (!point || !kind) continue;
    const at = plain(point);
    const inside = at === '/' || dir === at || dir.startsWith(`${at}/`);
    // The last one counts if two lie on the same place: it covers the other
    if (inside && at.length >= best.length) best = { length: at.length, kind };
  }
  return NETWORK.test(best.kind) ? best.kind : null;
}

/** Other systems than Linux do not say it, and are only used for development. */
export async function networkFolder(dir: string, mountsFile = '/proc/self/mountinfo'): Promise<string | null> {
  const mounts = await fs.readFile(mountsFile, 'utf8').catch(() => '');
  // It may not be there yet: then the folder above it counts
  let there = path.resolve(dir);
  for (;;) {
    const real = await fs.realpath(there).catch(() => null);
    if (real) return networkKind(mounts, real);
    if (path.dirname(there) === there) return null;
    there = path.dirname(there);
  }
}

export async function refuseNetworkFolder(dataDir: string, mountsFile?: string): Promise<void> {
  const kind = await networkFolder(dataDir, mountsFile);
  if (!kind) return;
  throw new Error(
    `FATAL: The data folder ${dataDir} lies on a network folder (${kind}). ` +
      'Files could be lost there when the connection breaks. Use a disk of this machine. A network folder is fine for backups. Nothing was changed.'
  );
}
