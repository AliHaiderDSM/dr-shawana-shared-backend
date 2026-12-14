import { AppDataSource } from '../../database/data-source';

const REPLACEMENT_REFERENCE = 'sale_replacement';

export interface SaleSummaryLine {
  productId: string;
  name: string;
  qty: string;
  unitPrice: string;
  grossAmount: string;
  discount: string;
  lineTotal: string;
  labels: string[];
}

export interface SaleSummary {
  products: string | null;
  labels: string[];
  lines: SaleSummaryLine[];
  saleType: string;
  paymentStatus: string;
  totalQty: string;
  grossAmount: string;
  saleDiscount: string;
  discountTotal: string;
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
  lines: ReplacementProductLine[];
  totalQty: string;
}

export interface ReplacementProductLine {
  productId: string;
  name: string;
  qty: string;
  labels: string[];
}

const trim = (value: string | number) => Number(value).toString();

const SOLD_PIECES = `(ii.sale_id = $SALE
    OR ii.sale_return_item_id IN (SELECT ri.id FROM sale_return_items ri
                                    JOIN sale_returns r ON r.id = ri.sale_return_id
                                   WHERE r.sale_id = $SALE))
   AND ii.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM inventory_item_events re
                    WHERE re.item_id = ii.id AND re.reference_type = 'sale_replacement' AND re.type = 'sold'
                      AND re.reference_id IN (SELECT rp.id FROM sale_replacements rp WHERE rp.sale_id = $SALE))`;

const soldPieces = (sale: string) => SOLD_PIECES.replaceAll('$SALE', sale);

const money = (value: string | number) => Number(value).toFixed(2);

export async function saleSummaries(saleIds: string[]) {
  const summaries = new Map<string, SaleSummary>();
  const ids = [...new Set(saleIds)];
  if (ids.length === 0) return summaries;
  const rows = (await AppDataSource.query(
    `SELECT s.id,
            (SELECT string_agg(x.name || ' x ' || trim_scale(x.qty)::text, ', ' ORDER BY x.name)
               FROM (SELECT pr.name, SUM(si.qty) AS qty
                       FROM sale_items si JOIN products pr ON pr.id = si.product_id
                      WHERE si.sale_id = s.id AND si.deleted_at IS NULL
                      GROUP BY 1) x) AS products,
            COALESCE((SELECT array_agg(ii.serial ORDER BY ii.serial_no) FROM inventory_items ii
                       WHERE ${soldPieces('s.id')}), '{}') AS labels,
            s.sale_type::text AS "saleType", s.payment_status::text AS "paymentStatus",
            s.total_qty::text AS "totalQty", s.discount_amount::text AS "saleDiscount",
            s.total::text AS total, s.received::text AS received, s.remaining::text AS remaining
       FROM sales s
      WHERE s.id = ANY($1::uuid[])`,
    [ids],
  )) as (Omit<SaleSummary, 'lines' | 'grossAmount' | 'discountTotal'> & { id: string })[];
  const lines = (await AppDataSource.query(
    `WITH x AS (
       SELECT si.sale_id, si.product_id, SUM(si.qty) AS qty,
              SUM(si.qty * si.unit_price) AS gross, SUM(si.discount_amount) AS discount,
              SUM(si.line_total) AS line_total
         FROM sale_items si
        WHERE si.sale_id = ANY($1::uuid[]) AND si.deleted_at IS NULL
        GROUP BY si.sale_id, si.product_id)
     SELECT x.sale_id AS "saleId", x.product_id AS "productId", pr.name,
            trim_scale(x.qty)::text AS qty,
            (CASE WHEN x.qty = 0 THEN 0 ELSE x.gross / x.qty END)::text AS "unitPrice",
            x.gross::text AS "grossAmount", x.discount::text AS discount, x.line_total::text AS "lineTotal",
            COALESCE((SELECT array_agg(ii.serial ORDER BY ii.serial_no)
                        FROM inventory_items ii JOIN products ip ON ip.id = ii.product_id
                       WHERE ${soldPieces('x.sale_id')}
                         AND (ii.product_id = x.product_id
                              OR ii.product_id = pr.origin_product_id
                              OR ip.origin_product_id = x.product_id
                              OR lower(trim(ip.name)) = lower(trim(pr.name)))), '{}') AS labels
       FROM x JOIN products pr ON pr.id = x.product_id
      ORDER BY pr.name`,
    [ids],
  )) as (SaleSummaryLine & { saleId: string })[];
  for (const { id, ...summary } of rows) {
    const mine = lines
      .filter((l) => l.saleId === id)
      .map(({ saleId: _saleId, ...line }) => ({
        ...line,
        unitPrice: money(line.unitPrice),
        grossAmount: money(line.grossAmount),
        discount: money(line.discount),
        lineTotal: money(line.lineTotal),
      }));
    const gross = mine.reduce((sum, l) => sum + Number(l.grossAmount), 0);
    const itemDiscount = mine.reduce((sum, l) => sum + Number(l.discount), 0);
    summaries.set(id, {
      ...summary,
      lines: mine,
      totalQty: trim(summary.totalQty),
      grossAmount: money(gross),
      saleDiscount: money(summary.saleDiscount),
      discountTotal: money(itemDiscount + Number(summary.saleDiscount)),
      total: money(summary.total),
      received: money(summary.received),
      remaining: money(summary.remaining),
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
  )) as (Omit<SaleReplacementLine, 'lines'> & { saleId: string })[];
  const products = rows.length
    ? ((await AppDataSource.query(
        `SELECT ri.sale_replacement_id AS "replacementId", ri.product_id AS "productId", p.name,
                trim_scale(SUM(ri.qty))::text AS qty,
                COALESCE((SELECT array_agg(y.serial ORDER BY y.serial_no)
                            FROM (SELECT DISTINCT i.serial, i.serial_no FROM inventory_item_events e
                                    JOIN inventory_items i ON i.id = e.item_id
                                    JOIN products ip ON ip.id = i.product_id
                                   WHERE e.reference_type = $2 AND e.reference_id = ri.sale_replacement_id
                                     AND e.type = 'sold'
                                     AND (i.product_id = ri.product_id OR i.product_id = p.origin_product_id
                                          OR ip.origin_product_id = ri.product_id
                                          OR lower(trim(ip.name)) = lower(trim(p.name)))) y), '{}') AS labels
           FROM sale_replacement_items ri
           JOIN products p ON p.id = ri.product_id
          WHERE ri.sale_replacement_id = ANY($1::uuid[]) AND ri.deleted_at IS NULL
          GROUP BY ri.sale_replacement_id, ri.product_id, p.name, p.origin_product_id
          ORDER BY p.name`,
        [rows.map((r) => r.id), REPLACEMENT_REFERENCE],
      )) as (ReplacementProductLine & { replacementId: string })[])
    : [];
  for (const { saleId, ...line } of rows) {
    const lines = products
      .filter((p) => p.replacementId === line.id)
      .map(({ replacementId: _replacementId, ...product }) => product);
    bySale.set(saleId, [...(bySale.get(saleId) ?? []), { ...line, lines, totalQty: trim(line.totalQty) }]);
  }
  return bySale;
}
