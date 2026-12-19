import { type DataSource, type EntityManager } from 'typeorm';
import { auditService } from '../audit/audit.service';

export interface MoveDoctorOptions {
  doctor: string;
  to: string;
  from?: string;
  apply?: boolean;
  onProgress?: (message: string) => void;
}

export interface MoveDoctorResult {
  doctor: string;
  from: string;
  to: string;
  saved: boolean;
  counts: Record<string, number>;
  sales: { total: string; received: string; estimated: number; waitingForDispatch: number };
}

interface BranchRow {
  id: string;
  code: string;
  kind: string;
  status: string;
}

interface DoctorRow {
  id: string;
  name: string;
  staffId: string;
  branchId: string;
  visiting: boolean;
}

interface NumberedTable {
  table: string;
  column: string;
  sequence: string;
}

class DryRunRollback extends Error {}

const SALE_DOCTOR = `CASE WHEN s.doctor_recorded THEN s.doctor_id ELSE (
  SELECT a.doctor_id FROM appointments a
   WHERE a.patient_id = s.patient_id AND a.deleted_at IS NULL AND a.status <> 'cancelled'
   ORDER BY (a.date <= s.date) DESC, abs(a.date - s.date), a.time_from DESC, a.id
   LIMIT 1) END`;

const CLINICAL_CHILDREN = [
  ['appointment payments', 'appointment_payments', 'appointment_id', 'moved_appointments'],
  ['appointment refunds', 'appointment_refunds', 'appointment_id', 'moved_appointments'],
  ['appointment files', 'appointment_attachments', 'appointment_id', 'moved_appointments'],
  ['appointment discounts', 'discount_requests', 'appointment_id', 'moved_appointments'],
  ['consultation sections', 'consultation_sections', 'consultation_id', 'moved_consultations'],
  ['prescription items', 'prescription_items', 'prescription_id', 'moved_prescriptions'],
] as const;

const SALE_CHILDREN = [
  ['sale items', 'sale_items', 'sale_id', 'moved_sales'],
  ['sale payments', 'sale_payments', 'sale_id', 'moved_sales'],
  ['sale payment screenshots', 'sale_payment_proofs', 'payment_id', 'moved_sale_payments'],
  ['sale discounts', 'discount_requests', 'sale_id', 'moved_sales'],
  ['return items', 'sale_return_items', 'sale_return_id', 'moved_returns'],
  ['replacements', 'sale_replacements', 'sale_id', 'moved_sales'],
  ['replacement items', 'sale_replacement_items', 'sale_replacement_id', 'moved_replacements'],
  ['replacement files', 'sale_replacement_files', 'sale_replacement_id', 'moved_replacements'],
] as const;

const PATIENT_RECORDS = [
  ['medical records', 'medical_records', 'r.appointment_id IN (SELECT id FROM moved_appointments)'],
  ['blood work', 'blood_work_results', 'r.consultation_id IN (SELECT id FROM moved_consultations)'],
  ['BHRT history', 'bhrt_status_log', 'r.appointment_id IN (SELECT id FROM moved_appointments)'],
  ['lab report summaries', 'lab_report_summaries', 'false'],
] as const;

async function changed(manager: EntityManager, sql: string, params: unknown[]) {
  const [row] = (await manager.query(
    `WITH changed AS (${sql} RETURNING 1) SELECT COUNT(*)::int AS n FROM changed`,
    params,
  )) as { n: number }[];
  return row?.n ?? 0;
}

async function findBranch(manager: EntityManager, code: string) {
  const [branch] = (await manager.query(
    `SELECT id, code, kind::text AS kind, status::text AS status FROM branches
      WHERE upper(code) = upper($1) AND deleted_at IS NULL`,
    [code],
  )) as BranchRow[];
  if (!branch) throw new Error(`No branch has the code ${code}`);
  return branch;
}

async function findDoctor(manager: EntityManager, name: string) {
  const found = (await manager.query(
    `SELECT d.id, d.display_name AS name, d.staff_id AS "staffId", d.branch_id AS "branchId", d.visiting
       FROM doctors d
      WHERE d.deleted_at IS NULL AND (d.id::text = $1 OR strpos(lower(d.display_name), lower($1)) > 0)
      ORDER BY d.display_name`,
    [name.trim()],
  )) as DoctorRow[];
  if (found.length === 0) throw new Error(`No doctor is named "${name}"`);
  if (found.length > 1)
    throw new Error(
      `More than one doctor matches "${name}". Pass the id of one: ${found.map((d) => `${d.name} = ${d.id}`).join(', ')}`,
    );
  return found[0]!;
}

async function branchCode(manager: EntityManager, id: string) {
  const [row] = (await manager.query(`SELECT code FROM branches WHERE id = $1`, [id])) as { code: string }[];
  return row!.code;
}

async function selectRows(manager: EntityManager, name: string, sql: string, params: unknown[]) {
  await manager.query(`CREATE TEMP TABLE ${name} (id uuid PRIMARY KEY) ON COMMIT DROP`);
  await manager.query(`INSERT INTO ${name} ${sql}`, params);
}

