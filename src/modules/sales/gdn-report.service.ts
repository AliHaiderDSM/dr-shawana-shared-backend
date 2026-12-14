import { AppDataSource } from '../../database/data-source';
import { AppError } from '../../lib/errors';
import type { Role } from '../../lib/permissions';
import { CLINIC_TIME_ZONE } from '../../lib/validation';
import { saleReplacements, saleSummaries } from '../returns/sale-links';
import { isDispatchBranch } from './fulfilment';
import type { GDN_REPORT_TYPES } from './sales.schemas';

const canViewGdn = (superAdmin: boolean, dispatch: boolean, role?: Role) =>
  superAdmin || dispatch || role === 'accountant';

const GDN_FORBIDDEN = 'The GDN report is for the Dispatch Department, accountants and the Super Admin';

type GdnReportType = (typeof GDN_REPORT_TYPES)[number];

interface OrderRow {
  id: string;
  saleType: 'online' | 'office';
  invoiceNo: string;
  gdnNo: string | null;
  date: string;
  enteredAt: Date;
  dispatchedOn: string | null;
  cancelledOn: string | null;
  deliveryStatus: string;
  paymentStatus: string;
  total: string;
  received: string;
  remaining: string;
  lastPaidOn: string | null;
  returned: boolean;
  city: string | null;
  customerName: string | null;
  customerPhone: string | null;
  bookedCode: string | null;
  bookedName: string | null;
}

const STOCK_COLUMNS = ['opening', 'stockIn', 'gdnOut', 'returned', 'otherOut', 'closing'] as const;
type StockColumn = (typeof STOCK_COLUMNS)[number];

const ENTERED_DAY = `(s.created_at AT TIME ZONE '${CLINIC_TIME_ZONE}')::date`;

const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const sum = (rows: { total: string }[]) => rows.reduce((total, r) => total + Number(r.total), 0).toFixed(2);

