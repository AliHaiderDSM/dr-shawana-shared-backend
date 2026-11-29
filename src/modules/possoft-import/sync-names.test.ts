import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { truncateAllTables } from '../../../tests/helpers/db';
import { AppDataSource } from '../../database/data-source';
import { readDump } from './dump-reader';
import { POSSOFT_NAME_SYNC_TABLES, syncPossoftNames } from './sync-names';

function table(name: string, columns: string[], rows: (string | number)[][]): string {
  const create = `CREATE TABLE \`${name}\` (\n${columns.map((c) => `  \`${c}\` text`).join(',\n')}\n) ENGINE=InnoDB;`;
  const values = rows
    .map((row) => `(${row.map((v) => (typeof v === 'number' ? v : `'${String(v)}'`)).join(',')})`)
    .join(',\n');
  return `${create}\nINSERT INTO \`${name}\` VALUES\n${values};\n`;
}

const CUST_COLS = ['cust_id', 'cust_name', 'cust_phone', 'cust_city', 'cust_age', 'close'];
const USER_COLS = ['wt_id', 'fname', 'lname'];
const APP_COLS = ['app_id', 'entry_by', 'close'];

const dump = (customers: (string | number)[][], users: (string | number)[][]) =>
  [
    table('customers', CUST_COLS, customers),
    table('wt_users', USER_COLS, users),
    table('appointments', APP_COLS, [
      [1, 14, 1],
      [2, 14, 1],
      [3, 15, 1],
    ]),
  ].join('\n');

const OLD = dump(
  [
    [1, 'muhammad abdullah', '03037479992', 'Lahore', '30', 1],
    [2, 'Bravo', '03001110002', 'Lahore', '', 1],
    [3, 'Charlie', '03001110003', 'Lahore', '', 1],
    [4, 'Delta', '03001110004', 'Lahore', '', 1],
    [5, 'Delta Wife', '03001110004', 'Lahore', '', 1],
  ],
  [
    [14, 'zainab', 'Yaseen'],
    [15, 'Sara', 'Khan'],
  ],
);
const NEW = dump(
  [
    [1, 'Munazza Saeed', '03037479992', 'Karachi', '30', 1],
    [2, 'Bravo Changed', '03001110002', 'Lahore', '', 1],
    [3, 'Charlie', '03001110003', 'Lahore', '', 1],
    [4, 'Delta Renamed', '03001110004', 'Lahore', '', 1],
    [5, 'Delta Wife', '03001110004', 'Lahore', '', 1],
  ],
  [
    [14, 'Iqra', 'Zahid'],
    [15, 'Sara', 'Khan'],
  ],
);

describe('sync posSoft names', () => {
  let dir: string;
  let branchId: string;

  const patient = async (name: string, phone: string, city = 'Lahore') => {
    const digits = phone.replace(/\D/g, '');
    await AppDataSource.query(
      `INSERT INTO patients (id, name, phone, phone_normalized, phone_last9, city, created_in_branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [randomUUID(), name, phone, `+92${digits.slice(1)}`, digits.slice(-9), city, branchId],
    );
  };
  const nameOf = async (last9: string) =>
    (
      (await AppDataSource.query(`SELECT name, city FROM patients WHERE phone_last9 = $1`, [last9])) as {
        name: string;
        city: string;
      }[]
    )[0];

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'names-'));
    writeFileSync(join(dir, 'old.sql'), OLD);
    writeFileSync(join(dir, 'new.sql'), NEW);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  beforeEach(async () => {
    await truncateAllTables();
    branchId = randomUUID();
    await AppDataSource.query(
      `INSERT INTO branches (id, name, code, city, kind, status) VALUES ($1,'DSM Lahore','LHR','Lahore','branch','active')`,
      [branchId],
    );
    await patient('muhammad abdullah', '03037479992');
    await patient('Bravo Edited Here', '03001110002');
    await patient('Charlie', '03001110003');
    await patient('Delta', '03001110004');
    const [doctor] = (await AppDataSource.query(
      `WITH s AS (INSERT INTO staff_profiles (id, branch_id, role, first_name, last_name, email, username, status)
         VALUES (gen_random_uuid(),$1,'doctor','Dr','X','drx@x.dsm','drx','active') RETURNING id)
       INSERT INTO doctors (branch_id, staff_id, display_name, status) SELECT $1, id, 'Dr X', 'active' FROM s RETURNING id`,
      [branchId],
    )) as { id: string }[];
    const [p] = (await AppDataSource.query(`SELECT id FROM patients LIMIT 1`)) as { id: string }[];
    for (const [appId, name] of [
      ['1', 'zainab Yaseen'],
      ['2', 'Someone Else'],
      ['3', 'Sara Khan'],
    ]) {
      await AppDataSource.query(
        `INSERT INTO appointments (branch_id, patient_id, doctor_id, date, time_from, time_to, mode, visit_type, fee, status, source_app_id, entered_by_name)
         VALUES ($1,$2,$3,'2026-07-01','10:00:00','10:30:00','physical','new',0,'booked',$4,$5)`,
        [branchId, p!.id, doctor!.id, appId, name],
      );
    }
  });

  it('updates renamed patients and entry names, keeping edits made here', async () => {
    const oldDump = await readDump(join(dir, 'old.sql'), POSSOFT_NAME_SYNC_TABLES);
    const newDump = await readDump(join(dir, 'new.sql'), POSSOFT_NAME_SYNC_TABLES);

    const dry = await syncPossoftNames(AppDataSource, oldDump, newDump, { dryRun: true });
    expect(dry.patientsUpdated).toBe(1);
    expect((await nameOf('037479992'))?.name).toBe('muhammad abdullah');

    const summary = await syncPossoftNames(AppDataSource, oldDump, newDump);
    expect(summary).toMatchObject({
      patientsChanged: 3,
      patientsUpdated: 1,
      skipped: { sharedPhone: 1, editedHere: 1, notFound: 0 },
      enteredByChanged: 2,
      enteredByUpdated: 1,
    });
    expect(await nameOf('037479992')).toEqual({ name: 'Munazza Saeed', city: 'Karachi' });
    expect((await nameOf('001110002'))?.name).toBe('Bravo Edited Here');
    expect((await nameOf('001110004'))?.name).toBe('Delta');

    const names = (await AppDataSource.query(
      `SELECT source_app_id AS id, entered_by_name AS name FROM appointments ORDER BY source_app_id`,
    )) as { id: string; name: string }[];
    expect(names).toEqual([
      { id: '1', name: 'Iqra Zahid' },
      { id: '2', name: 'Someone Else' },
      { id: '3', name: 'Sara Khan' },
    ]);

    const again = await syncPossoftNames(AppDataSource, oldDump, newDump);
    expect(again).toMatchObject({ patientsUpdated: 0, enteredByUpdated: 0 });
  });
});
