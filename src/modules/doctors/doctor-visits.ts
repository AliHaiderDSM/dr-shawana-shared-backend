import { type EntityManager } from 'typeorm';
import { AppDataSource } from '../../database/data-source';
import { AppError } from '../../lib/errors';
import { today } from '../../lib/validation';

export interface DoctorVisitRow {
  id: string;
  doctorId: string;
  branchId: string;
  branchCode: string;
  branchName: string;
  from: string;
  to: string | null;
}

export const soldByDoctor = (sale: string, doctor: string) =>
  `(CASE WHEN ${sale}.doctor_recorded THEN ${sale}.doctor_id = ${doctor}.id
         ELSE EXISTS (SELECT 1 FROM appointments seen
                       WHERE seen.patient_id = ${sale}.patient_id AND seen.doctor_id = ${doctor}.id
                         AND seen.deleted_at IS NULL) END)`;

export const saleDoctorId = (sale: string) =>
  `CASE WHEN ${sale}.doctor_recorded THEN ${sale}.doctor_id ELSE (
     SELECT a.doctor_id FROM appointments a
      WHERE a.patient_id = ${sale}.patient_id AND a.deleted_at IS NULL AND a.status <> 'cancelled'
      ORDER BY (a.date <= ${sale}.date) DESC, abs(a.date - ${sale}.date), a.time_from DESC, a.id
      LIMIT 1) END`;

export const lastVisitDoctorId = (sale: string) =>
  `(SELECT a.doctor_id FROM appointments a
     WHERE a.patient_id = ${sale}.patient_id AND a.deleted_at IS NULL AND a.status <> 'cancelled'
       AND a.date <= ${sale}.date
     ORDER BY a.date DESC, a.time_from DESC, a.id
     LIMIT 1)`;

export async function visitsOf(
  doctorIds: string[],
  options: { endingFrom?: string; manager?: EntityManager } = {},
): Promise<DoctorVisitRow[]> {
  if (doctorIds.length === 0) return [];
  return (options.manager ?? AppDataSource.manager).query(
    `SELECT v.id, v.doctor_id AS "doctorId", v.branch_id AS "branchId", b.code AS "branchCode", b.name AS "branchName",
            to_char(v.from_date, 'YYYY-MM-DD') AS "from", to_char(v.to_date, 'YYYY-MM-DD') AS "to"
       FROM doctor_visits v JOIN branches b ON b.id = v.branch_id
      WHERE v.deleted_at IS NULL AND v.doctor_id = ANY($1::uuid[])
        AND ($2::date IS NULL OR v.to_date IS NULL OR v.to_date >= $2::date)
      ORDER BY v.from_date`,
    [doctorIds, options.endingFrom ?? null],
  );
}

export const visitOn = (visits: DoctorVisitRow[], date: string) =>
  visits.find((v) => v.from <= date && (v.to === null || v.to >= date)) ?? null;

export async function assertAtBranch(
  manager: EntityManager,
  doctor: { id: string; displayName: string; visiting: boolean },
  slot: { branchId: string; date: string; mode: string },
) {
  if (!doctor.visiting || slot.mode === 'online') return;
  const visit = visitOn(await visitsOf([doctor.id], { manager }), slot.date);
  if (!visit || visit.branchId === slot.branchId) return;
  throw AppError.conflict(
    `${doctor.displayName} is at ${visit.branchName} on this date (${visit.from} to ${visit.to ?? 'further notice'}). Book there, or choose an online appointment.`,
  );
}

export async function visitingPost(staffId: string) {
  const [doctor] = (await AppDataSource.query(
    `SELECT id FROM doctors WHERE staff_id = $1 AND visiting AND deleted_at IS NULL`,
    [staffId],
  )) as { id: string }[];
  if (!doctor) return null;
  const day = today();
  const visit = visitOn(await visitsOf([doctor.id], { endingFrom: day }), day);
  return { doctorId: doctor.id, branchId: visit?.branchId ?? null };
}
