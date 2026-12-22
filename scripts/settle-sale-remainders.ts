import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { AppDataSource } from '../src/database/data-source';
import { settleSaleRemainders } from '../src/modules/sales/settle-sale-remainders';

async function main() {
  const { values } = parseArgs({
    options: {
      invoices: { type: 'string' },
      max: { type: 'string', default: '500' },
      apply: { type: 'boolean', default: false },
    },
  });
  if (!values.invoices) throw new Error('Use --invoices LHR-000001,LHR-000002 [--max 500] [--apply]');
  if (!/^\d+(\.\d{1,2})?$/.test(values.max)) throw new Error('--max must be an amount, for example 500');
  await AppDataSource.initialize();
  try {
    const rows = await settleSaleRemainders(AppDataSource, {
      invoices: values.invoices.split(','),
      maxRemaining: values.max,
      apply: values.apply,
    });
    console.table(rows);
    const settled = rows.filter((r) => r.result !== 'skipped').length;
    console.log(
      values.apply
        ? `Done: ${settled} sale(s) are now paid.`
        : `Preview only: ${settled} sale(s) would be paid. Nothing was saved. Add --apply to save.`,
    );
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Settling failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
