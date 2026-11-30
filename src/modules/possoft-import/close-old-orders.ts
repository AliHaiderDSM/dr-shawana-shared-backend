import type { DataSource } from 'typeorm';

export interface CloseOldOrdersSummary {
  until: string;
  closed: number;
  byBranch: { code: string; orders: number }[];
  leftForScanning: { code: string; invoiceNo: string; date: string }[];
}

class DryRunRollback extends Error {}

const OLD_PENDING = `s.sale_type = 'online' AND s.delivery_status = 'pending' AND s.deleted_at IS NULL
  AND s.date <= $1::date`;

export async function closeOldOnlineOrders(
  source: DataSource,
  until: string,
  options: { dryRun?: boolean } = {},
): Promise<CloseOldOrdersSummary> {
  const summary: CloseOldOrdersSummary = { until, closed: 0, byBranch: [], leftForScanning: [] };
  try {
    await source.transaction(async (em) => {
      summary.leftForScanning = (await em.query(
        `SELECT b.code, s.invoice_no AS "invoiceNo", s.date::text AS date
           FROM sales s JOIN branches b ON b.id = s.branch_id
          WHERE ${OLD_PENDING} AND s.created_by IS NOT NULL
          ORDER BY s.date, s.invoice_no`,
        [until],
      )) as CloseOldOrdersSummary['leftForScanning'];
      summary.byBranch = (
        (await em.query(
          `WITH closed AS (
             UPDATE sales s SET delivery_status = 'delivered', dispatched_on = s.date, delivered_on = s.date,
                    updated_at = now()
              WHERE ${OLD_PENDING} AND s.created_by IS NULL
             RETURNING s.branch_id)
           SELECT b.code, COUNT(*)::int AS orders FROM closed c JOIN branches b ON b.id = c.branch_id
            GROUP BY b.code ORDER BY b.code`,
          [until],
        )) as { code: string; orders: number }[]
      ).map((r) => ({ code: r.code, orders: Number(r.orders) }));
      summary.closed = summary.byBranch.reduce((sum, b) => sum + b.orders, 0);
      if (options.dryRun) throw new DryRunRollback();
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  return summary;
}
