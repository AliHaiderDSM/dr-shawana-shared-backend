import { type DataSource, type EntityManager } from 'typeorm';

export interface RenamedCopy {
  id: string;
  branch: string;
  from: string;
  to: string;
}

const STALE_COPIES = `
  FROM products c
  JOIN products o ON o.id = c.origin_product_id AND o.deleted_at IS NULL
  JOIN branches b ON b.id = c.branch_id
 WHERE c.deleted_at IS NULL AND c.name <> o.name`;

export async function renameCopies(manager: EntityManager, originId: string) {
  return (await manager.query(
    `UPDATE products c SET name = o.name, updated_at = now()
       FROM products o
      WHERE o.id = $1 AND c.origin_product_id = o.id AND c.deleted_at IS NULL AND c.name <> o.name
      RETURNING c.id`,
    [originId],
  )) as unknown[];
}

export async function syncCopyNames(dataSource: DataSource, options: { dryRun: boolean }) {
  return dataSource.transaction(async (em) => {
    const stale = (await em.query(
      `SELECT c.id, b.code AS branch, c.name AS "from", o.name AS "to" ${STALE_COPIES} ORDER BY o.name, b.code`,
    )) as RenamedCopy[];
    if (!options.dryRun && stale.length) {
      await em.query(
        `UPDATE products c SET name = o.name, updated_at = now()
           FROM products o
          WHERE o.id = c.origin_product_id AND o.deleted_at IS NULL AND c.deleted_at IS NULL AND c.name <> o.name`,
      );
    }
    return { renamed: stale.length, products: stale };
  });
}
