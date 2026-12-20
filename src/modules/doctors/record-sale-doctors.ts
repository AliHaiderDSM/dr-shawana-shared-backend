import { type DataSource, type EntityManager } from 'typeorm';
import { auditService } from '../audit/audit.service';
import { lastVisitDoctorId } from './doctor-visits';

export interface DoctorCommissionChange {
  doctor: string;
  branch: string;
  salesBefore: number;
  salesAfter: number;
  commissionBefore: string;
  commissionAfter: string;
  difference: string;
}

export interface RecordSaleDoctorsResult {
  saved: boolean;
  recorded: number;
  filled: number;
  countedTwice: number;
  withoutVisit: number;
  commissionBefore: string;
  commissionAfter: string;
  doctors: DoctorCommissionChange[];
}

class DryRunRollback extends Error {}

const ASSIGNED_SALES = `
  CREATE TEMP TABLE assigned_sales ON COMMIT DROP AS
  WITH moved AS (
    SELECT DISTINCT ON (sale_id) sale_id, l.entity_id::uuid AS doctor_id
      FROM audit_logs l
      CROSS JOIN LATERAL jsonb_array_elements_text(l.after::jsonb -> 'saleIds') AS sale_id
     WHERE l.entity = 'doctor' AND l.action = 'move_branch'
     ORDER BY sale_id, l.created_at DESC
  )
  SELECT s.id AS sale_id, COALESCE(m.doctor_id, (
           SELECT a.doctor_id FROM appointments a
            WHERE a.patient_id = s.patient_id AND a.deleted_at IS NULL
            ORDER BY a.status = 'cancelled', (a.date <= s.date) DESC, abs(a.date - s.date), a.time_from DESC, a.id
            LIMIT 1)) AS doctor_id
    FROM sales s LEFT JOIN moved m ON m.sale_id = s.id::text
   WHERE s.deleted_at IS NULL AND NOT s.doctor_recorded`;

const FILL_EMPTY_SALES = `
  INSERT INTO assigned_sales (sale_id, doctor_id)
  SELECT s.id, ${lastVisitDoctorId('s')} FROM sales s
   WHERE s.deleted_at IS NULL AND s.doctor_recorded AND s.doctor_id IS NULL
     AND ${lastVisitDoctorId('s')} IS NOT NULL`;

const COUNTED_BEFORE = `
  CREATE TEMP TABLE counted_before ON COMMIT DROP AS
  SELECT s.id AS sale_id, s.doctor_id FROM sales s
   WHERE s.deleted_at IS NULL AND s.doctor_recorded AND s.doctor_id IS NOT NULL
  UNION ALL
  SELECT s.id, seen.doctor_id FROM sales s
    JOIN (SELECT DISTINCT patient_id, doctor_id FROM appointments WHERE deleted_at IS NULL) seen
      ON seen.patient_id = s.patient_id
   WHERE s.deleted_at IS NULL AND NOT s.doctor_recorded`;

const COUNTED_AFTER = `
  CREATE TEMP TABLE counted_after ON COMMIT DROP AS
  SELECT id AS sale_id, doctor_id FROM sales
   WHERE deleted_at IS NULL AND doctor_recorded AND doctor_id IS NOT NULL`;

const CHANGES = `
  WITH priced AS (
    SELECT x.sale_id, x.doctor_id, x.after,
           ROUND((s.total - s.delivery_charge) * (CASE WHEN d.visiting THEN 0 ELSE d.commission_percent END) / 100, 2) AS commission
      FROM (SELECT sale_id, doctor_id, false AS after FROM counted_before
            UNION ALL SELECT sale_id, doctor_id, true FROM counted_after) x
      JOIN sales s ON s.id = x.sale_id
      JOIN doctors d ON d.id = x.doctor_id AND d.deleted_at IS NULL
  )
  SELECT d.display_name AS doctor, b.code AS branch,
         (COUNT(*) FILTER (WHERE NOT p.after))::int AS "salesBefore",
         (COUNT(*) FILTER (WHERE p.after))::int AS "salesAfter",
         COALESCE(SUM(p.commission) FILTER (WHERE NOT p.after), 0)::numeric(14,2)::text AS "commissionBefore",
         COALESCE(SUM(p.commission) FILTER (WHERE p.after), 0)::numeric(14,2)::text AS "commissionAfter",
         SUM(CASE WHEN p.after THEN p.commission ELSE -p.commission END)::numeric(14,2)::text AS difference,
         SUM(SUM(p.commission) FILTER (WHERE NOT p.after)) OVER ()::numeric(14,2)::text AS "allBefore",
         SUM(SUM(p.commission) FILTER (WHERE p.after)) OVER ()::numeric(14,2)::text AS "allAfter"
    FROM priced p JOIN doctors d ON d.id = p.doctor_id JOIN branches b ON b.id = d.branch_id
   GROUP BY d.id, b.code
   ORDER BY b.code, d.display_name`;

type ChangeRow = DoctorCommissionChange & { allBefore: string | null; allAfter: string | null };

async function count(manager: EntityManager, sql: string) {
  const [row] = (await manager.query(`SELECT COUNT(*)::int AS n FROM ${sql}`)) as { n: number }[];
  return row!.n;
}

export async function recordSaleDoctors(
  source: DataSource,
  options: { apply?: boolean; fillEmpty?: boolean } = {},
): Promise<RecordSaleDoctorsResult> {
  let result: RecordSaleDoctorsResult | undefined;
  try {
    await source.transaction(async (em) => {
      await em.query(ASSIGNED_SALES);
      const recorded = await count(em, 'assigned_sales WHERE doctor_id IS NOT NULL');
      if (options.fillEmpty) await em.query(FILL_EMPTY_SALES);
      await em.query(COUNTED_BEFORE);
      await em.query(
        `UPDATE sales s SET doctor_id = a.doctor_id, doctor_recorded = true, updated_at = now()
           FROM assigned_sales a WHERE a.sale_id = s.id AND a.doctor_id IS NOT NULL`,
      );
      await em.query(COUNTED_AFTER);
      const rows = (await em.query(CHANGES)) as ChangeRow[];
      result = {
        saved: Boolean(options.apply),
        recorded,
        filled: (await count(em, 'assigned_sales WHERE doctor_id IS NOT NULL')) - recorded,
        countedTwice: await count(
          em,
          '(SELECT 1 FROM counted_before GROUP BY sale_id HAVING COUNT(*) > 1) x',
        ),
        withoutVisit: await count(em, 'assigned_sales WHERE doctor_id IS NULL'),
        commissionBefore: rows[0]?.allBefore ?? '0.00',
        commissionAfter: rows[0]?.allAfter ?? '0.00',
        doctors: rows.map(({ allBefore: _before, allAfter: _after, ...row }) => row),
      };
      if (!options.apply) throw new DryRunRollback();
      const [sales] = (await em.query(
        `SELECT COALESCE(array_agg(sale_id::text), '{}') AS ids FROM assigned_sales WHERE doctor_id IS NOT NULL`,
      )) as { ids: string[] }[];
      await auditService.record(
        {
          actor: null,
          branchId: null,
          action: 'record_doctors',
          entity: 'sale',
          entityId: null,
          after: { ...result, saleIds: sales!.ids },
        },
        em,
      );
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  return result!;
}
