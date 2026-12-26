import fs from 'node:fs';
import os from 'node:os';
import sharp from 'sharp';

/**
 * Makes small pictures, in a process of its own: decoding files of strangers is the likeliest place for a
 * crash or worse. It gets the path of one file at a time, no settings and no passwords.
 */
const EDGE = 512;
/** Phones make pictures of 200 megapixels. Only plain JPEG files can be read in a smaller size from the start. */
const MOST_PIXELS = 300_000_000;
const MOST_PIXELS_IN_MEMORY = 40_000_000;
/** AVIF needs about 20 bytes for each. */
const MOST_PIXELS_AVIF = 16_000_000;

// If memory gets short, the system ends this process and not the server
try {
  fs.writeFileSync('/proc/self/oom_score_adj', '1000');
} catch {
  // Not Linux
}
os.setPriority(10);
sharp.concurrency(1);
sharp.cache(false);
// Everything that is not named here stays shut, above all SVG and PDF
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({ operation: ['VipsForeignLoadJpeg', 'VipsForeignLoadPng', 'VipsForeignLoadWebp', 'VipsForeignLoadNsgif', 'VipsForeignLoadHeif'] });

async function small(file: string): Promise<Buffer> {
  const picture = sharp(file, { limitInputPixels: MOST_PIXELS, failOn: 'truncated' });
  const { width, height, format, isProgressive } = await picture.metadata();
  const most = format === 'heif' ? MOST_PIXELS_AVIF : format !== 'jpeg' || isProgressive ? MOST_PIXELS_IN_MEMORY : MOST_PIXELS;
  if (width * height > most) throw new Error('This picture is too large.');
  // Turned as the camera was held. Everything else that it noted, such as the place, is left out.
  return picture.rotate().resize(EDGE, EDGE, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 75 }).toBuffer();
}

process.on('disconnect', () => process.exit());
process.on('message', ({ file }: { file: string }) => {
  small(file).then(
    (data) => process.send!({ data }),
    (err: unknown) => process.send!({ error: err instanceof Error ? err.message : 'unknown error' })
  );
});
process.send!({ ready: true });
