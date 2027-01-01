import { Inject, Injectable } from '@nestjs/common';
import { ChangeContactSchema, type ContactDetails, type ContactEntry, CreateContactSchema, RemoveEntrySchema } from '@dainas/shared-types';
import { conflict } from '../../common/errors';
import { changeCard, detailsOf, newCard, readCard, write } from './cards';
import { CollectionsService, type Entry } from './collections.service';

/** Contacts as the pages show them. The cards themselves stay vCards. */
@Injectable()
export class ContactsService {
  constructor(@Inject(CollectionsService) private readonly collections: CollectionsService) {}

  /** Everybody, by name. Without groups, which other programs keep as cards too. */
  list(userId: string): Promise<{ items: ContactEntry[]; incomplete: boolean }> {
    return this.collections.contacts(userId);
  }

  private shown(entry: Entry): ContactDetails {
    return { id: entry.id, bookId: entry.collectionId, version: entry.version, ...detailsOf(readCard(entry.data)) };
  }
  async get(userId: string, id: string): Promise<ContactDetails> {
    return this.shown(await this.collections.entry(userId, 'contact', id));
  }

  async create(userId: string, body: unknown): Promise<ContactDetails> {
    const { bookId, ...fields } = CreateContactSchema.parse(body);
    const card = newCard();
    changeCard(card, { bookId, ...fields });
    return this.shown(await this.collections.hold(userId, 'contacts', bookId, (tx, held) => this.collections.put(tx, held, `${card.uid}.vcf`, write(card.root), null)));
  }

  async change(userId: string, id: string, body: unknown): Promise<ContactDetails> {
    const { version, ...fields } = ChangeContactSchema.parse(body);
    const old = await this.collections.entry(userId, 'contact', id);
    if (old.version !== version) conflict('CHANGED_MEANWHILE', 'This was changed in the meantime. Load it again, so that nothing gets lost.');
    const card = readCard(old.data);
    changeCard(card, fields);
    const moving = fields.bookId !== old.collectionId;
    return this.shown(
      await this.collections.hold(userId, 'contacts', moving ? [old.collectionId, fields.bookId] : old.collectionId, async (tx, from, all) => {
        if (moving) await this.collections.drop(tx, from, old.name, version);
        return this.collections.put(tx, moving ? all[1]! : from, old.name, write(card.root), moving ? null : version);
      })
    );
  }

  async remove(userId: string, id: string, body: unknown): Promise<void> {
    const { version } = RemoveEntrySchema.parse(body);
    const old = await this.collections.entry(userId, 'contact', id);
    await this.collections.hold(userId, 'contacts', old.collectionId, (tx, held) => this.collections.drop(tx, held, old.name, version));
  }
}
