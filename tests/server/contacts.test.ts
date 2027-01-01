import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ContactDetails } from '@dainas/shared-types';
import { call } from '../helpers/machine';
import { type Person, startServer, type TestServer } from '../helpers/test-server';
import { changeCard, detailsOf, readCard, write } from '../../apps/api/src/modules/work/cards';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const APPLE = [
  'BEGIN:VCARD', 'VERSION:3.0', 'PRODID:-//Apple Inc.//iOS//EN', 'N:Sato;Lena;M.;Dr.;', 'FN:Dr. Lena M. Sato', 'ORG:Studio North;Design', 'TITLE:Architect', 'item1.EMAIL;type=INTERNET;type=pref:lena@example.com', 'item1.X-ABLabel:_$!<Studio>!$_',
  'EMAIL;type=INTERNET;type=HOME:l@home.example', 'TEL;type=CELL;type=VOICE;type=pref:+44 7700 900123', 'item2.ADR;type=WORK:;;12 Harbour Lane;Bristol;;BS1;UK', 'item2.X-ABADR:gb', 'BDAY;X-APPLE-OMIT-YEAR=1604:1604-05-04',
  `PHOTO;ENCODING=b;TYPE=PNG:${PNG}`, 'X-SOCIALPROFILE;type=twitter:https://example.com/lena', 'UID:lena-1', 'END:VCARD', ''
].join('\r\n');

