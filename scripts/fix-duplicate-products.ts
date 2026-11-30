import 'reflect-metadata';
import { AppDataSource } from '../src/database/data-source';
import { fixDuplicateProducts } from '../src/modules/possoft-import/fix-duplicate-products';

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  await AppDataSource.initialize();
  try {
    const summary = await fixDuplicateProducts(AppDataSource, { dryRun });
    for (const r of summary.retired) console.log(`retire  ${r.branch}  ${r.name}  (keep ${r.keptId})`);
    for (const r of summary.leftWithStock)
      console.log(`LEFT    ${r.branch}  ${r.name}  still holds ${r.stock}: move it by hand, then run again`);
    console.log(
      JSON.stringify(
        { retired: summary.retired.length, leftWithStock: summary.leftWithStock.length },
        null,
        2,
      ),
    );
    console.log(dryRun ? 'Dry run: nothing was saved.' : 'Duplicate branch products retired.');
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Fixing duplicate products failed:', err);
  process.exit(1);
});
