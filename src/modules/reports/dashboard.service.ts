import { region } from '../../config/region';
import { AppDataSource } from '../../database/data-source';
import { Decimal, toMoney } from '../../database/transformers';
import { type Actor } from '../../lib/actor';
import { hasPermission } from '../../lib/permissions';
import { CLINIC_TIME_ZONE, today } from '../../lib/validation';
import { saleDoctorId, soldByDoctor } from '../doctors/doctor-visits';
import { visitingDoctorsService } from '../visiting-doctors/visiting-doctors.service';
import { type AttributedSale, splitOfficeSales } from './office-sales-split';
import { type ReportScope } from './reports.service';

type Row = Record<string, string | null>;

const one = async (sql: string, params: unknown[]) =>
  ((await AppDataSource.query(sql, params)) as Row[])[0] ?? {};
const many = (sql: string, params: unknown[]) => AppDataSource.query(sql, params) as Promise<Row[]>;

function branchClause(column: string, index: number) {
  return `($${index}::uuid IS NULL OR ${column} = $${index}::uuid)`;
}

const startOfDay = (day: string) => `((${day})::timestamp AT TIME ZONE '${CLINIC_TIME_ZONE}')`;
const enteredToday = (alias: string) =>
  `${alias}.created_at >= ${startOfDay('$2::date')} AND ${alias}.created_at < ${startOfDay('$2::date + 1')}`;
const enteredYesterday = (alias: string) =>
  `${alias}.created_at >= ${startOfDay('$2::date - 1')} AND ${alias}.created_at < ${startOfDay('$2::date')}`;

const SALE_OF_ROW = `(CASE WHEN br.kind::text = 'dispatch' THEN s.sale_type = 'online'
  ELSE s.branch_id = br.id AND s.sale_type <> 'online' END)`;
const saleMoney = (entered: string) => `(
  (SELECT COALESCE(SUM(y.amount), 0) FROM sale_payments y JOIN sales s ON s.id = y.sale_id
    WHERE s.deleted_at IS NULL AND y.deleted_at IS NULL AND ${SALE_OF_ROW} AND ${entered})
  - (SELECT COALESCE(SUM(r.refund_amount), 0) FROM sale_returns r JOIN sales s ON s.id = r.sale_id
    WHERE s.deleted_at IS NULL AND r.deleted_at IS NULL AND ${SALE_OF_ROW} AND ${entered}))`;
const appointmentMoney = (entered: string) => `(
  SELECT COALESCE(SUM(y.amount), 0) FROM appointment_payments y JOIN appointments a ON a.id = y.appointment_id
   WHERE a.deleted_at IS NULL AND y.deleted_at IS NULL AND a.branch_id = br.id AND ${entered})`;

const COUNTED_SALE = `s.deleted_at IS NULL AND s.payment_status IN ('paid', 'partial')
  AND (s.sale_type = 'office' OR s.delivery_status IN ('dispatched', 'delivered'))`;
const COUNTED_PAYMENT = 'y.deleted_at IS NULL AND y.approved_at IS NOT NULL';

function branchContribution(rows: Row[]) {
  const codes = [...new Set(rows.map((r) => r.branch))];
  const branches = codes.map((code) => {
    const own = rows.filter((r) => r.branch === code);
    return {
      branch: code,
      name: own[0]!.name,
      amount: own.reduce((sum, r) => sum.plus(r.amount ?? 0), new Decimal(0)),
      parts: own.map(({ branch: _b, name: _n, ...part }) => part),
    };
  });
  return {
    total: toMoney(branches.reduce((sum, b) => sum.plus(b.amount), new Decimal(0))),
    branches: branches
      .sort((a, b) => b.amount.comparedTo(a.amount))
      .map((b) => ({ ...b, amount: toMoney(b.amount) })),
  };
}

export const TOP_PRODUCT_RANGES = ['today', 'month', 'year'] as const;
export type TopProductRange = (typeof TOP_PRODUCT_RANGES)[number];

const dayOrToday = (date: string | undefined) => {
  const day = today();
  return date && date < day ? date : day;
};

