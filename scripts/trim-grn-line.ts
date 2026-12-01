import 'reflect-metadata';
import { AppDataSource } from '../src/database/data-source';
import { trimGrnLine } from '../src/modules/inventory/trim-grn-line';

function argument(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

function serialRange(from: string, to: string) {
  const match = (s: string) => /^([A-Z]+-)(\d+)$/.exec(s);
  const a = match(from);
  const b = match(to);
  if (!a || !b || a[1] !== b[1]) throw new Error('Pass a label range like --from DSM-003187 --to DSM-003194');
  const width = a[2]!.length;
  const serials: string[] = [];
  for (let n = Number(a[2]); n <= Number(b[2]); n += 1)
    serials.push(`${a[1]}${String(n).padStart(width, '0')}`);
  return serials;
}

async function main() {
  const grnNo = argument('grn');
  const from = argument('from');
  const to = argument('to');
  const by = argument('by');
  const dryRun = process.argv.includes('--dry-run');
  if (!grnNo || !from || !to || !by)
    throw new Error(
      'Usage: --grn <GRN no> --from <first label> --to <last label> --by <super admin username>',
    );

  await AppDataSource.initialize();
  try {
    const [admin] = (await AppDataSource.query(
      `SELECT id FROM staff_profiles WHERE username = $1 AND role = 'super_admin' AND deleted_at IS NULL`,
      [by],
    )) as { id: string }[];
    if (!admin) throw new Error(`${by} is not a Super Admin`);
    const summary = await trimGrnLine(AppDataSource, {
      grnNo,
      serials: serialRange(from, to),
      actor: { userId: admin.id, role: 'super_admin', branchId: null, isSuperAdmin: true, ip: null },
      dryRun,
    });
    console.log(JSON.stringify(summary, null, 2));
    console.log(dryRun ? 'Dry run: nothing was saved.' : `${grnNo} corrected and the labels removed.`);
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Correcting the GRN failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
