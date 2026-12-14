import { AppDataSource } from '../../database/data-source';

const REPLACEMENT_REFERENCE = 'sale_replacement';

export interface SaleSummaryLine {
  name: string;
  qty: string;
  labels: string[];
}

export interface SaleSummary {
  products: string | null;
  labels: string[];
  lines: SaleSummaryLine[];
  totalQty: string;
  total: string;
  received: string;
  remaining: string;
}

export interface SaleReplacementLine {
  id: string;
  replacementNo: string;
  date: string;
  status: string;
  sentOn: string | null;
  reason: string;
  products: string | null;
  labels: string[];
  totalQty: string;
}

const trim = (value: string | number) => Number(value).toString();

export async function saleSummaries(saleIds: string[]) {
  const summaries = new Map<string, SaleSummary>();
  const ids = [...new Set(saleIds)];
  if (ids.length === 0) return summaries;
  const rows = (await AppDataSource.query(
    `SELECT s.id,
            (SELECT string_agg(x.name || ' x ' || trim_scale(x.qty)::text, ', ' ORDER BY x.name)
               FROM (SELECT COALESCE(pr.name, bu.name, 'Item') AS name, SUM(si.qty) AS qty
                       FROM sale_items si
                       LEFT JOIN products pr ON pr.id = si.product_id
                       LEFT JOIN bundles bu ON bu.id = si.bundle_id
                      WHERE si.sale_id = s.id AND si.deleted_at IS NULL
                      GROUP BY 1) x) AS products,
            COALESCE((SELECT array_agg(ii.serial ORDER BY ii.serial_no) FROM inventory_items ii
                       WHERE ii.sale_id = s.id AND ii.deleted_at IS NULL), '{}') AS labels,
            s.total_qty::text AS "totalQty", s.total::text AS total,
            s.received::text AS received, s.remaining::text AS remaining
       FROM sales s
      WHERE s.id = ANY($1::uuid[])`,
    [ids],
  )) as (Omit<SaleSummary, 'lines'> & { id: string })[];
  const lines = (await AppDataSource.query(
    `SELECT x.sale_id AS "saleId", x.name, trim_scale(x.qty)::text AS qty,
            COALESCE((SELECT array_agg(ii.serial ORDER BY ii.serial_no)
                        FROM inventory_items ii JOIN products ip ON ip.id = ii.product_id
                       WHERE ii.sale_id = x.sale_id AND ii.deleted_at IS NULL
                         AND lower(trim(ip.name)) = lower(trim(x.name))), '{}') AS labels
       FROM (SELECT si.sale_id, COALESCE(pr.name, bu.name, 'Item') AS name, SUM(si.qty) AS qty
               FROM sale_items si
               LEFT JOIN products pr ON pr.id = si.product_id
               LEFT JOIN bundles bu ON bu.id = si.bundle_id
              WHERE si.sale_id = ANY($1::uuid[]) AND si.deleted_at IS NULL
              GROUP BY si.sale_id, 2) x
      ORDER BY x.name`,
    [ids],
  )) as (SaleSummaryLine & { saleId: string })[];
  for (const { id, ...summary } of rows) {
    summaries.set(id, {
      ...summary,
      lines: lines.filter((l) => l.saleId === id).map(({ saleId: _saleId, ...line }) => line),
      totalQty: trim(summary.totalQty),
      total: Number(summary.total).toFixed(2),
      received: Number(summary.received).toFixed(2),
      remaining: Number(summary.remaining).toFixed(2),
    });
  }
  return summaries;
}

export async function saleReplacements(saleIds: string[]) {
  const bySale = new Map<string, SaleReplacementLine[]>();
  const ids = [...new Set(saleIds)];
  if (ids.length === 0) return bySale;
  const rows = (await AppDataSource.query(
    `SELECT rp.sale_id AS "saleId", rp.id, rp.replacement_no AS "replacementNo", rp.date::text AS date,
            rp.status::text AS status, rp.sent_on::text AS "sentOn", rp.reason::text AS reason,
            (SELECT string_agg(x.name || ' x ' || trim_scale(x.qty)::text, ', ' ORDER BY x.name)
               FROM (SELECT p.name, SUM(ri.qty) AS qty FROM sale_replacement_items ri
                       JOIN products p ON p.id = ri.product_id
                      WHERE ri.sale_replacement_id = rp.id AND ri.deleted_at IS NULL
                      GROUP BY p.name) x) AS products,
            COALESCE((SELECT array_agg(y.serial ORDER BY y.serial_no)
                        FROM (SELECT DISTINCT i.serial, i.serial_no FROM inventory_item_events e
                                JOIN inventory_items i ON i.id = e.item_id
                               WHERE e.reference_type = $2 AND e.reference_id = rp.id AND e.type = 'sold') y), '{}') AS labels,
            COALESCE((SELECT SUM(ri.qty) FROM sale_replacement_items ri
                       WHERE ri.sale_replacement_id = rp.id AND ri.deleted_at IS NULL), 0)::text AS "totalQty"
       FROM sale_replacements rp
      WHERE rp.sale_id = ANY($1::uuid[]) AND rp.deleted_at IS NULL AND rp.status <> 'rejected'
      ORDER BY rp.date, rp.replacement_seq`,
    [ids, REPLACEMENT_REFERENCE],
  )) as (SaleReplacementLine & { saleId: string })[];
  for (const { saleId, ...line } of rows) {
    bySale.set(saleId, [...(bySale.get(saleId) ?? []), { ...line, totalQty: trim(line.totalQty) }]);
  }
  return bySale;
}
