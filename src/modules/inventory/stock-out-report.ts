import { Router } from 'express';
import { z } from 'zod';
import { toQuantity } from '../../database/transformers';
import { AppDataSource } from '../../database/data-source';
import { errorResponses, jsonContent, pageMetaSchema, sendOk } from '../../lib/http';
import { optionalPageFields } from '../../lib/optional-page';
import { pagedSql } from '../../lib/paged-sql';
import { registry } from '../../lib/openapi';
import { securedDocs } from '../../lib/openapi-crud';
import { dateInput } from '../../lib/validation';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { requirePermission } from '../../middleware/requirePermission';
import { validate, validQuery } from '../../middleware/validate';

const querySchema = z.object({
  from: dateInput.optional(),
  to: dateInput.optional(),
  toBranchId: z.uuid().optional(),
  status: z.enum(['received', 'on_the_way']).optional(),
  branchId: z.uuid().optional(),
  ...optionalPageFields,
});
type Query = z.infer<typeof querySchema>;

const transferSchema = registry.register(
  'StockOutTransfer',
  z.object({
    transferNo: z.string(),
    date: z.iso.date(),
    sentAt: z.string(),
    from: z.object({ name: z.string(), code: z.string() }),
    to: z.object({ id: z.uuid(), name: z.string(), code: z.string() }).nullable(),
    requestNo: z.string().nullable(),
    sentBy: z.object({ name: z.string(), role: z.string() }).nullable(),
    receivedAt: z.string().nullable(),
    receivedBy: z.string().nullable(),
    products: z.number().int(),
    qty: z.string(),
    serials: z.number().int(),
    items: z.array(
      z.object({
        product: z.string(),
        qty: z.string(),
        serials: z.array(z.string()),
        issues: z
          .array(z.object({ serial: z.string(), reason: z.string() }))
          .openapi({
            description: 'Labels the branch marked missing or damaged on receipt; the rest arrived',
          }),
      }),
    ),
  }),
);

registry.registerPath({
  ...securedDocs('Inventory'),
  method: 'get',
  path: '/branch/inventory/stock-out-report',
  summary:
    'One line per transfer sent from stock: transfer and request numbers, destination, products with the scanned labels, who sent it and who received it. The Super Admin sees every branch without ?branchId=; a branch sees what it sent or got.',
  request: { query: querySchema },
  responses: {
    200: {
      description: 'Transfers',
      ...jsonContent(
        z.object({
          data: z.array(transferSchema),
          meta: pageMetaSchema
            .extend({
              summary: z.object({
                transfers: z.number().int(),
                qty: z.string(),
                serials: z.number().int(),
                onTheWay: z.number().int(),
                destinations: z.array(z.object({ id: z.uuid(), name: z.string(), code: z.string() })),
              }),
            })
            .optional(),
        }),
      ),
    },
    ...errorResponses,
  },
});

interface Row {
  transferNo: string;
  date: string;
  sentAt: Date;
  fromName: string;
  fromCode: string;
  toId: string | null;
  toName: string | null;
  toCode: string | null;
  requestNo: string | null;
  sentByName: string | null;
  sentByRole: string | null;
  receivedAt: Date | null;
  receivedBy: string | null;
  qty: string;
  items: {
    product: string;
    qty: string;
    serials: string[] | null;
    issues: { serial: string; reason: string }[] | null;
  }[];
}

