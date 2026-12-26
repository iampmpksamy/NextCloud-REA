import type { ItemDetails, SearchHit } from '@dainas/shared-types';

/** What was shared as a single file has no folder that could be opened. */
export const hasFolder = (h: SearchHit): boolean => h.space !== null || h.parentId !== null;

export function folderLink(h: Pick<SearchHit, 'space'>, folder: string | null): string[] {
  const top = !h.space ? '/shared' : h.space.kind === 'personal' ? '/files' : `/w/${h.space.id}/files`;
  return folder ? [top, folder] : [top];
}

export function placeOf(h: Pick<SearchHit, 'space' | 'folders' | 'by'> | (ItemDetails & { by: string | null })): string {
  const top = h.space ? (h.space.kind === 'personal' ? 'My files' : h.space.name) : `Shared by ${h.by}`;
  return [top, ...h.folders.map((f) => f.name)].join(' / ');
}
