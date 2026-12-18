import 'reflect-metadata';
import { AppDataSource } from '../src/database/data-source';
import { syncCopyNames } from '../src/modules/products/copy-names';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  await AppDataSource.initialize();
  try {
    const result = await syncCopyNames(AppDataSource, { dryRun });
    console.log(JSON.stringify(result, null, 2));
    console.log(
      dryRun ? 'Dry run: nothing was saved.' : 'Branch product names now match the Main Warehouse.',
    );
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Fix failed:', err);
  process.exit(1);
});