async function renumber(
  manager: EntityManager,
  targetId: string,
  moved: string,
  { table, column, sequence }: NumberedTable,
) {
  await manager.query(
    `INSERT INTO document_sequences (branch_id, key, last_value) VALUES ($1, $2, 0)
     ON CONFLICT (branch_id, key) DO NOTHING`,
    [targetId, sequence],
  );
  const [start] = (await manager.query(
    `SELECT last_value AS value FROM document_sequences WHERE branch_id = $1 AND key = $2 FOR UPDATE`,
    [targetId, sequence],
  )) as { value: number }[];
  const count = await changed(
    manager,
    `UPDATE ${table} t SET branch_id = $1, ${column} = $2::int + n.position, updated_at = now()
       FROM (SELECT x.id, row_number() OVER (ORDER BY x.date, x.${column})::int AS position
               FROM ${table} x JOIN ${moved} m ON m.id = x.id) n
      WHERE n.id = t.id`,
    [targetId, start!.value],
  );
  await manager.query(
    `UPDATE document_sequences SET last_value = last_value + $3 WHERE branch_id = $1 AND key = $2`,
    [targetId, sequence, count],
  );
  return count;
}

async function moveChildren(
  manager: EntityManager,
  targetId: string,
  children: readonly (readonly [string, string, string, string])[],
  counts: Record<string, number>,
) {
  for (const [label, table, column, moved] of children) {
    counts[label] = await changed(
      manager,
      `UPDATE ${table} SET branch_id = $1, updated_at = now()
        WHERE ${column} IN (SELECT id FROM ${moved}) AND branch_id <> $1`,
      [targetId],
    );
  }
}

async function moveClinicalWork(manager: EntityManager, doctor: DoctorRow, fromId: string, toId: string) {
  const counts: Record<string, number> = {};
  const plain = (table: string, moved: string) =>
    changed(
      manager,
      `UPDATE ${table} SET branch_id = $1, updated_at = now() WHERE id IN (SELECT id FROM ${moved})`,
      [toId],
    );
  await selectRows(
    manager,
    'moved_appointments',
    `SELECT id FROM appointments WHERE doctor_id = $1 AND branch_id = $2`,
    [doctor.id, fromId],
  );
  await selectRows(
    manager,
    'moved_consultations',
    `SELECT id FROM consultations
      WHERE branch_id = $2 AND (appointment_id IN (SELECT id FROM moved_appointments)
         OR (appointment_id IS NULL AND doctor_id = $1))`,
    [doctor.id, fromId],
  );
  await selectRows(
    manager,
    'moved_prescriptions',
    `SELECT id FROM prescriptions
      WHERE branch_id = $2 AND (consultation_id IN (SELECT id FROM moved_consultations)
         OR (consultation_id IS NULL AND doctor_id = $1))`,
    [doctor.id, fromId],
  );
  counts.appointments = await plain('appointments', 'moved_appointments');
  counts.consultations = await plain('consultations', 'moved_consultations');
  counts.prescriptions = await plain('prescriptions', 'moved_prescriptions');
  await moveChildren(manager, toId, CLINICAL_CHILDREN, counts);

  for (const [label, table, linked] of PATIENT_RECORDS) {
    counts[label] = await changed(
      manager,
      `UPDATE ${table} r SET branch_id = $1, updated_at = now()
        WHERE r.branch_id = $2
          AND (${linked}
            OR (r.patient_id IN (SELECT patient_id FROM appointments WHERE id IN (SELECT id FROM moved_appointments))
                AND NOT EXISTS (SELECT 1 FROM appointments o
                                 WHERE o.patient_id = r.patient_id AND o.branch_id = $2 AND o.deleted_at IS NULL)))`,
      [toId, fromId],
    );
  }
  counts['medical record files'] = await changed(
    manager,
    `UPDATE medical_record_files f SET branch_id = $1, updated_at = now()
       FROM medical_records r WHERE r.id = f.medical_record_id AND r.branch_id = $1 AND f.branch_id = $2`,
    [toId, fromId],
  );
  counts['treatment plans'] = await changed(
    manager,
    `UPDATE treatment_plans SET branch_id = $1, updated_at = now() WHERE doctor_id = $2 AND branch_id = $3`,
    [toId, doctor.id, fromId],
  );
  counts['patient tags'] = await changed(
    manager,
    `UPDATE appointment_tags SET branch_id = $1, updated_at = now() WHERE created_by = $2 AND branch_id = $3`,
    [toId, doctor.staffId, fromId],
  );
  return counts;
}

