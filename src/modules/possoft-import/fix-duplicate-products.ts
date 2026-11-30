import type { DataSource } from 'typeorm';

export interface DuplicateProductsSummary {
  retired: { branch: string; name: string; keptId: string; retiredId: string }[];
  leftWithStock: { branch: string; name: string; productId: string; stock: string }[];
}

class DryRunRollback extends Error {}

interface Row {
  id: string;
  branch: string;
  branchId: string;
  name: string;
  nameKey: string;
  status: string;
  originId: string | null;
  fromWarehouse: boolean;
  stock: string;
  createdAt: Date;
}

export async function fixDuplicateProducts(
  source: DataSource,
  options: { dryRun?: boolean } = {},
): Promise<DuplicateProductsSummary> {
  const summary: DuplicateProductsSummary = { retired: [], leftWithStock: [] };
  try {
    await source.transaction(async (em) => {
      const rows = (await em.query(
        `SELECT p.id, b.code AS branch, p.branch_id AS "branchId", p.name,
                regexp_replace(lower(p.name), '[^a-z0-9]', '', 'g') AS "nameKey", p.status::text AS status,
                p.origin_product_id AS "originId", (ob.kind::text = 'warehouse') AS "fromWarehouse",
                COALESCE((SELECT SUM(m.qty) FROM stock_movements m WHERE m.product_id = p.id), 0)::text AS stock,
                p.created_at AS "createdAt"
           FROM products p
           JOIN branches b ON b.id = p.branch_id AND b.kind::text <> 'warehouse'
           LEFT JOIN products o ON o.id = p.origin_product_id
           LEFT JOIN branches ob ON ob.id = o.branch_id
          WHERE p.deleted_at IS NULL
            AND (p.branch_id, regexp_replace(lower(p.name), '[^a-z0-9]', '', 'g')) IN (
              SELECT x.branch_id, regexp_replace(lower(x.name), '[^a-z0-9]', '', 'g') FROM products x
               WHERE x.deleted_at IS NULL GROUP BY 1, 2 HAVING count(*) > 1)
          ORDER BY b.code, "nameKey", p.created_at DESC`,
      )) as Row[];

      const groups = new Map<string, Row[]>();
      for (const row of rows) {
        const key = `${row.branchId}|${row.nameKey}`;
        groups.set(key, [...(groups.get(key) ?? []), row]);
      }
      for (const group of groups.values()) {
        const keep =
          group.find((r) => r.fromWarehouse && r.status === 'active') ?? group.find((r) => r.fromWarehouse);
        if (!keep) continue;
        for (const other of group) {
          if (other.id === keep.id) continue;
          if (other.status === 'inactive' && other.originId === keep.originId) continue;
          if (Number(other.stock) !== 0) {
            summary.leftWithStock.push({
              branch: other.branch,
              name: other.name,
              productId: other.id,
              stock: other.stock,
            });
            continue;
          }
          await em.query(
            `UPDATE products SET status = 'inactive', origin_product_id = $2, updated_at = now() WHERE id = $1`,
            [other.id, keep.originId],
          );
          summary.retired.push({
            branch: other.branch,
            name: other.name,
            keptId: keep.id,
            retiredId: other.id,
          });
        }
      }
      if (options.dryRun) throw new DryRunRollback();
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  return summary;
}