export const gdnReportService = {
  async day(
    branchId: string,
    date: string,
    superAdmin: boolean,
    wanted: GdnReportType = 'online',
    role?: Role,
  ) {
    return this.period(branchId, date, date, superAdmin, wanted, {}, role);
  },

  async stock(
    branchId: string,
    from: string,
    to: string,
    superAdmin: boolean,
    wanted: GdnReportType = 'online',
    role?: Role,
  ) {
    if (from > to) throw AppError.badRequest('The start date must be on or before the end date');
    const dispatch = await isDispatchBranch(AppDataSource.manager, branchId);
    if (!canViewGdn(superAdmin, dispatch, role)) {
      throw AppError.forbidden(GDN_FORBIDDEN);
    }
    const type: GdnReportType = superAdmin ? wanted : 'online';
    const counters =
      type !== 'online' && dispatch
        ? (
            (await AppDataSource.query(
              `SELECT id FROM branches WHERE kind::text = 'branch' AND deleted_at IS NULL`,
            )) as { id: string }[]
          ).map((b) => b.id)
        : [];
    const branchIds = [...new Set([...(type === 'office' && dispatch ? [] : [branchId]), ...counters])];
    const rows = (await AppDataSource.query(
      `SELECT MIN(p.name) AS name,
              COALESCE(SUM(m.qty) FILTER (WHERE m.date < $2), 0)::text AS opening,
              COALESCE(SUM(m.qty) FILTER (WHERE m.date BETWEEN $2 AND $3
                AND m.type IN ('purchase_in', 'stock_in', 'manufacturing_in')), 0)::text AS "stockIn",
              COALESCE(-SUM(m.qty) FILTER (WHERE m.date BETWEEN $2 AND $3
                AND m.type IN ('sale', 'sale_edit_adjust')), 0)::text AS "gdnOut",
              COALESCE(SUM(m.qty) FILTER (WHERE m.date BETWEEN $2 AND $3 AND m.type = 'sale_return'), 0)::text AS returned,
              COALESCE(-SUM(m.qty) FILTER (WHERE m.date BETWEEN $2 AND $3
                AND m.type IN ('stock_out', 'replacement', 'adjustment')), 0)::text AS "otherOut",
              COALESCE(SUM(m.qty) FILTER (WHERE m.date <= $3), 0)::text AS closing
         FROM products p
         JOIN stock_movements m ON m.product_id = p.id AND m.branch_id = p.branch_id
        WHERE p.branch_id = ANY($1::uuid[]) AND p.deleted_at IS NULL
        GROUP BY lower(trim(p.name))
        ORDER BY MIN(p.name)`,
      [branchIds, from, to],
    )) as Record<'name' | StockColumn, string>[];
    const products = rows
      .map((r) => ({
        name: r.name,
        ...(Object.fromEntries(STOCK_COLUMNS.map((c) => [c, Number(r[c]).toString()])) as Record<
          StockColumn,
          string
        >),
      }))
      .filter((r) => STOCK_COLUMNS.some((c) => Number(r[c]) !== 0));
    const totals = Object.fromEntries(
      STOCK_COLUMNS.map((c) => [c, products.reduce((total, r) => total + Number(r[c]), 0).toString()]),
    ) as Record<StockColumn, string>;
    return { from, to, type, products, totals };
  },

  async period(
    branchId: string,
    from: string,
    to: string,
    superAdmin: boolean,
    wanted: GdnReportType = 'online',
    entered: { from?: string; to?: string } = {},
    role?: Role,
  ) {
    if (from > to) throw AppError.badRequest('The start date must be on or before the end date');
    if (daysBetween(from, to) > 366) throw AppError.badRequest('Choose at most one year');
    const dispatch = await isDispatchBranch(AppDataSource.manager, branchId);
    const type: GdnReportType = superAdmin ? wanted : 'online';
    if (!canViewGdn(superAdmin, dispatch, role)) {
      throw AppError.forbidden(GDN_FORBIDDEN);
    }
    const column = dispatch ? 's.fulfillment_branch_id' : 's.branch_id';
    const [branch] = (await AppDataSource.query('SELECT name, code FROM branches WHERE id = $1', [
      branchId,
    ])) as { name: string; code: string }[];
    if (!branch) throw AppError.notFound('Branch');
    const select = `SELECT s.id, s.sale_type AS "saleType", s.invoice_no AS "invoiceNo", s.gdn_no AS "gdnNo", s.date::text AS date, s.created_at AS "enteredAt",
              s.dispatched_on::text AS "dispatchedOn", s.cancelled_on::text AS "cancelledOn",
              s.delivery_status AS "deliveryStatus", s.payment_status AS "paymentStatus",
              s.total::text AS total, s.received::text AS received, s.remaining::text AS remaining,
              (SELECT MAX(sp.date)::text FROM sale_payments sp WHERE sp.sale_id = s.id AND sp.deleted_at IS NULL) AS "lastPaidOn",
              EXISTS (SELECT 1 FROM sale_returns rt WHERE rt.sale_id = s.id AND rt.deleted_at IS NULL) AS returned,
              COALESCE(s.patient_city, s.city) AS city,
              p.name AS "customerName", p.phone AS "customerPhone",
              b.code AS "bookedCode", b.name AS "bookedName"
         FROM sales s
         LEFT JOIN patients p ON p.id = s.patient_id
         LEFT JOIN branches b ON b.id = s.branch_id`;
    const onlineRows =
      type === 'office'
        ? []
        : ((await AppDataSource.query(
            `${select}
        WHERE ${column} = $1 AND s.sale_type = 'online' AND s.deleted_at IS NULL
          AND s.date <= $3::date
          AND (s.dispatched_on IS NULL OR s.dispatched_on >= $2::date)
          AND (s.cancelled_on IS NULL OR s.cancelled_on >= $2::date)
          AND NOT (s.delivery_status = 'cancelled' AND s.cancelled_on IS NULL)
          AND ($4::date IS NULL OR ${ENTERED_DAY} >= $4::date)
          AND ($5::date IS NULL OR ${ENTERED_DAY} <= $5::date)
        ORDER BY s.date, s.invoice_seq`,
            [branchId, from, to, entered.from ?? null, entered.to ?? null],
          )) as OrderRow[]);
    const officeRows =
      type === 'online'
        ? []
        : ((await AppDataSource.query(
            `${select}
        WHERE (${dispatch ? '$1::uuid IS NOT NULL' : 's.branch_id = $1'}) AND s.sale_type = 'office' AND s.deleted_at IS NULL
          AND s.date BETWEEN $2::date AND $3::date
          AND ($4::date IS NULL OR ${ENTERED_DAY} >= $4::date)
          AND ($5::date IS NULL OR ${ENTERED_DAY} <= $5::date)
        ORDER BY s.date, b.code, s.invoice_seq`,
            [branchId, from, to, entered.from ?? null, entered.to ?? null],
          )) as OrderRow[]);
    const rows = [...onlineRows, ...officeRows];
    const items = rows.length
      ? ((await AppDataSource.query(
          `SELECT i.sale_id AS "saleId", COALESCE(pr.name, bu.name, 'Item') AS name, i.qty::text AS qty
             FROM sale_items i
             LEFT JOIN products pr ON pr.id = i.product_id
             LEFT JOIN bundles bu ON bu.id = i.bundle_id
            WHERE i.sale_id = ANY($1::uuid[]) AND i.deleted_at IS NULL
            ORDER BY i.created_at`,
          [rows.map((r) => r.id)],
        )) as { saleId: string; name: string; qty: string }[])
      : [];
    const pieces = rows.length
      ? ((await AppDataSource.query(
          `SELECT ii.sale_id AS "saleId", pr.name, array_agg(ii.serial ORDER BY ii.serial_no) AS serials
             FROM inventory_items ii JOIN products pr ON pr.id = ii.product_id
            WHERE ii.sale_id = ANY($1::uuid[]) AND ii.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM inventory_item_events re
                    WHERE re.item_id = ii.id AND re.reference_type = 'sale_replacement' AND re.type = 'sold'
                      AND re.reference_id IN (SELECT rp.id FROM sale_replacements rp WHERE rp.sale_id = ii.sale_id))
            GROUP BY ii.sale_id, pr.name
            ORDER BY pr.name`,
          [rows.map((r) => r.id)],
        )) as { saleId: string; name: string; serials: string[] }[])
      : [];
    const replacements = await saleReplacements(rows.map((r) => r.id));
    const summaries = await saleSummaries(rows.map((r) => r.id));
    const orders = rows.map((r) => {
      const office = r.saleType === 'office';
      const fromBefore = !office && r.date < from;
      const inPeriod = (day: string | null) => day !== null && day >= from && day <= to;
      const dispatchedToday = office || inPeriod(r.dispatchedOn);
      const cancelledToday = inPeriod(r.cancelledOn);
      return {
        id: r.id,
        invoiceNo: r.invoiceNo,
        gdnNo: dispatchedToday ? r.gdnNo : null,
        date: r.date,
        enteredAt: new Date(r.enteredAt).toISOString(),
        saleType: r.saleType,
        dispatchedOn: dispatchedToday ? (r.dispatchedOn ?? r.date) : null,
        status: dispatchedToday ? 'dispatched' : cancelledToday ? 'cancelled' : 'pending',
        fromBefore,
        waitingDays: daysBetween(r.date, dispatchedToday ? (r.dispatchedOn ?? r.date) : to),
        paymentStatus: r.paymentStatus,
        total: Number(r.total).toFixed(2),
        received: Number(r.received).toFixed(2),
        remaining: Number(r.remaining).toFixed(2),
        lastPaidOn: r.lastPaidOn,
        returned: r.returned,
        city: r.city,
        customer: { name: r.customerName, phone: r.customerPhone },
        bookedAt: r.bookedCode ? { code: r.bookedCode, name: r.bookedName } : null,
        items: items
          .filter((i) => i.saleId === r.id)
          .map((i) => ({ name: i.name, qty: Number(i.qty).toString() })),
        labels: pieces.filter((p) => p.saleId === r.id).map((p) => ({ name: p.name, serials: p.serials })),
        replacements: replacements.get(r.id) ?? [],
        lines: summaries.get(r.id)?.lines ?? [],
        saleDiscount: summaries.get(r.id)?.saleDiscount ?? '0.00',
      };
    });
    const opening = orders.filter((o) => o.fromBefore);
    const fresh = orders.filter((o) => !o.fromBefore);
    const dispatched = orders.filter((o) => o.status === 'dispatched');
    const cancelled = orders.filter((o) => o.status === 'cancelled');
    const closing = orders.filter((o) => o.status === 'pending');
    const counter = orders.filter((o) => o.saleType === 'office');
    return {
      date: from,
      from,
      to,
      type,
      branch: { ...branch, dispatch },
      summary: {
        office: counter.length,
        officeAmount: sum(counter),
        opening: opening.length,
        openingAmount: sum(opening),
        newOrders: fresh.length,
        newAmount: sum(fresh),
        dispatched: dispatched.length,
        dispatchedAmount: sum(dispatched),
        dispatchedFromOpening: dispatched.filter((o) => o.fromBefore).length,
        dispatchedFromNew: dispatched.filter((o) => !o.fromBefore).length,
        cancelled: cancelled.length,
        closing: closing.length,
        closingAmount: sum(closing),
        closingFromOpening: closing.filter((o) => o.fromBefore).length,
        oldestPending: closing[0]?.date ?? null,
      },
      orders,
    };
  },
};
