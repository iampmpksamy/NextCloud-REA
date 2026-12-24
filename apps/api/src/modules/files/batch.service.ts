import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { type BatchResult, BatchSchema, type FileItem } from '@dainas/shared-types';
import { FilesService } from './files.service';

/** The same for several items. Each one is a change of its own: one that fails does not hold up the others. */
@Injectable()
export class BatchService {
  private readonly logger = new Logger(BatchService.name);
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  async run(userId: string, body: unknown): Promise<BatchResult[]> {
    const { action, ids, parentId = null, spaceId, taken } = BatchSchema.parse(body);
    const one = async (id: string): Promise<FileItem | null> => {
      if (action === 'copy') return this.files.copy(userId, id, { parentId, spaceId }, taken);
      if (action === 'move') return this.files.update(userId, id, { parentId, ...(spaceId ? { spaceId } : {}) }, taken);
      await this.files.trash(userId, id);
      return null;
    };
    const results: BatchResult[] = [];
    for (const id of ids) results.push(await one(id).then((item) => ({ id, item, error: null }), (err: unknown) => ({ id, item: null, error: this.reason(err) })));
    return results;
  }

  private reason(err: unknown): { code: string; message: string } {
    if (err instanceof HttpException) {
      const { code, message } = err.getResponse() as { code: string; message: string };
      return { code, message };
    }
    if ((err as { code?: string }).code === '40P01') return { code: 'BUSY', message: 'Two changes got in the way of each other. Try again.' };
    this.logger.error(`One of several items: ${err instanceof Error ? err.message : 'unknown error'}`);
    return { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' };
  }
}
