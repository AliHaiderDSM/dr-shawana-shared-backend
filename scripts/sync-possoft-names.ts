import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { AppDataSource } from '../src/database/data-source';
import { readDump } from '../src/modules/possoft-import/dump-reader';
import { POSSOFT_NAME_SYNC_TABLES, syncPossoftNames } from '../src/modules/possoft-import/sync-names';

function argument(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const oldFile = argument('old');
  const file = argument('file');
  const dryRun = process.argv.includes('--dry-run');
  if (!oldFile || !existsSync(oldFile))
    throw new Error('Pass the already-imported export: --old /path/to/old.sql');
  if (!file || !existsSync(file)) throw new Error('Pass the fresh posSoft export: --file /path/to/new.sql');

  const [oldDump, newDump] = await Promise.all([
    readDump(oldFile, POSSOFT_NAME_SYNC_TABLES),
    readDump(file, POSSOFT_NAME_SYNC_TABLES),
  ]);

  await AppDataSource.initialize();
  try {
    const summary = await syncPossoftNames(AppDataSource, oldDump, newDump, { dryRun });
    console.log(JSON.stringify(summary, null, 2));
    console.log(
      dryRun ? 'Dry run: nothing was saved.' : 'Patient details and entry names synced from posSoft.',
    );
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Name sync failed:', err);
  process.exit(1);
});