async function moveSales(manager: EntityManager, doctor: DoctorRow, fromId: string, toId: string) {
  const counts: Record<string, number> = {};
  const unsent = `(s.sale_type = 'online' AND s.delivery_status = 'pending' AND s.fulfillment_branch_id IS NULL)`;
  const theirs = `s.branch_id = $2 AND s.deleted_at IS NULL AND ${SALE_DOCTOR} = $1`;
  const [waiting] = (await manager.query(
    `SELECT COUNT(*)::int AS n FROM sales s WHERE ${theirs} AND ${unsent}`,
    [doctor.id, fromId],
  )) as { n: number }[];
  await selectRows(manager, 'moved_sales', `SELECT s.id FROM sales s WHERE ${theirs} AND NOT ${unsent}`, [
    doctor.id,
    fromId,
  ]);
  const [sums] = (await manager.query(
    `SELECT COALESCE(SUM(total), 0)::numeric(14,2)::text AS total,
            COALESCE(SUM(received), 0)::numeric(14,2)::text AS received,
            (COUNT(*) FILTER (WHERE NOT doctor_recorded))::int AS estimated
       FROM sales WHERE id IN (SELECT id FROM moved_sales)`,
  )) as { total: string; received: string; estimated: number }[];
  const saleChild = (name: string, table: string) =>
    selectRows(
      manager,
      name,
      `SELECT id FROM ${table} WHERE sale_id IN (SELECT id FROM moved_sales) AND branch_id = $1`,
      [fromId],
    );
  await saleChild('moved_sale_payments', 'sale_payments');
  await saleChild('moved_returns', 'sale_returns');
  await saleChild('moved_replacements', 'sale_replacements');

  await manager.query(
    `UPDATE sales SET fulfillment_branch_id = branch_id
      WHERE id IN (SELECT id FROM moved_sales) AND fulfillment_branch_id IS NULL`,
  );
  counts.sales = await renumber(manager, toId, 'moved_sales', {
    table: 'sales',
    column: 'invoice_seq',
    sequence: 'sale',
  });
  counts.returns = await renumber(manager, toId, 'moved_returns', {
    table: 'sale_returns',
    column: 'return_seq',
    sequence: 'sale_return',
  });
  await moveChildren(manager, toId, SALE_CHILDREN, counts);
  return { counts, sales: { ...sums!, waitingForDispatch: waiting!.n } };
}

async function moveDoctor(manager: EntityManager, doctor: DoctorRow, toId: string) {
  await manager.query(`UPDATE staff_profiles SET branch_id = $2, updated_at = now() WHERE id = $1`, [
    doctor.staffId,
    toId,
  ]);
  await manager.query(
    `UPDATE doctors SET branch_id = $2, visiting = false, updated_at = now() WHERE id = $1`,
    [doctor.id, toId],
  );
}

async function movedIds(manager: EntityManager, table: string) {
  const [row] = (await manager.query(`SELECT COALESCE(array_agg(id::text), '{}') AS ids FROM ${table}`)) as {
    ids: string[];
  }[];
  return row!.ids;
}

export async function moveDoctorToBranch(
  source: DataSource,
  options: MoveDoctorOptions,
): Promise<MoveDoctorResult> {
  const report = options.onProgress ?? (() => {});
  let result: MoveDoctorResult | undefined;
  try {
    await source.transaction(async (em) => {
      const doctor = await findDoctor(em, options.doctor);
      const to = await findBranch(em, options.to);
      if (to.kind !== 'branch' || to.status !== 'active')
        throw new Error(`${to.code} is not an active clinic branch`);
      const from = await findBranch(em, options.from ?? (await branchCode(em, doctor.branchId)));
      if (from.id === to.id)
        throw new Error(
          `${doctor.name} is already in ${to.code}. Pass --from with the branch of the old work`,
        );

      const clinical = await moveClinicalWork(em, doctor, from.id, to.id);
      const sold = await moveSales(em, doctor, from.id, to.id);
      await moveDoctor(em, doctor, to.id);
      result = {
        doctor: doctor.name,
        from: from.code,
        to: to.code,
        saved: Boolean(options.apply),
        counts: { ...clinical, ...sold.counts },
        sales: sold.sales,
      };
      await auditService.record(
        {
          actor: null,
          branchId: to.id,
          action: 'move_branch',
          entity: 'doctor',
          entityId: doctor.id,
          before: { branchId: doctor.branchId, visiting: doctor.visiting, workFrom: from.id },
          after: {
            branchId: to.id,
            visiting: false,
            counts: result.counts,
            appointmentIds: await movedIds(em, 'moved_appointments'),
            saleIds: await movedIds(em, 'moved_sales'),
          },
        },
        em,
      );
      report(`${doctor.name}: ${from.code} -> ${to.code}`);
      for (const [label, count] of Object.entries(result.counts)) report(`${label}: ${count}`);
      report(`sales total: ${sold.sales.total}, received: ${sold.sales.received}`);
      report(`sales with no saved doctor, matched by the patient's nearest visit: ${sold.sales.estimated}`);
      report(`online orders left in ${from.code} until they are sent: ${sold.sales.waitingForDispatch}`);
      if (!options.apply) throw new DryRunRollback();
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  return result!;
}
