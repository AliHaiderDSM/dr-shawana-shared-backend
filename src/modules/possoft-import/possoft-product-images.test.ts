import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { truncateAllTables } from '../../../tests/helpers/db';
import { AppDataSource } from '../../database/data-source';
import { readDump } from './dump-reader';
import { POSSOFT_IMAGE_TABLES, importProductImages } from './import-product-images';

function table(name: string, columns: string[], rows: (string | number)[][]): string {
  const create = `CREATE TABLE \`${name}\` (\n${columns.map((c) => `  \`${c}\` text`).join(',\n')}\n) ENGINE=InnoDB;`;
  const values = rows
    .map((row) => `(${row.map((v) => (typeof v === 'number' ? v : `'${String(v)}'`)).join(',')})`)
    .join(',\n');
  return `${create}\nINSERT INTO \`${name}\` VALUES\n${values};\n`;
}

describe('posSoft product images import', () => {
  const fake = installFakeSupabase();
  let dir: string;
  let filesDir: string;
  let file: string;
  const ids: Record<string, string> = {};

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'possoft-img-'));
    filesDir = join(dir, 'pos-img');
    mkdirSync(filesDir);
    writeFileSync(join(filesDir, 'collagen-new.png'), Buffer.from('PNG-COLLAGEN'));
    writeFileSync(join(filesDir, 'bundle.jpg'), Buffer.from('JPG-BUNDLE'));
    file = join(dir, 'pos.sql');
    writeFileSync(
      file,
      [
        table(
          'products',
          ['prod_id', 'prod_name', 'prod_image', 'close'],
          [
            [1, 'Collagen', 'collagen-old.png', 1],
            [2, 'Collagen', 'collagen-new.png', 1],
            [3, 'Book', 'book.png', 1],
            [4, 'Serenogest', 'serenogest.png', 1],
            [5, 'Vitamin D3+ K2', '', 1],
          ],
        ),
        table(
          'bundles',
          ['bundle_id', 'bundle_name', 'bundle_prod_image', 'close'],
          [[1, 'Skin Bundle', 'bundle.jpg', 1]],
        ),
      ].join('\n'),
    );
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  beforeEach(async () => {
    await truncateAllTables();
    fake.objects.clear();
    const [branch] = (await AppDataSource.query(
      `INSERT INTO branches (name, code, city, kind, status) VALUES ('DSM Lahore','LHR','Lahore','branch','active') RETURNING id`,
    )) as { id: string }[];
    const [category] = (await AppDataSource.query(
      `INSERT INTO categories (branch_id, name) VALUES ($1, 'Vitamin') RETURNING id`,
      [branch!.id],
    )) as { id: string }[];
    for (const [name, image] of [
      ['Collagen', null],
      ['Book', 'LHR/products/own.png'],
      ['Serenogest', null],
      ['Vitamin D3+ K2', null],
    ] as const) {
      const [row] = (await AppDataSource.query(
        `INSERT INTO products (branch_id, name, category_id, image_path) VALUES ($1, $2, $3, $4) RETURNING id`,
        [branch!.id, name, category!.id, image],
      )) as { id: string }[];
      ids[name] = row!.id;
    }
    const [bundle] = (await AppDataSource.query(
      `INSERT INTO bundles (branch_id, name) VALUES ($1, 'skin bundle') RETURNING id`,
      [branch!.id],
    )) as { id: string }[];
    ids.bundle = bundle!.id;
  });

  const imageOf = async (table: 'products' | 'bundles', id: string) =>
    (
      (await AppDataSource.query(`SELECT image_path FROM ${table} WHERE id = $1`, [id])) as {
        image_path: string | null;
      }[]
    )[0]?.image_path ?? null;

  it('puts the newest posSoft image on products and bundles that have none, and keeps the rest', async () => {
    const dump = await readDump(file, POSSOFT_IMAGE_TABLES);

    const dry = await importProductImages(AppDataSource, dump, { filesDir, dryRun: true });
    expect(dry).toMatchObject({ products: 1, bundles: 1 });
    expect(fake.objects.size).toBe(0);
    expect(await imageOf('products', ids.Collagen!)).toBeNull();

    const summary = await importProductImages(AppDataSource, dump, { filesDir });
    expect(summary).toMatchObject({
      products: 1,
      bundles: 1,
      filesUploaded: 2,
      skipped: { noPosSoftImage: 1, filesMissing: 1, filesWrongType: 0 },
      missingFiles: ['serenogest.png'],
    });
    const collagen = await imageOf('products', ids.Collagen!);
    expect(collagen).toMatch(/^LHR\/products\/possoft-.+\.png$/);
    expect(fake.objects.get(`product-images/${collagen}`)?.body.toString()).toBe('PNG-COLLAGEN');
    expect(await imageOf('products', ids.Book!)).toBe('LHR/products/own.png');
    expect(await imageOf('products', ids.Serenogest!)).toBeNull();
    expect(await imageOf('bundles', ids.bundle!)).toMatch(/^LHR\/bundles\/possoft-.+\.jpg$/);

    const again = await importProductImages(AppDataSource, dump, { filesDir });
    expect(again).toMatchObject({ products: 0, bundles: 0, filesUploaded: 0 });
  });
});
