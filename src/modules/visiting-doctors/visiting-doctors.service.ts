import { type EntityManager } from 'typeorm';
import { AppDataSource } from '../../database/data-source';
import { repo, withTransaction } from '../../database/transaction';
import { Decimal, toMoney } from '../../database/transformers';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { escapeLike, pageMeta } from '../../lib/pagination';
import { today } from '../../lib/validation';
import { auditService } from '../audit/audit.service';
import { DoctorVisit } from '../doctors/doctor-visit.entity';
import { soldByDoctor, visitOn, visitsOf } from '../doctors/doctor-visits';
import { Doctor } from '../doctors/doctor.entity';
import {
  type VisitInput,
  type VisitingDoctorPeriod,
  type VisitingDoctorSalesQuery,
} from './visiting-doctors.schemas';

interface Figures {
  sales: string;
  officeSales: string;
  onlineSales: string;
  estimatedSales: string;
  appointmentPayments: string;
  appointments: number;
  salesCount: number;
}

interface BranchFigures extends Figures {
  branchId: string;
  branch: string;
  branchName: string;
  active: boolean;
}

interface FigureRow extends BranchFigures {
  doctorId: string;
  doctor: string;
}

const MONEY_KEYS = ['sales', 'officeSales', 'onlineSales', 'estimatedSales', 'appointmentPayments'] as const;
const COUNT_KEYS = ['appointments', 'salesCount'] as const;

function totalsOf(rows: Figures[]): Figures {
  const money = MONEY_KEYS.map((key) => [
    key,
    toMoney(rows.reduce((total, row) => total.plus(row[key]), new Decimal(0))).toFixed(2),
  ]);
  const counts = COUNT_KEYS.map((key) => [key, rows.reduce((total, row) => total + row[key], 0)]);
  return Object.fromEntries([...money, ...counts]) as unknown as Figures;
}

async function lockDoctor(manager: EntityManager, id: string) {
  const doctor = await repo(Doctor, manager)
    .createQueryBuilder('doc')
    .where('doc.id = :id', { id })
    .setLock('pessimistic_write')
    .getOne();
  if (!doctor) throw AppError.notFound('Doctor');
  return doctor;
}

function assertVisiting(doctor: Doctor | null) {
  if (!doctor?.visiting) throw AppError.notFound('Visiting doctor');
}

const requireVisiting = async (id: string) => assertVisiting(await repo(Doctor).findOneBy({ id }));

async function assertStayFits(
  manager: EntityManager,
  doctorId: string,
  input: VisitInput,
  excludeId?: string,
) {
  const branches = (await manager.query(
    `SELECT 1 FROM branches
      WHERE id = $1 AND kind::text = 'branch' AND status::text = 'active' AND deleted_at IS NULL`,
    [input.branchId],
  )) as unknown[];
  if (branches.length === 0) throw AppError.badRequest('The selected branch was not found or is not active');
  const clash = (await visitsOf([doctorId], { manager })).find(
    (v) =>
      v.id !== excludeId &&
      (input.to === null || v.from <= input.to) &&
      (v.to === null || v.to >= input.from),
  );
  if (clash)
    throw AppError.conflict(
      `These dates overlap the stay at ${clash.branchName} (${clash.from} to ${clash.to ?? 'further notice'}). Change that stay first.`,
    );
}

async function setVisiting(actor: Actor, id: string, visiting: boolean) {
  await withTransaction(async (em) => {
    const doctor = await lockDoctor(em, id);
    if (doctor.visiting === visiting) return;
    await repo(Doctor, em).update({ id }, { visiting, updatedBy: actor.userId });
    await auditService.record(
      {
        actor,
        branchId: doctor.branchId,
        action: visiting ? 'set_visiting' : 'unset_visiting',
        entity: 'doctor',
        entityId: id,
        before: { visiting: doctor.visiting },
        after: { visiting },
      },
      em,
    );
  });
}

