import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { truncateAllTables } from '../../../tests/helpers/db';
import { AppDataSource } from '../../database/data-source';
import { readDump } from './dump-reader';
import {
  POSSOFT_PREVIOUS_PRESCRIPTION_TABLES,
  importPossoftPreviousPrescriptions,
  previousPrescriptionId,
} from './import-previous-prescriptions';

function table(name: string, columns: string[], rows: (string | number)[][]): string {
  const create = `CREATE TABLE \`${name}\` (\n${columns.map((c) => `  \`${c}\` text`).join(',\n')}\n) ENGINE=InnoDB;`;
  const values = rows
    .map(
      (row) =>
        `(${row.map((v) => (typeof v === 'number' ? v : `'${String(v).replace(/'/g, "''")}'`)).join(',')})`,
    )
    .join(',\n');
  return `${create}\nINSERT INTO \`${name}\` VALUES\n${values};\n`;
}

const PRESCRIPTION_COLUMNS = [
  'pres_id',
  'pres_cust_id',
  'pres_doc_id',
  'pres_date',
  'pres_diaganosis',
  'pres_fsh',
  'pres_fsh_req',
  'pres_tsh',
  'pres_tsh_req',
  'pres_t4',
  'pres_magnesium',
  'pres_progest100',
  'pres_dexa',
  'pres_hotFlashes',
  'pres_plantreatment',
  'pres_followup_date',
  'close',
  'status',
  'crt_date',
];

const DUMP = [
  table(
    'customers',
    ['cust_id', 'cust_name', 'cust_phone', 'close'],
    [
      [80, 'Old Pat', '03111234567', 1],
      [81, 'Unknown Pat', '03009999999', 1],
    ],
  ),
  table(
    'doctors',
    ['doc_id', 'doc_name', 'doc_username', 'close'],
    [
      [1, 'Dr Shawana Mufti', '', 1],
      [3, 'Dr. Nazeel Faryal', 'NazeelFaryal', 1],
      [7, 'Dr Missing', '', 1],
    ],
  ),
  table('prescriptions_previous', PRESCRIPTION_COLUMNS, [
    [
      10,
      80,
      3,
      '2025-11-02',
      'Perimenopause',
      '1',
      '0',
      '1',
      '1',
      '1',
      '1',
      '1',
      '1',
      '1',
      'Start BHRT',
      '2025-12-02',
      1,
      1,
      '2025-11-02 10:30:00',
    ],
    [
      11,
      80,
      1,
      '2025-11-05',
      '',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '1',
      '',
      '',
      1,
      1,
      '2025-11-05 09:00:00',
    ],
    [
      12,
      80,
      3,
      '2025-11-06',
      'x',
      '1',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '',
      '',
      0,
      1,
      '2025-11-06 09:00:00',
    ],
    [
      13,
      81,
      3,
      '2025-11-07',
      'x',
      '1',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '',
      '',
      1,
      1,
      '2025-11-07 09:00:00',
    ],
    [
      14,
      80,
      7,
      '2025-11-08',
      'x',
      '1',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '0',
      '',
      '',
      1,
      1,
      '2025-11-08 09:00:00',
    ],
  ]),
].join('\n');

