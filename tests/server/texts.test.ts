import zlib from 'node:zlib';
import type { INestApplicationContext } from '@nestjs/common';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, SearchResults } from '@dainas/shared-types';
import { loadConfig } from '../../apps/api/src/config';
import { TextsService } from '../../apps/api/src/modules/files/texts.service';
import { createWorker } from '../../apps/api/src/worker';
import { call, machine, type Machine, newest, sha } from '../helpers/machine';
import type { Person } from '../helpers/test-server';

/** As Office programs write it: packed parts, and a list of them at the end. */
function office(parts: Record<string, string>): Buffer {
  const files: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(parts)) {
    const data = zlib.deflateRawSync(text);
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0);
    about.writeUInt16LE(8, 4);
    about.writeUInt32LE(zlib.crc32(text), 10);
    about.writeUInt32LE(data.length, 14);
    about.writeUInt32LE(Buffer.byteLength(text), 18);
    about.writeUInt16LE(name.length, 22);
    files.push(Buffer.from('PK\x03\x04'), about, Buffer.from(name), data);
    const end = Buffer.alloc(14);
    end.writeUInt32LE(at, 10);
    list.push(Buffer.from('PK\x01\x02\x14\x00'), about, end, Buffer.from(name));
    at += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(list);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(Object.keys(parts).length, 4);
  end.writeUInt16LE(Object.keys(parts).length, 6);
  end.writeUInt32LE(directory.length, 8);
  end.writeUInt32LE(at, 12);
  return Buffer.concat([...files, directory, Buffer.from('PK\x05\x06'), end]);
}

