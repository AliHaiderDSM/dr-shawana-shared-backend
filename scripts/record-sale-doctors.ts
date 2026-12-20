import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { AppDataSource } from '../src/database/data-source';
import { recordSaleDoctors } from '../src/modules/doctors/record-sale-doctors';

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: 'boolean', default: false },
      'fill-empty': { type: 'boolean', default: false },
    },
  });
  await AppDataSource.initialize();
  try {
    const result = await recordSaleDoctors(AppDataSource, {
      apply: values.apply,
      fillEmpty: values['fill-empty'],
    });
    console.table(result.doctors);
    console.log(`old sales that get one doctor: ${result.recorded}`);
    if (values['fill-empty'])
      console.log(`sales saved as "No doctor" that get the doctor of the last visit: ${result.filled}`);
    console.log(`sales counted for more than one doctor until now: ${result.countedTwice}`);
    console.log(`old sales left without a doctor (the patient has no visit): ${result.withoutVisit}`);
    console.log(`commission of all doctors: ${result.commissionBefore} -> ${result.commissionAfter}`);
    console.log(result.saved ? 'Done.' : 'Preview only: nothing was saved. Add --apply to save.');
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