describe('posSoft previous prescriptions import', () => {
  let dir: string;
  let file: string;
  let lahoreId: string;
  let islamabadId: string;
  let patientId: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'possoft-previous-'));
    file = join(dir, 'pos.sql');
    writeFileSync(file, DUMP);
  });

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function doctor(branchId: string, username: string, displayName: string) {
    const staff = randomUUID();
    await AppDataSource.query(
      `INSERT INTO staff_profiles (id, branch_id, role, first_name, last_name, email, username, status)
       VALUES ($1,$2,'doctor','Doc','Tor',$3,$4,'active')`,
      [staff, branchId, `${username}@x.dsm`, username],
    );
    await AppDataSource.query(
      `INSERT INTO doctors (id, branch_id, staff_id, display_name, status) VALUES ($1,$2,$3,$4,'active')`,
      [randomUUID(), branchId, staff, displayName],
    );
  }

  beforeEach(async () => {
    await truncateAllTables();
    lahoreId = randomUUID();
    islamabadId = randomUUID();
    await AppDataSource.query(
      `INSERT INTO branches (id, name, code, city, kind, status)
       VALUES ($1,'DSM Lahore','LHR','Lahore','branch','active'), ($2,'DSM Islamabad','ISB','Islamabad','branch','active')`,
      [lahoreId, islamabadId],
    );
    patientId = randomUUID();
    await AppDataSource.query(
      `INSERT INTO patients (id, name, phone, phone_normalized, phone_last9, city, created_in_branch_id)
       VALUES ($1,'Old Pat','03111234567','+923111234567','111234567','Lahore',$2)`,
      [patientId, lahoreId],
    );
    await doctor(lahoreId, 'nazeelfaryal', 'Dr. Nazeel Faryal');
    await doctor(islamabadId, 'drshawana', 'Dr Shawana Mufti');
  });

  it('imports active previous prescriptions with their checked items', async () => {
    const dump = await readDump(file, POSSOFT_PREVIOUS_PRESCRIPTION_TABLES);
    const summary = await importPossoftPreviousPrescriptions(AppDataSource, dump);
    expect(summary).toMatchObject({
      read: 5,
      prescriptions: 2,
      prescriptionItems: 7,
      byDoctor: { 'Dr. Nazeel Faryal': 1, 'Dr Shawana Mufti': 1 },
      skipped: { closed: 1, alreadyImported: 0, noDoctor: 1, noPatient: 1, noDate: 0 },
      missingDoctors: ['7 Dr Missing'],
      missingCustomers: ['81'],
    });

    const prescriptions = (await AppDataSource.query(
      `SELECT p.id, b.code, p.patient_id AS "patientId", p.date::text AS date, p.diagnosis,
              p.plan_treatment AS plan, p.followup_date::text AS followup, p.template_version AS version,
              p.notes
         FROM prescriptions p JOIN branches b ON b.id = p.branch_id ORDER BY p.date`,
    )) as Record<string, unknown>[];
    expect(prescriptions).toEqual([
      {
        id: previousPrescriptionId('10'),
        code: 'LHR',
        patientId,
        date: '2025-11-02',
        diagnosis: 'Perimenopause',
        plan: 'Start BHRT',
        followup: '2025-12-02',
        version: 'previous',
        notes: { blood: null, imaging: null, supplements: null, skinCare: null, hairCare: null },
      },
      {
        id: previousPrescriptionId('11'),
        code: 'ISB',
        patientId,
        date: '2025-11-05',
        diagnosis: '-',
        plan: null,
        followup: null,
        version: 'previous',
        notes: { blood: null, imaging: null, supplements: null, skinCare: null, hairCare: null },
      },
    ]);

    const items = (await AppDataSource.query(
      `SELECT category, group_name AS "group", name, optional, sort_order AS sort, catalog_item_id AS catalog
         FROM prescription_items WHERE prescription_id = $1 ORDER BY sort_order`,
      [previousPrescriptionId('10')],
    )) as Record<string, unknown>[];
    expect(items).toEqual([
      { category: 'lab', group: 'Blood Work', name: 'FSH', optional: false, sort: 1, catalog: null },
      { category: 'lab', group: 'Blood Work', name: 'TSH', optional: true, sort: 2, catalog: null },
      {
        category: 'supplement',
        group: 'Supplements',
        name: 'Magnesium Glycinate 300-400 bedtime',
        optional: false,
        sort: 3,
        catalog: null,
      },
      {
        category: 'bhrt',
        group: 'Treatments',
        name: 'U-Progest 100mg one tab. bedtime every day',
        optional: false,
        sort: 4,
        catalog: null,
      },
      { category: 'imaging', group: 'Imaging', name: 'DEXA', optional: false, sort: 5, catalog: null },
      {
        category: 'symptom',
        group: 'Symptoms patient is Experiencing',
        name: 'Hot flashes',
        optional: false,
        sort: 6,
        catalog: null,
      },
    ]);

    const again = await importPossoftPreviousPrescriptions(AppDataSource, dump);
    expect(again).toMatchObject({ prescriptions: 0, prescriptionItems: 0, skipped: { alreadyImported: 2 } });
    const [count] = (await AppDataSource.query(`SELECT COUNT(*)::int AS count FROM prescriptions`)) as {
      count: number;
    }[];
    expect(count?.count).toBe(2);
  });

  it('dry run saves nothing', async () => {
    const dump = await readDump(file, POSSOFT_PREVIOUS_PRESCRIPTION_TABLES);
    const summary = await importPossoftPreviousPrescriptions(AppDataSource, dump, { dryRun: true });
    expect(summary).toMatchObject({ prescriptions: 2, prescriptionItems: 7 });
    const [count] = (await AppDataSource.query(`SELECT COUNT(*)::int AS count FROM prescriptions`)) as {
      count: number;
    }[];
    expect(count?.count).toBe(0);
  });
});
