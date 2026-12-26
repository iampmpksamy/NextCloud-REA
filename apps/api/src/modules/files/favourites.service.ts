import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { fail, notFound } from '../../common/errors';
import { Database } from '../../database/database.service';
import { UUID } from '../spaces/spaces.service';
import { FilesService } from './files.service';
import { SearchService } from './search.service';

const MOST = 1000;

/** What somebody has marked. Everything that they can open, also what others have shared with them. */
@Injectable()
export class FavouritesService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(SearchService) private readonly finder: SearchService
  ) {}

  async add(userId: string, id: string): Promise<void> {
    await this.files.get(userId, id);
    if (await this.insert(userId, id)) return;
    // Marks that nobody sees must not take the place of others
    const lost = await this.finder.lostFavourites(userId);
    await this.db.query('DELETE FROM favourites WHERE user_id = $1 AND node_id = ANY($2::uuid[])', [userId, lost]);
    if (await this.insert(userId, id)) return;
    fail(HttpStatus.UNPROCESSABLE_ENTITY, 'TOO_MANY_FAVOURITES', `You can have up to ${MOST.toLocaleString('en')} favourites, those in the trash included. Take some away first.`);
  }

  /** False: there are too many. */
  private insert(userId: string, id: string): Promise<boolean> {
    return this.db.tx(async (tx) => {
      await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]); // One after the other, so that the number is right
      const { rows } = await tx.query('SELECT COUNT(*) AS n FROM favourites WHERE user_id = $1 AND node_id <> $2', [userId, id]);
      if (Number(rows[0]!['n']) >= MOST) return false;
      // Waits while it is being moved to another space or deleted for good. Then it has another ID, or none.
      const there = await tx.query('SELECT 1 FROM nodes WHERE id = $1 AND purged_at IS NULL FOR SHARE', [id]);
      if (!there.rowCount) notFound();
      await tx.query('INSERT INTO favourites (user_id, node_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, id]);
      return true;
    });
  }

  async remove(userId: string, id: string): Promise<void> {
    const gone = UUID.test(id) ? await this.db.query('DELETE FROM favourites WHERE user_id = $1 AND node_id = $2 RETURNING 1', [userId, id]) : [];
    if (!gone.length) await this.files.get(userId, id); // Nothing to take away, or nothing that they may know about
  }
}
