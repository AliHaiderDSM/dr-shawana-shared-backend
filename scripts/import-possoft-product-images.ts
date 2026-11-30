import 'reflect-metadata';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { AppDataSource } from '../src/database/data-source';
import { readDump } from '../src/modules/possoft-import/dump-reader';
import {
  POSSOFT_IMAGE_TABLES,
  importProductImages,
} from '../src/modules/possoft-import/import-product-images';

function argument(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const file = argument('file');
  const filesDir = argument('files');
  const dryRun = process.argv.includes('--dry-run');
  if (!file || !existsSync(file))
    throw new Error('Pass the posSoft data export: --file /path/to/pos_dsm.sql');
  if (!filesDir || !existsSync(filesDir) || !statSync(filesDir).isDirectory())
    throw new Error('Pass the folder that holds the posSoft images: --files /path/to/pos-img');

  const dump = await readDump(file, POSSOFT_IMAGE_TABLES);
  await AppDataSource.initialize();
  try {
    const summary = await importProductImages(AppDataSource, dump, {
      dryRun,
      filesDir,
      onProgress: (message) => console.log(message),
    });
    const { missingFiles, ...printable } = summary;
    console.log(JSON.stringify(printable, null, 2));
    if (missingFiles.length > 0) {
      writeFileSync('missing-product-images.txt', missingFiles.join('\n') + '\n');
      console.log(
        `${missingFiles.length} image file(s) are not in --files. The list is in missing-product-images.txt: download them from posSoft pos-img into the folder and run again.`,
      );
    }
    console.log(dryRun ? 'Dry run: nothing was uploaded or saved.' : 'Product and bundle images saved.');
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Product image import failed:', err);
  process.exit(1);
});
