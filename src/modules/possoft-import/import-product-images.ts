import { readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DataSource } from 'typeorm';
import { BUCKETS, putObject } from '../../lib/storage';
import type { DumpRow, DumpTables } from './dump-reader';
import { deterministicId, isActive, text } from './possoft-values';

export const POSSOFT_IMAGE_TABLES = ['products', 'bundles'];

const CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

type Kind = 'products' | 'bundles';

export interface ProductImagesSummary {
  products: number;
  bundles: number;
  filesUploaded: number;
  skipped: { noPosSoftImage: number; filesMissing: number; filesWrongType: number };
  missingFiles: string[];
}

interface Target {
  id: string;
  name: string;
  code: string;
}

const nameKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const extensionOf = (name: string) => (name.split('.').pop() ?? '').toLowerCase();

function imagesByName(rows: DumpRow[], nameColumn: string, imageColumn: string, idColumn: string) {
  const latest = new Map<string, { file: string; id: number }>();
  for (const row of rows) {
    if (!isActive(row)) continue;
    const file = text(row[imageColumn]);
    const key = nameKey(text(row[nameColumn]));
    if (!file || !key) continue;
    const id = Number(text(row[idColumn])) || 0;
    const current = latest.get(key);
    if (!current || id > current.id) latest.set(key, { file, id });
  }
  return new Map([...latest].map(([key, value]) => [key, value.file]));
}

async function targetsWithoutImage(source: DataSource, kind: Kind) {
  return (await source.query(
    `SELECT t.id, t.name, b.code FROM ${kind} t JOIN branches b ON b.id = t.branch_id
      WHERE t.deleted_at IS NULL AND t.image_path IS NULL`,
  )) as Target[];
}

export async function importProductImages(
  source: DataSource,
  dump: DumpTables,
  options: { filesDir: string; dryRun?: boolean; onProgress?: (message: string) => void },
): Promise<ProductImagesSummary> {
  const report = options.onProgress ?? (() => {});
  const summary: ProductImagesSummary = {
    products: 0,
    bundles: 0,
    filesUploaded: 0,
    skipped: { noPosSoftImage: 0, filesMissing: 0, filesWrongType: 0 },
    missingFiles: [],
  };
  const onDisk = new Map(readdirSync(options.filesDir).map((name) => [name.toLowerCase(), name]));
  const images: Record<Kind, Map<string, string>> = {
    products: imagesByName(dump.get('products') ?? [], 'prod_name', 'prod_image', 'prod_id'),
    bundles: imagesByName(dump.get('bundles') ?? [], 'bundle_name', 'bundle_prod_image', 'bundle_id'),
  };
  const uploaded = new Map<string, string>();
  const missing = new Set<string>();

  for (const kind of ['products', 'bundles'] as const) {
    for (const target of await targetsWithoutImage(source, kind)) {
      const file = images[kind].get(nameKey(target.name));
      if (!file) {
        summary.skipped.noPosSoftImage += 1;
        continue;
      }
      const contentType = CONTENT_TYPES[extensionOf(file)];
      if (!contentType) {
        summary.skipped.filesWrongType += 1;
        continue;
      }
      const local = onDisk.get(file.toLowerCase());
      if (!local) {
        summary.skipped.filesMissing += 1;
        missing.add(file);
        continue;
      }
      const uploadKey = `${target.code}/${kind}/${file}`;
      let objectPath = uploaded.get(uploadKey);
      if (!objectPath) {
        objectPath = `${target.code}/${kind}/possoft-${deterministicId(uploadKey)}.${extensionOf(file)}`;
        if (!options.dryRun) {
          await putObject(
            BUCKETS.productImages,
            objectPath,
            await readFile(join(options.filesDir, local)),
            contentType,
          );
        }
        uploaded.set(uploadKey, objectPath);
        summary.filesUploaded += 1;
      }
      if (!options.dryRun) {
        await source.query(
          `UPDATE ${kind} SET image_path = $1, updated_at = now() WHERE id = $2 AND image_path IS NULL`,
          [objectPath, target.id],
        );
      }
      summary[kind] += 1;
    }
    report(`${kind}: ${summary[kind]} got an image`);
  }
  summary.missingFiles = [...missing].sort();
  return summary;
}
