/**
 * The time at which a camera took a picture, from the Exif data of a JPEG or HEIC file. Only this is read, by hand and
 * from the first part of the file, so no library has to look at content from strangers.
 */
export const EXIF_BYTES = 256 * 1024;
const [EXIF_IFD, ORIGINAL, DIGITIZED, CHANGED] = [0x8769, 0x9003, 0x9004, 0x0132];

/** `2026-12-16T10:04:00`, a time on the clock where the picture was taken. */
export function takenAt(data: Buffer): string | null {
  const mark = Buffer.from('Exif\0\0', 'latin1');
  // A picture can have a second one inside. The first that says something counts.
  for (let at = data.indexOf(mark), tries = 0; at >= 0 && tries < 5; at = data.indexOf(mark, at + 1), tries += 1) {
    const found = readTiff(data.subarray(at + mark.length));
    if (found) return found;
  }
  return null;
}

function readTiff(tiff: Buffer): string | null {
  if (tiff.length < 8) return null;
  const order = tiff.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') return null;
  const little = order === 'II';
  const u16 = (at: number) => (at + 2 > tiff.length ? 0 : little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at: number) => (at + 4 > tiff.length ? 0 : little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  if (u16(2) !== 42) return null;
  const tags = (at: number) => {
    const found = new Map<number, number>();
    if (at < 8) return found;
    for (let i = 0; i < Math.min(u16(at), 500); i += 1) found.set(u16(at + 2 + i * 12), at + 2 + i * 12);
    return found;
  };
  const text = (entry: number | undefined) => {
    if (entry === undefined || u16(entry + 2) !== 2 || u32(entry + 4) < 19) return null;
    const from = u32(entry + 8);
    return dateOf(tiff.toString('latin1', from, from + 19));
  };
  const first = tags(u32(4));
  const inner = first.has(EXIF_IFD) ? tags(u32(first.get(EXIF_IFD)! + 8)) : new Map<number, number>();
  return text(inner.get(ORIGINAL)) ?? text(inner.get(DIGITIZED)) ?? text(first.get(CHANGED));
}

function dateOf(text: string): string | null {
  const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(text);
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
  const at = new Date(`${iso}Z`);
  // Cameras without a set clock write zeros, and some dates do not exist
  return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(iso) && Number(m[1]) >= 1900 ? iso : null;
}