async function branchFigures(
  from: string,
  to: string,
  filter: { doctorId?: string; branchId?: string },
): Promise<FigureRow[]> {
  return AppDataSource.query(
    `WITH visiting AS (
       SELECT d.id, d.display_name FROM doctors d
        WHERE d.visiting AND d.deleted_at IS NULL AND ($3::uuid IS NULL OR d.id = $3::uuid)
     ), mine AS MATERIALIZED (
       SELECT s.id, s.branch_id, s.date, s.sale_type::text AS sale_type, s.doctor_recorded, d.id AS doctor_id
         FROM sales s JOIN visiting d ON ${soldByDoctor('s', 'd')}
        WHERE s.deleted_at IS NULL
     ), movements AS (
       SELECT m.doctor_id, y.branch_id, m.sale_type, m.doctor_recorded, y.amount
         FROM sale_payments y JOIN mine m ON m.id = y.sale_id
        WHERE y.deleted_at IS NULL AND y.date BETWEEN $1 AND $2
       UNION ALL
       SELECT m.doctor_id, r.branch_id, m.sale_type, m.doctor_recorded, -r.refund_amount
         FROM sale_returns r JOIN mine m ON m.id = r.sale_id
        WHERE r.deleted_at IS NULL AND r.refund_date BETWEEN $1 AND $2
     ), sold AS (
       SELECT doctor_id, branch_id,
              SUM(amount) AS total,
              SUM(amount) FILTER (WHERE sale_type = 'office') AS office,
              SUM(amount) FILTER (WHERE sale_type = 'online') AS online,
              SUM(amount) FILTER (WHERE NOT doctor_recorded) AS estimated
         FROM movements GROUP BY 1, 2
     ), bills AS (
       SELECT doctor_id, branch_id, COUNT(*) AS n FROM mine WHERE date BETWEEN $1 AND $2 GROUP BY 1, 2
     ), paid AS (
       SELECT a.doctor_id, y.branch_id, SUM(y.amount) AS amount
         FROM appointment_payments y
         JOIN appointments a ON a.id = y.appointment_id
         JOIN visiting d ON d.id = a.doctor_id
        WHERE a.deleted_at IS NULL AND y.deleted_at IS NULL AND y.date BETWEEN $1 AND $2
        GROUP BY 1, 2
     ), booked AS (
       SELECT a.doctor_id, a.branch_id, COUNT(*) AS n
         FROM appointments a JOIN visiting d ON d.id = a.doctor_id
        WHERE a.deleted_at IS NULL AND a.date BETWEEN $1 AND $2
        GROUP BY 1, 2
     )
     SELECT d.id AS "doctorId", d.display_name AS doctor, br.id AS "branchId", br.code AS branch, br.name AS "branchName",
            COALESCE(sold.total, 0)::numeric(12,2)::text AS sales,
            COALESCE(sold.office, 0)::numeric(12,2)::text AS "officeSales",
            COALESCE(sold.online, 0)::numeric(12,2)::text AS "onlineSales",
            COALESCE(sold.estimated, 0)::numeric(12,2)::text AS "estimatedSales",
            COALESCE(paid.amount, 0)::numeric(12,2)::text AS "appointmentPayments",
            COALESCE(booked.n, 0)::int AS appointments, COALESCE(bills.n, 0)::int AS "salesCount",
            (sold.branch_id IS NOT NULL OR bills.branch_id IS NOT NULL OR paid.branch_id IS NOT NULL
              OR booked.branch_id IS NOT NULL) AS active
       FROM visiting d
       CROSS JOIN branches br
       LEFT JOIN sold ON sold.doctor_id = d.id AND sold.branch_id = br.id
       LEFT JOIN bills ON bills.doctor_id = d.id AND bills.branch_id = br.id
       LEFT JOIN paid ON paid.doctor_id = d.id AND paid.branch_id = br.id
       LEFT JOIN booked ON booked.doctor_id = d.id AND booked.branch_id = br.id
      WHERE br.kind::text = 'branch' AND br.deleted_at IS NULL AND ($4::uuid IS NULL OR br.id = $4::uuid)
      ORDER BY d.display_name, br.code`,
    [from, to, filter.doctorId ?? null, filter.branchId ?? null],
  );
}

