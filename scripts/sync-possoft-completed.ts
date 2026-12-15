import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { AppDataSource } from '../src/database/data-source';
import { readDump } from '../src/modules/possoft-import/dump-reader';
import {
  POSSOFT_COMPLETED_TABLES,
  syncCompletedAppointments,
  type CompletedSyncRow,
} from '../src/modules/possoft-import/sync-completed';

function argument(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

function print(title: string, rows: CompletedSyncRow[]) {
  console.log(`\n${title}: ${rows.length}`);
  for (const r of rows) {
    const moved = r.possoftDate === r.date ? '' : ` (posSoft date ${r.possoftDate ?? 'missing'})`;
    console.log(`  APP#${r.appointmentNo}  posSoft #${r.appId}  ${r.date}${moved}  ${r.patient}`);
  }
}

async function main() {
  const file = argument('file');
  const dryRun = process.argv.includes('--dry-run');
  if (!file || !existsSync(file)) throw new Error('Pass the posSoft export: --file /path/to/latest.sql');
  const dump = await readDump(file, POSSOFT_COMPLETED_TABLES);

  await AppDataSource.initialize();
  try {
    const summary = await syncCompletedAppointments(AppDataSource, dump, { dryRun });
    console.log(
      `Completed in posSoft: ${summary.completedInPossoft}, still booked here: ${summary.bookedHere}`,
    );
    print(dryRun ? 'Will be completed' : 'Completed', summary.completed);
    print('Left alone, status was changed in this system', summary.changedHere);
    print('Left alone, the date is different', summary.differentDate);
    console.log(`\nConsultations completed with them: ${summary.consultationsCompleted}`);
    console.log(dryRun ? 'Dry run: nothing was saved.' : 'Saved.');
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Sync failed:', err);
  process.exit(1);
});
