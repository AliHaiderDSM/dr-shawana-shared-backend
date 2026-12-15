import type { DataSource } from 'typeorm';
import type { DumpTables } from './dump-reader';
import { dateOf, isActive, text } from './possoft-values';

export const POSSOFT_COMPLETED_TABLES = ['appointments'];

export interface CompletedSyncRow {
  appId: string;
  appointmentNo: number;
  patient: string;
  date: string;
  possoftDate: string | null;
}

export interface CompletedSyncSummary {
  completedInPossoft: number;
  bookedHere: number;
  completed: CompletedSyncRow[];
  consultationsCompleted: number;
  changedHere: CompletedSyncRow[];
  differentDate: CompletedSyncRow[];
}

class DryRunRollback extends Error {}

export async function syncCompletedAppointments(
  source: DataSource,
  dump: DumpTables,
  options: { dryRun?: boolean } = {},
): Promise<CompletedSyncSummary> {
  const done = new Map(
    (dump.get('appointments') ?? [])
      .filter((row) => isActive(row) && text(row.app_status) === '1')
      .map((row) => [text(row.app_id), row] as const),
  );
  const summary: CompletedSyncSummary = {
    completedInPossoft: done.size,
    bookedHere: 0,
    completed: [],
    consultationsCompleted: 0,
    changedHere: [],
    differentDate: [],
  };

  try {
    await source.transaction(async (em) => {
      const booked = (await em.query(
        `SELECT a.id, a.source_app_id AS "appId", a.appointment_no AS "appointmentNo", p.name AS patient,
                to_char(a.date, 'YYYY-MM-DD') AS date,
                (EXISTS (SELECT 1 FROM audit_logs l
                          WHERE l.entity = 'appointment' AND l.entity_id = a.id::text AND l.action = 'status')
                 OR EXISTS (SELECT 1 FROM consultations c
                              JOIN audit_logs l ON l.entity = 'consultation' AND l.entity_id = c.id::text
                               AND l.action = 'status'
                             WHERE c.appointment_id = a.id)) AS "changedHere"
           FROM appointments a JOIN patients p ON p.id = a.patient_id
          WHERE a.status = 'booked' AND a.deleted_at IS NULL AND a.source_app_id = ANY($1::text[])
          ORDER BY a.date, a.appointment_no
            FOR UPDATE OF a`,
        [[...done.keys()]],
      )) as (Omit<CompletedSyncRow, 'possoftDate'> & { id: string; changedHere: boolean })[];
      summary.bookedHere = booked.length;

      const ids: string[] = [];
      for (const { id, changedHere, ...found } of booked) {
        const possoft = done.get(found.appId);
        const row = { ...found, possoftDate: dateOf(possoft?.app_date, possoft?.crt_date) };
        if (changedHere) summary.changedHere.push(row);
        else if (row.possoftDate !== row.date) summary.differentDate.push(row);
        else {
          summary.completed.push(row);
          ids.push(id);
        }
      }

      await em.query(
        `UPDATE appointments SET status = 'completed', updated_at = now() WHERE id = ANY($1::uuid[])`,
        [ids],
      );
      const [consultations] = (await em.query(
        `WITH changed AS (
           UPDATE consultations c SET status = 'completed', updated_at = now()
            WHERE c.appointment_id = ANY($1::uuid[]) AND c.status = 'open' AND c.deleted_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM audit_logs l
                               WHERE l.entity = 'consultation' AND l.entity_id = c.id::text)
           RETURNING 1)
         SELECT count(*)::int AS count FROM changed`,
        [ids],
      )) as { count: number }[];
      summary.consultationsCompleted = consultations?.count ?? 0;
      if (options.dryRun) throw new DryRunRollback();
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  return summary;
}
