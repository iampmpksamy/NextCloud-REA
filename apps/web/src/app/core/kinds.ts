import type { FileItem } from '@dainas/shared-types';
import type { IconName } from '@dainas/ui';

export function iconOf(item: Pick<FileItem, 'kind'> & { mimeType?: string | null }): IconName {
  if (item.kind === 'folder') return 'folder';
  const type = item.mimeType ?? '';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'music';
  if (/zip|compressed|tar|gzip/.test(type)) return 'archive';
  if (/sheet|excel|csv/.test(type)) return 'sheet';
  if (/^text\/|pdf|word|document/.test(type)) return 'filetext';
  return 'file';
}

export type View = 'image' | 'video' | 'audio' | 'pdf' | 'text';
const VIEWS: Record<View, string> = {
  image: 'jpg jpeg png gif webp avif svg heic',
  video: 'mp4 webm mov',
  audio: 'mp3 m4a wav ogg flac',
  pdf: 'pdf',
  text: 'txt md csv json xml html css js ts log yml yaml ini conf cfg toml sh py sql srt'
};
const BY_ENDING = new Map(Object.entries(VIEWS).flatMap(([view, endings]) => endings.split(' ').map((e): [string, View] => [e, view as View])));

/** How this page can show a file. Null: only as a download. Whether the browser knows the format turns out later. */
export function viewOf(item: { name: string; kind: 'file' | 'folder' }): View | null {
  const dot = item.name.lastIndexOf('.');
  return item.kind === 'file' && dot >= 0 ? (BY_ENDING.get(item.name.slice(dot + 1).toLowerCase()) ?? null) : null;
}
