import 'reflect-metadata';
import { parseArgs } from 'node:util';
import { AppDataSource } from '../src/database/data-source';
import { moveDoctorToBranch } from '../src/modules/doctors/move-doctor-branch';

async function main() {
  const { values } = parseArgs({
    options: {
      doctor: { type: 'string' },
      to: { type: 'string' },
      from: { type: 'string' },
      apply: { type: 'boolean', default: false },
    },
  });
  if (!values.doctor || !values.to)
    throw new Error('Use --doctor "<name or id>" --to <branch code> [--from <branch code>] [--apply]');
  await AppDataSource.initialize();
  try {
    const result = await moveDoctorToBranch(AppDataSource, {
      doctor: values.doctor,
      to: values.to,
      from: values.from,
      apply: values.apply,
      onProgress: (message) => console.log(message),
    });
    console.log(result.saved ? 'Done.' : 'Preview only: nothing was saved. Add --apply to save.');
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Move failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