export const visitingDoctorsService = {
  async list() {
    const doctors = (await AppDataSource.query(
      `SELECT d.id, d.display_name AS name, d.phone, d.status::text AS status, b.name AS "homeBranch"
         FROM doctors d JOIN branches b ON b.id = d.branch_id
        WHERE d.visiting AND d.deleted_at IS NULL ORDER BY d.display_name`,
    )) as { id: string; name: string; phone: string | null; status: string; homeBranch: string }[];
    const visits = await visitsOf(doctors.map((d) => d.id));
    return doctors.map((doctor) => {
      const own = visits.filter((v) => v.doctorId === doctor.id).reverse();
      return { ...doctor, currentVisit: visitOn(own, today()), visits: own };
    });
  },

  add: (actor: Actor, id: string) => setVisiting(actor, id, true),

  remove: (actor: Actor, id: string) => setVisiting(actor, id, false),

  async saveVisit(actor: Actor, doctorId: string, input: VisitInput, visitId?: string) {
    await withTransaction(async (em) => {
      assertVisiting(await lockDoctor(em, doctorId));
      const visits = repo(DoctorVisit, em);
      const existing = visitId ? await visits.findOneBy({ id: visitId, doctorId }) : null;
      if (visitId && !existing) throw AppError.notFound('Stay');
      await assertStayFits(em, doctorId, input, visitId);
      const before = existing
        ? { branchId: existing.branchId, from: existing.fromDate, to: existing.toDate }
        : null;
      const saved = await visits.save(
        visits.create({
          ...(existing ?? { doctorId, createdBy: actor.userId }),
          branchId: input.branchId,
          fromDate: input.from,
          toDate: input.to,
          updatedBy: actor.userId,
        }),
      );
      await auditService.record(
        {
          actor,
          branchId: input.branchId,
          action: existing ? 'update' : 'create',
          entity: 'doctor_visit',
          entityId: saved.id,
          before,
          after: { doctorId, ...input },
        },
        em,
      );
    });
  },

  async removeVisit(actor: Actor, doctorId: string, visitId: string) {
    await withTransaction(async (em) => {
      assertVisiting(await lockDoctor(em, doctorId));
      const visits = repo(DoctorVisit, em);
      const visit = await visits.findOneBy({ id: visitId, doctorId });
      if (!visit) throw AppError.notFound('Stay');
      await visits.update({ id: visitId }, { deletedBy: actor.userId });
      await visits.softDelete({ id: visitId });
      await auditService.record(
        {
          actor,
          branchId: visit.branchId,
          action: 'delete',
          entity: 'doctor_visit',
          entityId: visitId,
          before: { doctorId, branchId: visit.branchId, from: visit.fromDate, to: visit.toDate },
        },
        em,
      );
    });
  },

  async figures(from: string, to: string, filter: { doctorId?: string; branchId?: string } = {}) {
    const rows = await branchFigures(from, to, filter);
    const doctorIds = [...new Set(rows.map((r) => r.doctorId))];
    const visits = await visitsOf(doctorIds, { endingFrom: today() });
    return doctorIds.map((id) => {
      const own = rows.filter((r) => r.doctorId === id);
      return {
        doctorId: id,
        doctor: own[0]!.doctor,
        currentVisit: visitOn(
          visits.filter((v) => v.doctorId === id),
          today(),
        ),
        totals: totalsOf(own),
        branches: own.map(({ doctorId: _id, doctor: _name, ...branch }): BranchFigures => branch),
      };
    });
  },

  async summary(doctorId: string, period: VisitingDoctorPeriod) {
    await requireVisiting(doctorId);
    const day = today();
    const from = period.from ?? `${(period.to ?? day).slice(0, 7)}-01`;
    const to = period.to ?? (from > day ? from : day);
    const [figures] = await visitingDoctorsService.figures(from, to, { doctorId, branchId: period.branchId });
    if (!figures) throw AppError.notFound('Branch');
    return { period: { from, to }, ...figures };
  },

  async sales(doctorId: string, query: VisitingDoctorSalesQuery) {
    await requireVisiting(doctorId);
    const search = query.search ? `%${escapeLike(query.search)}%` : null;
    const params = [doctorId, query.from ?? null, query.to ?? null, query.branchId ?? null, search];
    const source = `FROM sales s
        JOIN doctors d ON d.id = $1 AND ${soldByDoctor('s', 'd')}
        JOIN branches b ON b.id = s.branch_id
        JOIN patients p ON p.id = s.patient_id
       WHERE s.deleted_at IS NULL
         AND ($2::date IS NULL OR s.date >= $2::date) AND ($3::date IS NULL OR s.date <= $3::date)
         AND ($4::uuid IS NULL OR s.branch_id = $4::uuid)
         AND ($5::text IS NULL OR s.invoice_no ILIKE $5 OR p.name ILIKE $5 OR p.phone ILIKE $5)`;
    const [items, counted] = (await Promise.all([
      AppDataSource.query(
        `SELECT s.id, s.branch_id AS "branchId", b.code AS "branchCode", b.name AS "branchName",
                s.invoice_no AS "invoiceNo", to_char(s.date, 'YYYY-MM-DD') AS date, s.sale_type::text AS "saleType",
                p.id AS "patientId", p.patient_no AS "patientNo", p.name AS patient, p.phone,
                s.total::text AS total, s.received::text AS received, s.remaining::text AS remaining,
                s.payment_status::text AS "paymentStatus", NOT s.doctor_recorded AS estimated
           ${source}
          ORDER BY s.date ${query.sort === 'date' ? 'ASC' : 'DESC'}, s.created_at DESC, s.id
          LIMIT $6 OFFSET $7`,
        [...params, query.pageSize, (query.page - 1) * query.pageSize],
      ),
      AppDataSource.query(`SELECT COUNT(*)::int AS total ${source}`, params),
    ])) as [Record<string, unknown>[], { total: number }[]];
    return { items, meta: pageMeta(query, counted[0]?.total ?? 0) };
  },
};
