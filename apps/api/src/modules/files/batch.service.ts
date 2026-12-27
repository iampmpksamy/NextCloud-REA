import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { type BatchResult, BatchSchema, type FileItem } from '@dainas/shared-types';
import { Turns } from '../../common/turns';
import { FilesService, type Settle } from './files.service';

/** The same for several items. Each one is a change of its own: one that fails does not hold up the others. */
@Injectable()
export class BatchService {
  private readonly logger = new Logger(BatchService.name);
  /** A person's items one after the other. They would wait for the same space anyway, but with a connection each. */
  private readonly turns = new Turns(1, 3);
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  async run(userId: string, body: unknown): Promise<BatchResult[]> {
    const { action, ids, parentId = null, spaceId, taken, replaces } = BatchSchema.parse(body);
    const expected = new Map(Object.entries(replaces ?? {}).map(([id, other]) => [id.toLowerCase(), other])); // As the schema writes `ids`
    const one = async (id: string): Promise<FileItem | null> => {
      const settle: Settle = taken === 'replace' && expected.has(id) ? { replace: expected.get(id)! } : taken;
      if (action === 'copy') return this.files.copy(userId, id, { parentId, spaceId }, settle);
      if (action === 'move') return this.files.update(userId, id, { parentId, ...(spaceId ? { spaceId } : {}) }, settle);
      await this.files.trash(userId, id);
      return null;
    };
    const results: BatchResult[] = [];
    for (const id of ids) results.push(await this.turns.run(userId, () => one(id)).then((item) => ({ id, item, error: null }), (err: unknown) => ({ id, item: null, error: this.reason(err) })));
    return results;
  }

  private reason(err: unknown): NonNullable<BatchResult['error']> {
    if (err instanceof HttpException) {
      const { code, message, details } = err.getResponse() as { code: string; message: string; details?: { existing?: FileItem } };
      return { code, message, ...(details?.existing ? { existing: details.existing.id } : {}) };
    }
    if ((err as { code?: string }).code === '40P01') return { code: 'BUSY', message: 'Two changes got in the way of each other. Try again.' };
    this.logger.error(`One of several items: ${err instanceof Error ? err.message : 'unknown error'}`);
    return { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' };
  }
}