async function report(viewer: string | null, query: Query) {
  const params: unknown[] = [];
  const where: string[] = ['so.deleted_at IS NULL', 'so.transfer_no IS NOT NULL'];
  const add = (sql: (n: number) => string, value: unknown) => {
    params.push(value);
    where.push(sql(params.length));
  };
  if (viewer) add((n) => `(so.branch_id = $${n} OR so.to_branch_id = $${n})`, viewer);
  if (query.from) add((n) => `so.date >= $${n}`, query.from);
  if (query.to) add((n) => `so.date <= $${n}`, query.to);
  if (query.toBranchId) add((n) => `so.to_branch_id = $${n}`, query.toBranchId);
  if (query.status === 'received') where.push('so.received_at IS NOT NULL');
  if (query.status === 'on_the_way') where.push('so.received_at IS NULL');

  const lines = `WITH lines AS (
       SELECT so.transfer_no, so.branch_id, so.to_branch_id, so.stock_request_id, so.received_at, so.received_by,
              so.created_by, so.created_at, so.date, so.product_id, so.qty,
              (SELECT array_agg(ii.serial ORDER BY ii.serial_no) FROM inventory_items ii WHERE ii.stock_out_id = so.id) AS serials,
              (SELECT json_agg(json_build_object('serial', ii.serial, 'reason', h.reason) ORDER BY ii.serial_no)
                 FROM stock_holds h JOIN inventory_items ii ON ii.id = h.item_id
                WHERE h.transfer_no = so.transfer_no AND ii.stock_out_id = so.id) AS issues
         FROM stock_outs so
        WHERE ${where.join(' AND ')}
     )`;
  const { rows, meta } = await pagedSql<Row>(
    `${lines}
     SELECT l.transfer_no AS "transferNo", MIN(l.date)::text AS date, MIN(l.created_at) AS "sentAt",
            fb.name AS "fromName", fb.code AS "fromCode", tb.id AS "toId", tb.name AS "toName", tb.code AS "toCode",
            sr.request_no AS "requestNo",
            NULLIF(TRIM(CONCAT(cb.first_name, ' ', cb.last_name)), '') AS "sentByName", cb.role::text AS "sentByRole",
            MAX(l.received_at) AS "receivedAt",
            NULLIF(TRIM(CONCAT(rb.first_name, ' ', rb.last_name)), '') AS "receivedBy",
            SUM(l.qty)::text AS qty,
            json_agg(json_build_object('product', p.name, 'qty', l.qty::text, 'serials', l.serials, 'issues', l.issues) ORDER BY p.name) AS items
       FROM lines l
       JOIN branches fb ON fb.id = l.branch_id
       JOIN products p ON p.id = l.product_id
       LEFT JOIN branches tb ON tb.id = l.to_branch_id
       LEFT JOIN stock_requests sr ON sr.id = l.stock_request_id
       LEFT JOIN staff_profiles cb ON cb.id = l.created_by
       LEFT JOIN staff_profiles rb ON rb.id = l.received_by
      GROUP BY l.transfer_no, fb.name, fb.code, tb.id, tb.name, tb.code, sr.request_no,
               cb.first_name, cb.last_name, cb.role, rb.first_name, rb.last_name
      ORDER BY MIN(l.created_at) DESC`,
    params,
    query,
    1000,
  );

  const items = rows.map((r) => {
    const items = r.items.map((i) => ({
      product: i.product,
      qty: toQuantity(i.qty),
      serials: i.serials ?? [],
      issues: (i.issues ?? []).map((issue) => ({ serial: issue.serial, reason: String(issue.reason) })),
    }));
    return {
      transferNo: r.transferNo,
      date: r.date,
      sentAt: r.sentAt.toISOString(),
      from: { name: r.fromName, code: r.fromCode },
      to: r.toId ? { id: r.toId, name: r.toName ?? '', code: r.toCode ?? '' } : null,
      requestNo: r.requestNo,
      sentBy: r.sentByName ? { name: r.sentByName, role: r.sentByRole ?? '' } : null,
      receivedAt: r.receivedAt?.toISOString() ?? null,
      receivedBy: r.receivedBy,
      products: new Set(items.map((i) => i.product)).size,
      qty: toQuantity(r.qty),
      serials: items.reduce((sum, i) => sum + i.serials.length, 0),
      items,
    };
  });
  return { items, meta: meta ? { ...meta, summary: await summaryOf(lines, params) } : undefined };
}

async function summaryOf(lines: string, params: unknown[]) {
  const [[totals], destinations] = (await Promise.all([
    AppDataSource.query(
      `${lines}
       SELECT COUNT(*)::int AS transfers, COALESCE(SUM(qty), 0)::text AS qty,
              COALESCE(SUM(serials), 0)::int AS serials,
              COUNT(*) FILTER (WHERE received IS NULL)::int AS "onTheWay"
         FROM (SELECT transfer_no, SUM(qty) AS qty, SUM(COALESCE(cardinality(serials), 0)) AS serials,
                      MAX(received_at) AS received
                 FROM lines GROUP BY transfer_no) t`,
      params,
    ),
    AppDataSource.query(
      `${lines}
       SELECT DISTINCT tb.id, tb.name, tb.code FROM lines l JOIN branches tb ON tb.id = l.to_branch_id ORDER BY tb.name`,
      params,
    ),
  ])) as [
    { transfers: number; qty: string; serials: number; onTheWay: number }[],
    { id: string; name: string; code: string }[],
  ];
  return {
    transfers: totals?.transfers ?? 0,
    qty: toQuantity(totals?.qty ?? 0),
    serials: totals?.serials ?? 0,
    onTheWay: totals?.onTheWay ?? 0,
    destinations,
  };
}

export const stockOutReportRouter = Router();

stockOutReportRouter.get(
  '/branch/inventory/stock-out-report',
  authenticate,
  branchScope({ allowAllForSuperAdmin: true }),
  requirePermission('stock.view', 'inventoryReport.view'),
  validate({ query: querySchema }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { items, meta } = await report(req.branchId ?? null, validQuery(req, querySchema));
    sendOk(res, items, meta);
  },
);