describe('Search inside files', () => {
  let m: Machine;
  let app: INestApplicationContext;
  let texts: TextsService;
  let tom: Person;
  let lena: Person;
  beforeAll(async () => {
    m = await machine(['admin', 'tom', 'lena']);
    [tom, lena] = [await m.server.signIn('tom'), await m.server.signIn('lena')];
    app = await createWorker(loadConfig({ nodeEnv: 'test', databaseUrl: m.server.storage.databaseUrl, dataDir: m.server.storage.dataDir, reservedDiskBytes: 0 }));
    await app.init();
    texts = app.get(TextsService);
  });
  afterAll(async () => {
    await app.close();
    await m.close();
  });

  const put = async (p: Person, name: string, content: Buffer | string, more: object = {}): Promise<FileItem> => {
    const data = Buffer.from(content);
    const { id } = (await call(p, 'post', '/uploads', { parentId: null, name, size: data.length, ...more }).expect(201)).body;
    if (data.length) await call(p, 'put', `/uploads/${id}?offset=0`).set('Content-Type', 'application/octet-stream').send(data).expect(200);
    return (await call(p, 'post', `/uploads/${id}/complete`, { sha256: sha(data) }).expect(200)).body;
  };
  const readAll = async () => {
    for (let i = 0; i < 100; i += 1) if (!(await texts.step())) return;
    throw new Error('Reading does not come to an end.');
  };
  const search = async (p: Person, q: string, more = '') => (await call(p, 'get', `/search?q=${encodeURIComponent(q)}${more}`).expect(200)).body as SearchResults;
  const found = async (p: Person, q: string, more = '') => (await search(p, q, more)).items.map((i) => i.name);
  const rows = async (sql: string, params: unknown[] = []) => (await m.server.storage.pool.query(sql, params)).rows;

  it('finds words in texts, whatever the script, and says that it was inside', async () => {
    await put(tom, 'letter.txt', 'The Quarterly report of Müller for வணக்கம் சென்னை, 4711.');
    await put(tom, 'quarterly.txt', 'nothing');
    expect((await search(tom, 'quarterly')).reading).toBe(true);
    await readAll();
    const res = await search(tom, 'quarterly');
    expect(res.reading).toBe(false);
    expect(res.items.map((i) => [i.name, i.inside ?? false])).toEqual([['quarterly.txt', false], ['letter.txt', true]]);
    for (const q of ['müller', 'MÜLLER', 'quarter', 'report 4711', '4711 report', 'வணக்கம்', 'சென்னை', 'சென்']) expect([q, await found(tom, q)]).toContainEqual(expect.arrayContaining(['letter.txt']));
    for (const q of ['uarterly report', 'report missing', 'm', '!!', "' | 'x", 'report & !x', ':*', '\\']) expect([q, (await found(tom, q)).includes('letter.txt')]).toEqual([q, false]);
    expect(await found(tom, 'report', '&type=document')).toEqual(['letter.txt']);
    expect(await found(tom, 'report', '&type=image')).toEqual([]);
    expect(await found(lena, 'quarterly')).toEqual([]);
  });

  it('reads Word, Excel, PowerPoint, OpenDocument, HTML and old encodings', async () => {
    const w = (body: string) => `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${body}</w:body></w:document>`;
    const p = (...runs: string[]) => `<w:p>${runs.map((t) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`).join('')}</w:p>`;
    await put(tom, 'w.docx', office({ 'word/document.xml': w(`${p('contr', 'act')}${p('Smith &amp; S&#246;hne')}<w:p><w:del><w:r><w:delText>withdrawn</w:delText></w:r></w:del></w:p>`), 'word/header1.xml': w(p('letterhead')) }));
    await put(tom, 'x.xlsx', office({ 'xl/workbook.xml': '<workbook><sheets><sheet name="Turnover" sheetId="1"/></sheets></workbook>', 'xl/sharedStrings.xml': '<sst><si><t>supplier</t></si><si><r><t>half</t></r><r><t>way</t></r></si></sst>', 'xl/worksheets/sheet1.xml': '<worksheet><c r="A1" t="s"><v>70001</v></c><c r="B1"><f>SUMFORMULA</f><v>80002</v></c><c r="C1"/><c r="D1" t="inlineStr"><is><t>inlined</t></is></c></worksheet>' }));
    await put(tom, 'p.pptx', office({ 'ppt/presentation.xml': '<p/>', 'ppt/slides/slide1.xml': '<p:sld><a:p><a:t>road</a:t><a:t>map</a:t></a:p><a:p><a:t>second</a:t></a:p></p:sld>', 'ppt/notesSlides/notesSlide1.xml': '<a:p><a:t>whispered</a:t></a:p>' }));
    await put(tom, 'o.odt', office({ mimetype: 'application/vnd.oasis.opendocument.text', 'content.xml': '<office:text><text:p>free<text:span>dom</text:span><text:tab/>tabbed</text:p><text:h>heading</text:h></office:text>' }));
    await put(tom, 'h.html', '<!doctype html><style>stylish{}</style><p>visi<b>ble</b></p><p>apart</p><script>scripted</script>');
    await put(tom, 'old.txt', Buffer.from('caf\xe9 stra\xdfe', 'latin1'));
    await put(tom, 'wide.txt', Buffer.from('\ufeffsixteenbits', 'utf16le'));
    await readAll();
    for (const [q, name] of [['contract', 'w.docx'], ['söhne', 'w.docx'], ['letterhead', 'w.docx'], ['turnover', 'x.xlsx'], ['supplier', 'x.xlsx'], ['halfway', 'x.xlsx'], ['80002', 'x.xlsx'], ['inlined', 'x.xlsx'], ['roadmap second', 'p.pptx'], ['whispered', 'p.pptx'], ['freedom tabbed heading', 'o.odt'], ['visible apart', 'h.html'], ['café straße', 'old.txt'], ['sixteenbits', 'wide.txt']] as const) {
      expect([q, await found(tom, q)]).toEqual([q, [name]]);
    }
    for (const q of ['withdrawn', '70001', 'sumformula', 'stylish', 'scripted']) expect([q, await found(tom, q)]).toEqual([q, []]);
  });

  it('reads PDF files, also Tamil ones that hold the letters as they are drawn', async () => {
    const browser = await chromium.launch();
    const page = await browser.newPage();
    await page.setContent('<p>office efficiency</p><p>வணக்கம் சென்னை கொண்டு போகும்</p><p style="break-before: page">last page</p>');
    const pdf = await page.pdf();
    await browser.close();
    await put(tom, 'print.pdf', pdf);
    await readAll();
    for (const q of ['office', 'efficiency', 'last', 'வணக்கம்', 'சென்னை', 'கொண்டு', 'போகும்']) expect([q, (await found(tom, q)).includes('print.pdf')]).toEqual([q, true]);
  });

  it('shows only what this person can open, and nothing from the trash or older versions', async () => {
    const outer = String((await call(tom, 'post', '/files/folders', { parentId: null, name: 'outer' }).expect(201)).body.id);
    const file = await put(tom, 'plan.txt', 'treasure island', { parentId: outer });
    await put(tom, 'beside.txt', 'treasure chest');
    await readAll();
    expect(await found(lena, 'treasure')).toEqual([]);
    const share = (await call(tom, 'post', '/shares', { kind: 'person', itemId: outer, userId: lena.id, rights: 'view' }).expect(201)).body;
    expect((await search(lena, 'treasure')).items).toMatchObject([{ name: 'plan.txt', by: 'tom', inside: true }]);
    await call(tom, 'delete', `/shares/${share.id}`).expect(204);
    expect(await found(lena, 'treasure')).toEqual([]);

    await put(tom, 'plan.txt', 'nothing left', { parentId: outer, replaces: file.versionId });
    await readAll();
    expect(await found(tom, 'treasure island')).toEqual([]);
    expect(await found(tom, 'nothing left')).toEqual(['plan.txt']);
    await call(tom, 'delete', `/files/${outer}`).expect(204);
    expect(await found(tom, 'nothing left')).toEqual([]);
    const { rows: [{ hash }] } = await m.server.storage.pool.query(`SELECT blob_hash AS hash FROM versions WHERE id = (SELECT version_id FROM nodes WHERE id = $1)`, [file.id]);
    await call(tom, 'delete', `/trash/${outer}`).expect(200);
    expect(await rows('SELECT 1 FROM texts WHERE hash = $1', [hash])).toEqual([]);
  });

  it('takes files with a new ending, and finds by itself what nobody has noted', async () => {
    const file = await put(tom, 'data.bin', 'renamed content');
    await readAll();
    expect(await found(tom, 'renamed')).toEqual([]);
    await call(tom, 'patch', `/files/${file.id}`, { name: 'data.txt' }).expect(200);
    await readAll();
    expect(await found(tom, 'renamed')).toEqual(['data.txt']);
    await rows('DELETE FROM texts');
    await texts.sweep();
    expect(await rows(`SELECT 1 FROM texts t JOIN versions v ON v.blob_hash = t.hash WHERE v.mime_type LIKE 'image/%'`)).toEqual([]);
    await readAll();
    expect(await found(tom, 'renamed')).toEqual(['data.txt']);
  });

  it('goes on after files that are broken, hang, or want all memory', async () => {
    const bad = [
      await put(tom, 'broken.docx', Buffer.from('PK\x03\x04broken')),
      await put(tom, 'broken.pdf', '%PDF-1.7 nothing'),
      await put(tom, 'binary.txt', Buffer.from([65, 0, 66])),
      await put(tom, 'empty.txt', ''),
      // 1 GB when it is unpacked
      await put(tom, 'bomb.docx', office({ 'word/document.xml': `<w:p>${' '.repeat(200_000_000)}</w:p>` })),
      await put(tom, 'brackets.html', `<html>${'<script>'.repeat(100_000)}`)
    ];
    const fine = await put(tom, 'fine.txt', 'survivor');
    await readAll();
    expect(await found(tom, 'survivor')).toEqual([fine.name]);
    const { length } = await rows('SELECT 1 FROM texts WHERE hash = ANY($1::text[]) AND read_at IS NOT NULL AND words IS NULL', [bad.map((b) => b.sha256)]);
    expect(length).toBe(bad.length);

    const long = `too slow ${Array.from({ length: 400_000 }, (_, i) => i.toString(36)).join(' ')}`;
    const slow = await put(tom, 'slow.txt', long);
    texts.helpers.withinMs = 0;
    await readAll();
    texts.helpers.withinMs = 30_000;
    expect(await rows('SELECT words, tries FROM texts WHERE hash = $1', [slow.sha256])).toEqual([{ words: null, tries: 3 }]);
    // The same content once more is another chance
    await put(tom, 'slow again.txt', long);
    await readAll();
    expect((await found(tom, 'too slow')).sort()).toEqual(['slow again.txt', 'slow.txt']);
  });

  it('does not blame the files when the reader does not start', async () => {
    const file = await put(tom, 'waits.txt', 'patience');
    texts.helpers.stop();
    texts.helpers.stopped = false;
    await expect.poll(() => texts.helpers.all.size, { timeout: 5000 }).toBe(0);
    const { program } = texts.helpers;
    texts.helpers.program = '/nowhere.js';
    await expect(texts.step()).rejects.toThrow();
    texts.helpers.program = program;
    expect(await rows('SELECT tries, read_at FROM texts WHERE hash = $1', [file.sha256])).toEqual([{ tries: 0, read_at: null }]);
    await readAll();
    expect(await found(tom, 'patience')).toEqual(['waits.txt']);
  });

  it('is not part of a backup, and works after going back to one', async () => {
    await put(tom, 'old story.txt', 'dinosaur');
    await readAll();
    expect(await m.job(m.admin, 'post', '/admin/backups')).toMatchObject({ state: 'done' });
    await call(tom, 'delete', `/files/${(await search(tom, 'dinosaur')).items[0]!.id}`).expect(204);
    await call(tom, 'delete', '/trash').expect(200);
    const kept = await rows('SELECT hash FROM texts WHERE words IS NOT NULL');
    expect(await m.job(m.admin, 'post', '/admin/restores', { name: await newest(m) })).toMatchObject({ state: 'done' });
    expect(await rows('SELECT 1 FROM restored_copy.texts')).toEqual([]);
    expect(await m.job(m.admin, 'post', '/admin/restores/copy/promote', { confirm: 'localhost:4200' })).toMatchObject({ state: 'done', error: null });
    tom = await m.server.signIn('tom');
    // What was known stays known
    expect((await rows('SELECT hash FROM texts WHERE words IS NOT NULL')).length).toBe(kept.length);
    await texts.sweep();
    await readAll();
    expect(await found(tom, 'dinosaur')).toEqual(['old story.txt']);
  });
});
