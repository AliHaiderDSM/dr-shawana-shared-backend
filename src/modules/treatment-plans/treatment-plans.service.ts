import { AppDataSource } from '../../database/data-source';
import type { TreatmentPlanItem } from './treatment-plan.entity';

interface PlanRow {
  id: string;
  date: string;
  plan: string | null;
  items: TreatmentPlanItem[];
  doctor: string | null;
  editable: boolean | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function planHowToUse(items: { catalogItemId?: string; category?: string }[]) {
  const ids = [
    ...new Set(items.flatMap((i) => (i.category === 'bhrt' && i.catalogItemId ? [i.catalogItemId] : []))),
  ];
  if (ids.length === 0) return new Map<string, string>();
  const rows = (await AppDataSource.query(
    `SELECT id, default_instructions AS instructions FROM prescription_items_catalog
      WHERE id = ANY($1::uuid[]) AND NULLIF(TRIM(default_instructions), '') IS NOT NULL`,
    [ids],
  )) as { id: string; instructions: string }[];
  return new Map(rows.map((r) => [r.id, r.instructions.trim()]));
}

export const treatmentPlansService = {
  async list(branchId: string, patientId: string, staffId: string) {
    const rows = (await AppDataSource.query(
      `SELECT t.id, t.date::text AS date, t.plan, t.items, d.display_name AS doctor,
              (d.staff_id = $3 AND d.deleted_at IS NULL) AS editable,
              t.created_at AS "createdAt", t.updated_at AS "updatedAt"
         FROM treatment_plans t
         LEFT JOIN doctors d ON d.id = t.doctor_id
        WHERE t.branch_id = $1 AND t.patient_id = $2 AND t.deleted_at IS NULL
        ORDER BY t.date DESC, t.created_at DESC`,
      [branchId, patientId, staffId],
    )) as PlanRow[];
    return rows.map((r) => ({
      id: r.id,
      date: r.date,
      plan: r.plan,
      doctor: r.doctor,
      editable: r.editable === true,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      medicines: r.items
        .filter((i) => i.kind === 'medicine')
        .map((i) => ({ catalogItemId: i.catalogItemId, name: i.name, dose: i.dose, groupName: i.groupName })),
      bloodWork: r.items
        .filter((i) => i.kind === 'blood_work')
        .map((i) => ({ catalogItemId: i.catalogItemId, name: i.name, groupName: i.groupName })),
      imaging: r.items
        .filter((i) => i.kind === 'imaging')
        .map((i) => ({ catalogItemId: i.catalogItemId, name: i.name, groupName: i.groupName })),
    }));
  },
};
