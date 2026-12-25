import type { FileItem, FolderListing, SyncChanges, SyncScope } from '@dainas/shared-types';
import { call } from './machine';
import type { Person } from './test-server';

/** Knows only what the server tells it, as an app for a computer or phone does. */
export class SyncClient {
  cursor: string | null = null;
  /** What would lie on the device. */
  known = new Map<string, FileItem>();
  answers: SyncChanges[] = [];

  constructor(
    readonly person: Person,
    readonly scope: Pick<SyncScope, 'type' | 'id'>
  ) {}

  async ask(cursor = this.cursor) {
    return call(this.person, 'get', `/sync/changes?${this.scope.type === 'space' ? 'space' : 'item'}=${this.scope.id}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
  }

  /** Everything new, applied together. Returns the number of answers. */
  async pull(between: () => Promise<unknown> = async () => undefined): Promise<number> {
    const news = new Map<string, FileItem | null>();
    let answers = 0;
    for (let more = true; more; ) {
      const res = await this.ask();
      if (res.status !== 200) throw new Error(`${res.status} ${res.body.code}`);
      const page = res.body as SyncChanges;
      this.answers.push(page);
      answers += 1;
      for (const c of page.changes) news.set(c.id, c.item);
      [this.cursor, more] = [page.cursor, page.hasMore];
      if (more) await between();
    }
    for (const [id, item] of news) if (item) this.known.set(id, item);
    const removed = new Set([...news].filter(([, item]) => !item).map(([id]) => id));
    // With a folder, everything inside it disappears. So does what lies in a folder that nobody told about.
    const isRemoved = (id: string | null): boolean => id !== null && (removed.has(id) || !this.known.has(id) || isRemoved(this.known.get(id)!.parentId));
    for (const id of [...this.known.keys()].filter(isRemoved)) this.known.delete(id);
    return answers;
  }

  /** The whole tree in lines. Something whose folder is missing stands out. */
  tree(): string[] {
    const path = (id: string | null): string => {
      if (id === null) return '';
      const item = this.known.get(id);
      return item ? `${path(item.parentId)}/${item.name}` : 'LOST';
    };
    return [...this.known.values()].map((i) => `${path(i.id)} ${i.id} ${i.versionId ?? 'folder'}`).sort();
  }
}

/** The same lines from what the pages show to this person. */
export async function truth(p: Person, scope: Pick<SyncScope, 'type' | 'id'>): Promise<string[]> {
  const line = (path: string, i: FileItem) => `${path}/${i.name} ${i.id} ${i.versionId ?? 'folder'}`;
  const below = async (query: string, path: string): Promise<string[]> => {
    const { items } = (await call(p, 'get', `/files?${query}`).expect(200)).body as FolderListing;
    const inner = await Promise.all(items.filter((i) => i.kind === 'folder').map((i) => below(`folder=${i.id}`, `${path}/${i.name}`)));
    return [...items.map((i) => line(path, i)), ...inner.flat()];
  };
  if (scope.type === 'space') return (await below(`space=${scope.id}`, '')).sort();
  const root = (await call(p, 'get', `/files/${scope.id}`).expect(200)).body as FileItem;
  return [line('', root), ...(root.kind === 'folder' ? await below(`folder=${root.id}`, `/${root.name}`) : [])].sort();
}