function rangeAround(range: TopProductRange, date: string, until?: string) {
  if (range === 'today') {
    const end = until ? dayOrToday(until) : date;
    return end < date ? { from: end, to: date } : { from: date, to: end };
  }
  const [year, month] = date.split('-').map(Number) as [number, number];
  const end =
    range === 'year' ? `${year}-12-31` : new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return {
    from: range === 'year' ? `${year}-01-01` : `${date.slice(0, 7)}-01`,
    to: dayOrToday(end),
  };
}

export const dashboardService = {
  async bookedToday(branchId: string | null, onDate?: string) {
    const date = dayOrToday(onDate);
    const rows = await many(
      `SELECT br.code AS branch, br.name,
              (SELECT COUNT(*) FROM sales s
                WHERE s.deleted_at IS NULL AND ${SALE_OF_ROW} AND ${enteredToday('s')})::int AS "salesCount",
              ${saleMoney(enteredToday('s'))}::numeric(12,2)::text AS "salesAmount",
              (SELECT COUNT(*) FROM appointments a
                WHERE a.deleted_at IS NULL AND a.branch_id = br.id AND ${enteredToday('a')})::int AS "appointmentsCount",
              ${appointmentMoney(enteredToday('a'))}::numeric(12,2)::text AS "appointmentsAmount",
              (${saleMoney(enteredYesterday('s'))} + ${appointmentMoney(enteredYesterday('a'))})::numeric(12,2)::text AS "yesterdayAmount"
         FROM branches br
        WHERE br.deleted_at IS NULL
          AND (br.id = $1::uuid OR ($1::uuid IS NULL AND br.kind::text IN ('branch', 'dispatch')))
        ORDER BY br.kind::text = 'dispatch', br.code`,
      [branchId, date],
    );
    const sum = (key: string) =>
      toMoney(rows.reduce((total, row) => total.plus(row[key] ?? 0), new Decimal(0)));
    return {
      date,
      salesAmount: sum('salesAmount'),
      appointmentsAmount: sum('appointmentsAmount'),
      yesterdayAmount: sum('yesterdayAmount'),
      branches: rows.map(({ yesterdayAmount: _yesterday, ...row }) => row),
    };
  },

  async topProducts(scope: ReportScope, range: TopProductRange, date?: string, until?: string) {
    const { from, to } = rangeAround(range, dayOrToday(date), until);
    const rows = await many(
      `SELECT pr.name AS product, SUM(si.qty)::numeric(12,3)::text AS qty
         FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN products pr ON pr.id = si.product_id
        WHERE s.deleted_at IS NULL AND si.deleted_at IS NULL AND ${branchClause('s.branch_id', 1)}
          AND s.date BETWEEN $2 AND $3
        GROUP BY pr.name
        ORDER BY SUM(si.qty) DESC, pr.name`,
      [scope.branchId, from, to],
    );
    return { range, from, to, items: rows.map((r) => ({ product: r.product, qty: r.qty })) };
  },

  async dailyRevenue(actor: Actor, scope: ReportScope, month: string) {
    const [y, m] = month.split('-').map(Number) as [number, number];
    const dayCount = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const days = Array.from({ length: dayCount }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
    const from = days[0]!;
    const to = days[dayCount - 1]!;
    const b = scope.branchId;
    const can = (permission: Parameters<typeof hasPermission>[1]) => hasPermission(actor.role, permission);
    const series = (rows: Row[]) => days.map((d) => rows.find((r) => r.day === d)?.amount ?? '0');

    const [salesRows, appointmentRows, countRows] = await Promise.all([
      can('sales.view')
        ? many(
            `SELECT t.day, SUM(t.amount)::numeric(12,2)::text AS amount FROM (
             SELECT to_char(y.date, 'YYYY-MM-DD') AS day, y.amount
               FROM sale_payments y JOIN sales s ON s.id = y.sale_id
              WHERE ${COUNTED_SALE} AND ${COUNTED_PAYMENT} AND ${branchClause('y.branch_id', 1)} AND y.date BETWEEN $2 AND $3
             UNION ALL
             SELECT to_char(r.refund_date, 'YYYY-MM-DD'), -r.refund_amount
               FROM sale_returns r JOIN sales s ON s.id = r.sale_id
              WHERE ${COUNTED_SALE} AND r.deleted_at IS NULL AND r.refund_amount > 0 AND ${branchClause('r.branch_id', 1)} AND r.refund_date BETWEEN $2 AND $3
            ) t GROUP BY 1`,
            [b, from, to],
          )
        : null,
      can('appointments.view')
        ? many(
            `SELECT to_char(y.date, 'YYYY-MM-DD') AS day, SUM(y.amount)::numeric(12,2)::text AS amount
               FROM appointment_payments y JOIN appointments a ON a.id = y.appointment_id
              WHERE a.deleted_at IS NULL AND y.deleted_at IS NULL AND ${branchClause('y.branch_id', 1)}
                AND ($4::uuid IS NULL OR a.doctor_id = $4) AND y.date BETWEEN $2 AND $3
              GROUP BY 1`,
            [b, from, to, scope.doctorId],
          )
        : null,
      can('appointments.view')
        ? many(
            `SELECT to_char(a.date, 'YYYY-MM-DD') AS day, COUNT(*)::int AS count
               FROM appointments a
              WHERE a.deleted_at IS NULL AND ${branchClause('a.branch_id', 1)}
                AND ($4::uuid IS NULL OR a.doctor_id = $4) AND a.date BETWEEN $2 AND LEAST($3::date, $5::date)
              GROUP BY 1`,
            [b, from, to, scope.doctorId, today()],
          )
        : null,
    ]);

    return {
      month,
      days,
      ...(salesRows ? { salesAmount: series(salesRows) } : {}),
      ...(appointmentRows ? { appointmentAmount: series(appointmentRows) } : {}),
      ...(countRows
        ? { appointmentCount: days.map((d) => Number(countRows.find((r) => r.day === d)?.count ?? 0)) }
        : {}),
    };
  },

  async kpis(actor: Actor, scope: ReportScope, year?: number, period: { from?: string; to?: string } = {}) {
    const day = today();
    const month = day.slice(0, 7);
    const from = period.from ?? `${month}-01`;
    const to = period.to ?? (period.from && period.from > day ? period.from : day);
    const chartYear = year ?? Number(day.slice(0, 4));
    const b = scope.branchId;
    const can = (permission: Parameters<typeof hasPermission>[1]) => hasPermission(actor.role, permission);
    const result: Record<string, unknown> = {
      date: day,
      month,
      period: { from, to },
      scope: b ? 'branch' : 'all_branches',
    };

    const counts = one(
      `SELECT (SELECT COUNT(*) FROM patients p WHERE p.deleted_at IS NULL AND ($1::uuid IS NULL OR p.created_in_branch_id = $1
                 OR EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id = p.id AND a.branch_id = $1 AND a.deleted_at IS NULL)))::int AS patients,
              (SELECT COUNT(*) FROM products pr WHERE pr.deleted_at IS NULL AND pr.status = 'active' AND ${branchClause('pr.branch_id', 1)})::int AS products`,
      [b],
    );

    let salesToday: Promise<Row> | null = null;
    let salesPeriod: Promise<Row> | null = null;
    let pending: Promise<Row> | null = null;
    if (can('sales.view')) {
      const sales = (from: string, to: string) =>
        one(
          `SELECT (SELECT COUNT(*) FROM sales s WHERE s.deleted_at IS NULL AND ${branchClause('s.branch_id', 1)} AND s.date BETWEEN $2 AND $3)::int AS bills,
                  (SELECT COALESCE(SUM(si.qty), 0) FROM sale_items si JOIN sales s ON s.id = si.sale_id
                    WHERE s.deleted_at IS NULL AND si.deleted_at IS NULL AND ${branchClause('s.branch_id', 1)} AND s.date BETWEEN $2 AND $3)::numeric(12,3)::text AS qty,
                  ((SELECT COALESCE(SUM(y.amount), 0) FROM sale_payments y JOIN sales s ON s.id = y.sale_id
                    WHERE ${COUNTED_SALE} AND ${COUNTED_PAYMENT} AND ${branchClause('y.branch_id', 1)} AND y.date BETWEEN $2 AND $3)
                   - (SELECT COALESCE(SUM(r.refund_amount), 0) FROM sale_returns r JOIN sales s ON s.id = r.sale_id
                    WHERE ${COUNTED_SALE} AND r.deleted_at IS NULL AND ${branchClause('r.branch_id', 1)} AND r.refund_date BETWEEN $2 AND $3))::numeric(12,2)::text AS revenue,
                  (SELECT COALESCE(SUM(r.refund_amount), 0) FROM sale_returns r JOIN sales s ON s.id = r.sale_id
                    WHERE ${COUNTED_SALE} AND r.deleted_at IS NULL AND ${branchClause('r.branch_id', 1)} AND r.refund_date BETWEEN $2 AND $3)::numeric(12,2)::text AS refunds`,
          [b, from, to],
        );
      salesToday = sales(day, day);
      salesPeriod = sales(from, to);
      pending = one(
        `SELECT COUNT(*)::int AS count FROM sales s WHERE s.deleted_at IS NULL AND s.delivery_status = 'pending' AND ${branchClause('s.branch_id', 1)}`,
        [b],
      );
    }

    let appointmentsToday: Promise<Row> | null = null;
    let appointmentsPeriod: Promise<Row> | null = null;
    if (can('appointments.view')) {
      const appointments = (from: string, to: string) =>
        one(
          `SELECT (SELECT COUNT(*) FROM appointments a WHERE a.deleted_at IS NULL AND ${branchClause('a.branch_id', 1)}
                     AND ($4::uuid IS NULL OR a.doctor_id = $4) AND a.date BETWEEN $2 AND $3)::int AS count,
                  (SELECT COALESCE(SUM(y.amount), 0) FROM appointment_payments y JOIN appointments a ON a.id = y.appointment_id
                    WHERE a.deleted_at IS NULL AND y.deleted_at IS NULL AND ${branchClause('y.branch_id', 1)}
                      AND ($4::uuid IS NULL OR a.doctor_id = $4) AND y.date BETWEEN $2 AND $3)::numeric(12,2)::text AS amount`,
          [b, from, to, scope.doctorId],
        );
      appointmentsToday = appointments(day, day);
      appointmentsPeriod = appointments(from, to);
    }

    let stock: Promise<[Row, Row, Row]> | null = null;
    if (can('stock.view') || can('inventoryReport.view')) {
      const movement = (from: string, to: string) =>
        one(
          `SELECT COALESCE(SUM(m.qty) FILTER (WHERE m.type IN ('purchase_in', 'stock_in')), 0)::numeric(12,3)::text AS "stockIn",
                  COALESCE(-SUM(m.qty) FILTER (WHERE m.type = 'stock_out'), 0)::numeric(12,3)::text AS "stockOut"
             FROM stock_movements m WHERE ${branchClause('m.branch_id', 1)} AND m.date BETWEEN $2 AND $3`,
          [b, from, to],
        );
      stock = Promise.all([
        movement(day, day),
        movement(from, to),
        one(
          `SELECT COUNT(*)::int AS count FROM product_stock_balances v WHERE v.is_low_stock AND ${branchClause('v.branch_id', 1)}`,
          [b],
        ),
      ]);
    }

    const charts: Record<string, unknown> = { year: chartYear };
    const months = Array.from({ length: 12 }, (_, i) => `${chartYear}-${String(i + 1).padStart(2, '0')}`);
    const series = (rows: Row[], key: string) =>
      months.map((m) => rows.find((r) => r.month === m)?.[key] ?? '0');
    let salesChart: Promise<[Row[], Row[]]> | null = null;
    if (can('sales.view')) {
      salesChart = Promise.all([
        many(
          `SELECT t.month, SUM(t.amount)::numeric(12,2)::text AS amount FROM (
           SELECT to_char(y.date, 'YYYY-MM') AS month, y.amount
             FROM sale_payments y JOIN sales s ON s.id = y.sale_id
            WHERE ${COUNTED_SALE} AND ${COUNTED_PAYMENT} AND ${branchClause('y.branch_id', 1)} AND EXTRACT(YEAR FROM y.date) = $2
           UNION ALL
           SELECT to_char(r.refund_date, 'YYYY-MM'), -r.refund_amount
             FROM sale_returns r JOIN sales s ON s.id = r.sale_id
            WHERE ${COUNTED_SALE} AND r.deleted_at IS NULL AND r.refund_amount > 0 AND ${branchClause('r.branch_id', 1)} AND EXTRACT(YEAR FROM r.refund_date) = $2
          ) t GROUP BY 1`,
          [b, chartYear],
        ),
        many(
          `SELECT pr.name AS product, to_char(s.date, 'YYYY-MM') AS month, SUM(si.qty)::numeric(12,3)::text AS qty
           FROM sale_items si JOIN sales s ON s.id = si.sale_id JOIN products pr ON pr.id = si.product_id
          WHERE s.deleted_at IS NULL AND si.deleted_at IS NULL AND ${branchClause('s.branch_id', 1)} AND EXTRACT(YEAR FROM s.date) = $2
          GROUP BY 1, 2`,
          [b, chartYear],
        ),
      ]);
    }
    let appointmentsChart: Promise<[Row[], Row[]]> | null = null;
    if (can('appointments.view')) {
      appointmentsChart = Promise.all([
        many(
          `SELECT to_char(y.date, 'YYYY-MM') AS month, SUM(y.amount)::numeric(12,2)::text AS amount
             FROM appointment_payments y JOIN appointments a ON a.id = y.appointment_id
            WHERE a.deleted_at IS NULL AND y.deleted_at IS NULL AND ${branchClause('y.branch_id', 1)}
              AND ($3::uuid IS NULL OR a.doctor_id = $3) AND EXTRACT(YEAR FROM y.date) = $2
            GROUP BY 1`,
          [b, chartYear, scope.doctorId],
        ),
        many(
          `SELECT to_char(a.date, 'YYYY-MM') AS month, COUNT(*)::int AS count
             FROM appointments a
            WHERE a.deleted_at IS NULL AND ${branchClause('a.branch_id', 1)}
              AND ($3::uuid IS NULL OR a.doctor_id = $3) AND EXTRACT(YEAR FROM a.date) = $2 AND a.date <= $4::date
            GROUP BY 1`,
          [b, chartYear, scope.doctorId, day],
        ),
      ]);
    }

    let byBranch: Promise<Row[]> | null = null;
    let onlineTotal: Promise<Row> | null = null;
    if (!b && can('sales.view')) {
      onlineTotal = one(
        `SELECT d.name, d.code,
                ((SELECT COALESCE(SUM(y.amount), 0) FROM sale_payments y JOIN sales s ON s.id = y.sale_id
                    WHERE ${COUNTED_SALE} AND ${COUNTED_PAYMENT} AND y.date BETWEEN $1 AND $2 AND s.sale_type = 'online')
                 - (SELECT COALESCE(SUM(r.refund_amount), 0) FROM sale_returns r JOIN sales s ON s.id = r.sale_id
                    WHERE ${COUNTED_SALE} AND r.deleted_at IS NULL AND r.refund_date BETWEEN $1 AND $2 AND s.sale_type = 'online'))::numeric(12,2)::text AS amount
           FROM (SELECT name, code FROM branches WHERE kind::text = 'dispatch' AND deleted_at IS NULL LIMIT 1) d`,
        [from, to],
      );
      const salesOf = (type: string | null) =>
        `((SELECT COALESCE(SUM(y.amount), 0) FROM sale_payments y JOIN sales s ON s.id = y.sale_id
            WHERE ${COUNTED_SALE} AND ${COUNTED_PAYMENT} AND y.branch_id = br.id AND y.date BETWEEN $1 AND $2${type ? ` AND s.sale_type = '${type}'` : ''})
          - (SELECT COALESCE(SUM(r.refund_amount), 0) FROM sale_returns r JOIN sales s ON s.id = r.sale_id
            WHERE ${COUNTED_SALE} AND r.deleted_at IS NULL AND r.branch_id = br.id AND r.refund_date BETWEEN $1 AND $2${type ? ` AND s.sale_type = '${type}'` : ''}))::numeric(12,2)::text`;
      byBranch = many(
        `SELECT br.code AS branch, br.name,
                ${salesOf(null)} AS "salesMonth",
                ${salesOf('office')} AS "officeSalesMonth",
                ${salesOf('online')} AS "onlineSalesMonth",
                (SELECT COALESCE(SUM(y.amount), 0) FROM appointment_payments y JOIN appointments a ON a.id = y.appointment_id
                  WHERE a.deleted_at IS NULL AND y.deleted_at IS NULL AND y.branch_id = br.id AND y.date BETWEEN $1 AND $2)::numeric(12,2)::text AS "appointmentsMonth",
                (SELECT COUNT(*) FROM appointments a
                  WHERE a.deleted_at IS NULL AND a.branch_id = br.id AND a.date BETWEEN $1 AND $2)::int AS appointments
           FROM branches br WHERE br.deleted_at IS NULL AND br.kind = 'branch' ORDER BY br.code`,
        [from, to],
      );
    }

    let doctorRows: Promise<Row[]> | null = null;
    let officeSaleRows: Promise<AttributedSale[]> | null = null;
    let billRows: Promise<Row[]> | null = null;
    let contributionRows: Promise<Row[]> | null = null;
    let visitingRows: ReturnType<typeof visitingDoctorsService.figures> | null = null;
    if (!b && actor.role === 'super_admin' && region.clinic) {
      visitingRows = visitingDoctorsService.figures(from, to);
      contributionRows = many(
        `WITH money AS (
           SELECT y.branch_id, s.sale_type::text AS kind, y.amount, ${saleDoctorId('s')} AS doctor_id
             FROM sale_payments y JOIN sales s ON s.id = y.sale_id
            WHERE ${COUNTED_SALE} AND ${COUNTED_PAYMENT} AND y.date BETWEEN $1 AND $2
           UNION ALL
           SELECT r.branch_id, s.sale_type::text, -r.refund_amount, ${saleDoctorId('s')}
             FROM sale_returns r JOIN sales s ON s.id = r.sale_id
            WHERE ${COUNTED_SALE} AND r.deleted_at IS NULL AND r.refund_amount > 0 AND r.refund_date BETWEEN $1 AND $2
           UNION ALL
           SELECT y.branch_id, 'appointment', y.amount, a.doctor_id
             FROM appointment_payments y JOIN appointments a ON a.id = y.appointment_id
            WHERE a.deleted_at IS NULL AND y.deleted_at IS NULL AND y.date BETWEEN $1 AND $2
         )
         SELECT br.code AS branch, br.name, d.id AS "doctorId", d.display_name AS doctor,
                SUM(m.amount)::numeric(12,2)::text AS amount,
                COALESCE(SUM(m.amount) FILTER (WHERE m.kind = 'appointment'), 0)::numeric(12,2)::text AS "appointmentPay",
                COALESCE(SUM(m.amount) FILTER (WHERE m.kind = 'office'), 0)::numeric(12,2)::text AS "officeSales",
                COALESCE(SUM(m.amount) FILTER (WHERE m.kind = 'online'), 0)::numeric(12,2)::text AS "onlineSales",
                (SELECT COUNT(*) FROM appointments a
                  WHERE a.deleted_at IS NULL AND a.doctor_id = d.id AND a.branch_id = br.id
                    AND a.date BETWEEN $1 AND $2)::int AS appointments
           FROM money m
           LEFT JOIN doctors d ON d.id = m.doctor_id
           LEFT JOIN branches home ON home.id = d.branch_id AND NOT d.visiting AND home.deleted_at IS NULL AND home.kind = 'branch'
           JOIN branches br ON br.id = CASE WHEN m.kind = 'online' THEN COALESCE(home.id, m.branch_id) ELSE m.branch_id END
          GROUP BY br.id, d.id
         HAVING SUM(m.amount) <> 0
          ORDER BY br.code, SUM(m.amount) DESC`,
        [from, to],
      );
      billRows = many(
        `SELECT b."doctorId", b.branch, SUM(b.amount)::numeric(12,2)::text AS amount
           FROM (
             SELECT d.id AS "doctorId", s.total - s.delivery_charge AS amount,
                    CASE WHEN ${COUNTED_SALE} AND NOT EXISTS (
                           SELECT 1 FROM sale_payments y
                            WHERE y.sale_id = s.id AND y.deleted_at IS NULL AND y.approved_at IS NULL)
                         THEN br.code END AS branch
               FROM sales s
               JOIN branches br ON br.id = s.branch_id
               JOIN doctors d ON d.deleted_at IS NULL AND ${soldByDoctor('s', 'd')}
              WHERE s.deleted_at IS NULL AND s.date BETWEEN $1 AND $2
           ) b
          GROUP BY 1, 2 HAVING SUM(b.amount) <> 0
          ORDER BY b.branch NULLS LAST`,
        [from, to],
      );
      officeSaleRows = AppDataSource.query(
        `SELECT br.code AS branch, t.amount::numeric(12,2)::text AS amount, COALESCE(seen.doctors, '[]') AS doctors
           FROM (
             SELECT m.sale_id, m.branch_id, SUM(m.amount) AS amount
               FROM (
                 SELECT y.sale_id, y.branch_id, y.amount
                   FROM sale_payments y JOIN sales s ON s.id = y.sale_id
                  WHERE ${COUNTED_SALE} AND ${COUNTED_PAYMENT} AND s.sale_type = 'office' AND y.date BETWEEN $1 AND $2
                 UNION ALL
                 SELECT r.sale_id, r.branch_id, -r.refund_amount
                   FROM sale_returns r JOIN sales s ON s.id = r.sale_id
                  WHERE ${COUNTED_SALE} AND r.deleted_at IS NULL AND s.sale_type = 'office' AND r.refund_date BETWEEN $1 AND $2
               ) m GROUP BY m.sale_id, m.branch_id
           ) t
           JOIN sales s ON s.id = t.sale_id
           JOIN branches br ON br.id = t.branch_id
           LEFT JOIN LATERAL (
             SELECT json_agg(json_build_object('id', d.id, 'name', d.display_name) ORDER BY d.display_name) AS doctors
               FROM doctors d WHERE ${soldByDoctor('s', 'd')}
           ) seen ON true`,
        [from, to],
      ) as Promise<AttributedSale[]>;
      doctorRows = many(
        `SELECT br.code AS branch, br.name AS "branchName", d.id AS "doctorId", d.display_name AS doctor,
                d.commission_percent::text AS "commissionPercent",
                (SELECT COALESCE(SUM(y.amount), 0) FROM appointment_payments y JOIN appointments a ON a.id = y.appointment_id
                  WHERE a.deleted_at IS NULL AND y.deleted_at IS NULL AND a.doctor_id = d.id AND y.branch_id = br.id
                    AND y.date BETWEEN $1 AND $2)::numeric(12,2)::text AS revenue,
                (SELECT COUNT(*) FROM appointments a
                  WHERE a.deleted_at IS NULL AND a.doctor_id = d.id AND a.branch_id = br.id
                    AND a.date BETWEEN $1 AND $2)::int AS appointments,
                (SELECT COALESCE(SUM(s.total - s.delivery_charge), 0) FROM sales s
                  WHERE s.deleted_at IS NULL AND s.date BETWEEN $1 AND $2
                    AND ${soldByDoctor('s', 'd')}
                )::numeric(12,2)::text AS "patientSales",
                (SELECT COALESCE(SUM(ROUND((s.total - s.delivery_charge) * d.commission_percent / 100, 2)), 0) FROM sales s
                  WHERE s.deleted_at IS NULL AND s.date BETWEEN $1 AND $2
                    AND ${soldByDoctor('s', 'd')}
                )::numeric(12,2)::text AS commission,
                sold.office::numeric(12,2)::text AS "officeSales",
                sold.online::numeric(12,2)::text AS "onlineSales"
           FROM doctors d JOIN branches br ON br.id = d.branch_id
           CROSS JOIN LATERAL (
             SELECT COALESCE(SUM(t.amount) FILTER (WHERE t.sale_type = 'office'), 0) AS office,
                    COALESCE(SUM(t.amount) FILTER (WHERE t.sale_type = 'online'), 0) AS online
               FROM (
                 SELECT s.sale_type, y.amount
                   FROM sale_payments y JOIN sales s ON s.id = y.sale_id
                  WHERE ${COUNTED_SALE} AND ${COUNTED_PAYMENT} AND (s.sale_type = 'online' OR y.branch_id = br.id)
                    AND y.date BETWEEN $1 AND $2 AND ${soldByDoctor('s', 'd')}
                 UNION ALL
                 SELECT s.sale_type, -r.refund_amount
                   FROM sale_returns r JOIN sales s ON s.id = r.sale_id
                  WHERE ${COUNTED_SALE} AND r.deleted_at IS NULL AND (s.sale_type = 'online' OR r.branch_id = br.id)
                    AND r.refund_date BETWEEN $1 AND $2 AND ${soldByDoctor('s', 'd')}
               ) t
           ) sold
          WHERE d.deleted_at IS NULL AND NOT d.visiting AND br.deleted_at IS NULL AND br.kind = 'branch'
          ORDER BY br.code, d.display_name`,
        [from, to],
      );
    }

    const [
      countsRow,
      todaySales,
      periodSales,
      pendingRow,
      todayAppointments,
      periodAppointments,
      stockRows,
      salesSeries,
      appointmentSeries,
      branches,
      doctors,
      online,
      visiting,
      officeSales,
      bills,
      contribution,
    ] = await Promise.all([
      counts,
      salesToday,
      salesPeriod,
      pending,
      appointmentsToday,
      appointmentsPeriod,
      stock,
      salesChart,
      appointmentsChart,
      byBranch,
      doctorRows,
      onlineTotal,
      visitingRows,
      officeSaleRows,
      billRows,
      contributionRows,
    ]);

    result.counts = countsRow;
    if (todaySales && periodSales) {
      result.sales = { today: todaySales, month: periodSales };
      result.pendingDeliveries = pendingRow?.count;
    }
    if (todayAppointments && periodAppointments) {
      result.appointments = { today: todayAppointments, month: periodAppointments };
    }
    if (can('sales.view') && can('appointmentPayments.view') && !scope.doctorId) {
      result.revenueSplit = {
        month,
        sales: periodSales?.revenue ?? '0',
        consultations: periodAppointments?.amount ?? '0',
      };
    }
    if (stockRows) {
      result.stock = { today: stockRows[0], month: stockRows[1], lowStockCount: stockRows[2].count };
    }
    if (salesSeries) {
      const [rows, products] = salesSeries;
      charts.salesAmount = series(rows, 'amount');
      const names = [...new Set(products.map((p) => p.product as string))];
      charts.productSales = names.map((name) => ({
        product: name,
        qty: series(
          products.filter((p) => p.product === name),
          'qty',
        ),
      }));
    }
    if (appointmentSeries) {
      const [amounts, counts] = appointmentSeries;
      charts.appointmentAmount = series(amounts, 'amount');
      charts.appointmentCount = series(counts, 'count').map(Number);
    }
    result.charts = { months, ...charts };
    if (branches) result.byBranch = branches;
    if (online && online.name)
      result.onlineSales = { name: online.name, code: online.code ?? 'ALC', amount: online.amount ?? '0' };
    if (doctors) {
      const active = doctors.filter(
        (d) =>
          [d.revenue, d.commission, d.officeSales, d.onlineSales].some((v) => Number(v) !== 0) ||
          Number(d.appointments) > 0,
      );
      const visited = (visiting ?? []).flatMap((v) => v.branches).filter((v) => v.active);
      const names = new Map([
        ...active.map((d) => [d.branch, d.branchName] as const),
        ...visited.map((v) => [v.branch, v.branchName] as const),
      ]);
      const codes = [...names.keys()].sort();
      result.doctorsByBranch = codes.map((code) => {
        const rows = active.filter((d) => d.branch === code);
        return {
          branch: code,
          name: names.get(code),
          doctors: rows.map(({ branch: _b, branchName: _n, ...d }) => ({
            ...d,
            bills: (bills ?? [])
              .filter((bill) => bill.doctorId === d.doctorId)
              .map(({ branch, amount }) => ({ branch, amount })),
          })),
          otherOfficeSales: splitOfficeSales(
            (officeSales ?? []).filter((sale) => sale.branch === code),
            new Set(rows.filter((d) => Number(d.revenue) > 0).map((d) => d.doctorId as string)),
          ),
        };
      });
    }
    if (contribution) result.contribution = branchContribution(contribution);
    if (visiting?.length) result.visitingDoctors = visiting;
    return result;
  },
};
