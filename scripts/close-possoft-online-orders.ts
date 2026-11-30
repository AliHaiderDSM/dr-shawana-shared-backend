import 'reflect-metadata';
import { AppDataSource } from '../src/database/data-source';
import { closeOldOnlineOrders } from '../src/modules/possoft-import/close-old-orders';

function argument(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const until = argument('until');
  const dryRun = process.argv.includes('--dry-run');
  if (!until || !/^\d{4}-\d{2}-\d{2}$/.test(until))
    throw new Error('Pass the last booking day to close: --until YYYY-MM-DD');

  await AppDataSource.initialize();
  try {
    const summary = await closeOldOnlineOrders(AppDataSource, until, { dryRun });
    console.log(JSON.stringify({ ...summary, leftForScanning: summary.leftForScanning.length }, null, 2));
    if (summary.leftForScanning.length) {
      console.log('Orders booked in this system are left pending; dispatch them by scanning:');
      for (const o of summary.leftForScanning) console.log(`  ${o.date}  ${o.code}  ${o.invoiceNo}`);
    }
    console.log(
      dryRun
        ? 'Dry run: nothing was saved.'
        : `Imported online orders booked up to ${until} are marked delivered on their booking day.`,
    );
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Closing old orders failed:', err);
  process.exit(1);
});
