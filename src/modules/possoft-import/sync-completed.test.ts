import { randomUUID } from 'node:crypto';
import { truncateAllTables } from '../../../tests/helpers/db';
import { AppDataSource } from '../../database/data-source';
import type { DumpTables } from './dump-reader';
import { syncCompletedAppointments } from './sync-completed';

const row = (id: string, date: string, status: string) => ({
  app_id: id,
  app_date: date,
  app_status: status,
  close: '1',
  crt_date: `${date} 10:00:00`,
});

const DUMP: DumpTables = new Map([
  [
    'appointments',
    [
      row('1', '2026-11-23', '1'),
      row('2', '2026-11-23', '0'),
      row('3', '2026-11-24', '1'),
      row('4', '2026-11-25', '1'),
    ],
  ],
]);

describe('sync completed posSoft appointments', () => {
  const ids = new Map<string, string>();

  beforeEach(async () => {
    await truncateAllTables();
    const branchId = randomUUID();
    const patientId = randomUUID();
    const doctorId = randomUUID();
    const staffId = randomUUID();
    await AppDataSource.query(
      `INSERT INTO branches (id, name, code, city, kind, status) VALUES ($1,'DSM Lahore','LHR','Lahore','branch','active')`,
      [branchId],
    );
    await AppDataSource.query(
      `INSERT INTO patients (id, name, phone, phone_normalized, phone_last9, city, created_in_branch_id)
       VALUES ($1,'Alpha','03001112223','+923001112223','001112223','Lahore',$2)`,
      [patientId, branchId],
    );
    await AppDataSource.query(
      `INSERT INTO staff_profiles (id, branch_id, role, first_name, last_name, email, username, status)
       VALUES ($1,$2,'doctor','Dr','X','drx@x.dsm','drx','active')`,
      [staffId, branchId],
    );
    await AppDataSource.query(
      `INSERT INTO doctors (id, branch_id, staff_id, display_name, status) VALUES ($1,$2,$3,'Dr X','active')`,
      [doctorId, branchId, staffId],
    );
    for (const [appId, date] of [
      ['1', '2026-11-23'],
      ['2', '2026-11-23'],
      ['3', '2026-11-24'],
      ['4', '2026-11-26'],
    ] as const) {
      const id = randomUUID();
      ids.set(appId, id);
      await AppDataSource.query(
        `INSERT INTO appointments (id, branch_id, patient_id, doctor_id, date, time_from, time_to, mode, visit_type, fee, status, source_app_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'online','followup',0,'booked',$8)`,
        [id, branchId, patientId, doctorId, date, `1${appId}:00:00`, `1${appId}:30:00`, appId],
      );
    }
    await AppDataSource.query(
      `INSERT INTO consultations (branch_id, patient_id, doctor_id, appointment_id, status) VALUES ($1,$2,$3,$4,'open')`,
      [branchId, patientId, doctorId, ids.get('1')],
    );
    await AppDataSource.query(
      `INSERT INTO audit_logs (branch_id, action, entity, entity_id) VALUES ($1,'status','appointment',$2)`,
      [branchId, ids.get('3')],
    );
  });

  const statuses = async () =>
    (
      (await AppDataSource.query(`SELECT status::text FROM appointments ORDER BY source_app_id`)) as {
        status: string;
      }[]
    ).map((r) => r.status);

  it('completes only untouched appointments that posSoft completed on the same date', async () => {
    const dry = await syncCompletedAppointments(AppDataSource, DUMP, { dryRun: true });
    expect(dry.completed.map((r) => r.appId)).toEqual(['1']);
    expect(await statuses()).toEqual(['booked', 'booked', 'booked', 'booked']);

    const summary = await syncCompletedAppointments(AppDataSource, DUMP);
    expect(summary).toMatchObject({ completedInPossoft: 3, bookedHere: 3, consultationsCompleted: 1 });
    expect(summary.changedHere.map((r) => r.appId)).toEqual(['3']);
    expect(summary.differentDate.map((r) => r.appId)).toEqual(['4']);
    expect(await statuses()).toEqual(['completed', 'booked', 'booked', 'booked']);

    const again = await syncCompletedAppointments(AppDataSource, DUMP);
    expect(again.completed).toHaveLength(0);
  });
});