describe('Contacts', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  let book: string;

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
    book = (await call(tom, 'get', '/address-books').expect(200)).body.items[0].id;
  });
  afterAll(() => server.close());

  const input = (c: ContactDetails) => {
    const { key: _, ...rest } = { key: 0, bookId: book, given: c.given, family: c.family, company: c.company, job: c.job, birthday: c.birthday, website: c.website, notes: c.notes };
    const plain = <T extends { label: string | null }>(all: T[]) => all.map(({ label: _l, ...x }) => x);
    return { ...rest, emails: plain(c.emails), phones: plain(c.phones), addresses: plain(c.addresses) };
  };

  it('makes, changes, finds and deletes one', async () => {
    const made = (await call(tom, 'post', '/contacts', { bookId: book, given: 'Ann; Mary', family: 'Koval', job: 'Legal', emails: [{ kind: 'work', value: 'ann@example.com' }], birthday: '1985-02-28' }).expect(201)).body as ContactDetails;
    expect(made).toMatchObject({ name: 'Ann; Mary Koval', given: 'Ann; Mary', family: 'Koval', birthday: '1985-02-28', emails: [{ kind: 'work', label: null, value: 'ann@example.com' }], photo: null });
    const list = (await call(tom, 'get', '/contacts').expect(200)).body;
    expect(list).toEqual({ incomplete: false, items: [{ id: made.id, bookId: book, name: 'Ann; Mary Koval', company: '', job: 'Legal', emails: ['ann@example.com'], phones: [] }] });
    const changed = (await call(tom, 'put', `/contacts/${made.id}`, { ...input(made), phones: [{ kind: 'mobile', value: '+91 98400 00000' }], birthday: '--12-31', version: made.version }).expect(200)).body as ContactDetails;
    expect(changed).toMatchObject({ birthday: '--12-31', phones: [{ kind: 'mobile', value: '+91 98400 00000' }], emails: [{ value: 'ann@example.com' }] });
    const late = await call(tom, 'put', `/contacts/${made.id}`, { ...input(made), job: 'x', version: made.version }).expect(409);
    expect(late.body.code).toBe('CHANGED_MEANWHILE');
    await call(tom, 'delete', `/contacts/${made.id}`, { version: made.version }).expect(409);
    await call(tom, 'delete', `/contacts/${made.id}`, { version: changed.version }).expect(204);
    await call(tom, 'get', `/contacts/${made.id}`).expect(404);
  });

  it('refuses somebody without anything, and dates that do not exist', async () => {
    await call(tom, 'post', '/contacts', { bookId: book, job: 'x' }).expect(400);
    for (const birthday of ['2023-02-29', '--13-01', '--02-30', 'May']) await call(tom, 'post', '/contacts', { bookId: book, given: 'A', birthday }).expect(400);
    expect((await call(tom, 'post', '/contacts', { bookId: book, given: 'Leap', birthday: '--02-29' }).expect(201)).body.birthday).toBe('--02-29');
  });

  it('nobody else sees them, and a workspace shares its own', async () => {
    const made = (await call(tom, 'post', '/contacts', { bookId: book, given: 'Private' }).expect(201)).body as ContactDetails;
    for (const [method, body] of [['get', undefined], ['put', { ...input(made), version: made.version }], ['delete', { version: made.version }]] as const) await call(lena, method, `/contacts/${made.id}`, body).expect(404);
    await call(lena, 'post', '/contacts', { bookId: book, given: 'Hers' }).expect(404);
    expect((await call(lena, 'get', '/contacts').expect(200)).body.items).toEqual([]);

    const space = (await call(tom, 'post', '/workspaces', { name: 'Project', kind: 'business' }).expect(201)).body.id;
    await call(tom, 'post', `/workspaces/${space}/members`, { username: 'lena', role: 'member' }).expect(201);
    await call(lena, 'post', '/address-books', { name: 'Clients', spaceId: space }).expect(403);
    const shared = (await call(tom, 'post', '/address-books', { name: 'Clients', spaceId: space }).expect(201)).body.id;
    await call(tom, 'put', `/contacts/${made.id}`, { ...input(made), bookId: shared, version: made.version }).expect(200);
    const seen = (await call(lena, 'get', '/contacts').expect(200)).body.items;
    expect(seen.map((c: { name: string }) => c.name)).toEqual(['Private']);
  });

  it('shows what another app has written', () => {
    expect(detailsOf(readCard(APPLE))).toMatchObject({
      name: 'Dr. Lena M. Sato', given: 'Lena', family: 'Sato', company: 'Studio North', job: 'Architect', birthday: '--05-04', photo: `data:image/png;base64,${PNG}`,
      emails: [{ kind: 'other', label: 'Studio', value: 'lena@example.com' }, { kind: 'home', label: null, value: 'l@home.example' }],
      phones: [{ kind: 'mobile', value: '+44 7700 900123' }], addresses: [{ kind: 'work', street: '12 Harbour Lane', city: 'Bristol', postcode: 'BS1', country: 'UK' }]
    });
    // Nothing that lies elsewhere, and nothing that is no picture
    for (const photo of ['PHOTO;VALUE=uri:https://tracker.example/x.png', 'PHOTO:data:image/svg+xml;base64,PHN2Zz4=', 'PHOTO:data:text/html;base64,PHN2Zz4=', 'PHOTO;ENCODING=b:"><script>']) expect(detailsOf(readCard(APPLE.replace(/PHOTO.*/, photo))).photo).toBeNull();
  });

  it('changes only the lines that are different', () => {
    const change = (work: (c: ReturnType<typeof input>) => void) => {
      const card = readCard(APPLE);
      const next = input({ id: '', bookId: '', version: '', ...detailsOf(card) });
      work(next);
      changeCard(card, next as Parameters<typeof changeCard>[1]);
      const lines = (t: string) => t.replace(/\r\n /g, '').split('\r\n');
      const [before, after] = [lines(APPLE), lines(write(card.root))];
      return { gone: before.filter((l) => !after.includes(l)), added: after.filter((l) => !before.includes(l)) };
    };
    expect(change(() => undefined)).toEqual({ gone: [], added: [] });
    expect(change((c) => (c.emails[0]!.value = 'new@example.com'))).toEqual({ gone: ['item1.EMAIL;type=INTERNET;type=pref:lena@example.com'], added: ['item1.EMAIL;TYPE=INTERNET,pref:new@example.com'] });
    expect(change((c) => (c.emails = [c.emails[1]!])).gone).toEqual(['item1.EMAIL;type=INTERNET;type=pref:lena@example.com', 'item1.X-ABLabel:_$!<Studio>!$_']);
    expect(change((c) => (c.phones[0]!.kind = 'work')).added).toEqual(['TEL;TYPE=VOICE,pref,WORK:+44 7700 900123']);
    expect(change((c) => (c.company = 'South')).added).toEqual(['ORG:South;Design']);
    expect(change((c) => (c.family = 'Sato-Reis')).added).toEqual(['N:Sato-Reis;Lena;M.;Dr.;', 'FN:Dr. Lena M. Sato-Reis']);
    expect(change((c) => (c.birthday = '1990-05-04')).added).toEqual(['BDAY:1990-05-04']);
  });
});
