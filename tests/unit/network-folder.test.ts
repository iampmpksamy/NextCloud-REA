import { describe, expect, it } from 'vitest';
import { networkKind } from '../../apps/api/src/common/network-folder';

const line = (point: string, kind: string) => `36 25 0:31 / ${point} rw,relatime shared:1 - ${kind} somewhere rw`;

describe('Which folders lie on another machine', () => {
  it('goes by the innermost place', () => {
    const mounts = [line('/', 'overlay'), line('/data', 'ext4'), line('/data/nas', 'cifs'), line('/backup', 'nfs4')].join('\n');
    expect(networkKind(mounts, '/data')).toBeNull();
    expect(networkKind(mounts, '/data/nas')).toBe('cifs');
    expect(networkKind(mounts, '/data/nas/deep/inside')).toBe('cifs');
    expect(networkKind(mounts, '/data/nasty')).toBeNull(); // Only the same beginning
    expect(networkKind(mounts, '/elsewhere')).toBeNull();
  });
  it('knows the usual kinds, and lets disks of this machine pass', () => {
    for (const kind of ['nfs', 'nfs4', 'cifs', 'smb3', 'ceph', '9p', 'fuse.sshfs', 'fuse.rclone', 'fuse.glusterfs']) expect(networkKind(line('/data', kind), '/data'), kind).toBe(kind);
    for (const kind of ['ext4', 'xfs', 'btrfs', 'zfs', 'overlay', 'tmpfs', 'fuse.mergerfs', 'fuseblk', 'virtiofs']) expect(networkKind(line('/data', kind), '/data'), kind).toBeNull();
  });
  it('reads names with spaces, takes the upper one of two, and survives nonsense', () => {
    expect(networkKind(line('/my\\040nas', 'nfs'), '/my nas/data')).toBe('nfs');
    expect(networkKind([line('/data', 'nfs'), line('/data', 'ext4')].join('\n'), '/data')).toBeNull();
    expect(networkKind([line('/data', 'ext4'), line('/data', 'nfs')].join('\n'), '/data')).toBe('nfs');
    for (const text of ['', 'nonsense', ' - ', 'a b c d /data - ']) expect(networkKind(text, '/data')).toBeNull();
  });
});
