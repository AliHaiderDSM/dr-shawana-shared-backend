import 'reflect-metadata';
import { type EntityManager } from 'typeorm';
import { region } from '../src/config/region';
import { AppDataSource } from '../src/database/data-source';

interface BranchRow {
  id: string;
  name: string;
  code: string;
  city: string;
  kind: string;
  catalog: number;
  staff: number;
}

const describe = (b: BranchRow) =>
  `${b.name} (${b.code}): ${b.catalog} products/categories/suppliers, ${b.staff} staff`;

async function loadBranches(em: EntityManager): Promise<BranchRow[]> {
  return em.query(
    `SELECT b.id, b.name, b.code, b.city, b.kind::text AS kind,
            ((SELECT COUNT(*) FROM products p WHERE p.branch_id = b.id AND p.deleted_at IS NULL)
             + (SELECT COUNT(*) FROM categories c WHERE c.branch_id = b.id AND c.deleted_at IS NULL)
             + (SELECT COUNT(*) FROM suppliers s WHERE s.branch_id = b.id AND s.deleted_at IS NULL))::int AS catalog,
            (SELECT COUNT(*) FROM staff_profiles sp WHERE sp.branch_id = b.id AND sp.deleted_at IS NULL)::int AS staff
       FROM branches b
      WHERE b.deleted_at IS NULL
      ORDER BY b.created_at`,
  ) as Promise<BranchRow[]>;
}

async function setup(em: EntityManager) {
  const branches = await loadBranches(em);
  const warehouse = branches.find((b) => b.kind === 'warehouse');
  const others = branches.filter((b) => b.kind !== 'warehouse');
  branches.forEach((b) => console.log(`Found ${describe(b)}`));

  if (others.length > 1 || others.some((b) => b.kind !== 'branch'))
    throw new Error('The USA setup works with one normal branch. Delete the extra branches first.');

  const [branch] = others;
  if (branch && warehouse) {
    const spare = warehouse.catalog + warehouse.staff === 0 ? warehouse : branch;
    if (spare.catalog + spare.staff > 0)
      throw new Error(
        'Both branches are in use, so neither can be removed automatically. Nothing was changed.',
      );
    await em.query('UPDATE branches SET deleted_at = now() WHERE id = $1', [spare.id]);
    console.log(`Removed the unused ${spare.name}`);
  }

  const named = branch ?? { name: 'DSM USA', code: 'USA', city: 'New York' };
  const kept = !branch || (warehouse && warehouse.catalog + warehouse.staff > 0) ? warehouse : branch;
  if (!kept) throw new Error('No branch found. Run the migrations first.');
  await em.query(
    `UPDATE branches
        SET kind = 'branch', status = 'active', online_sales = true, name = $2, code = $3, city = $4, updated_at = now()
      WHERE id = $1`,
    [kept.id, named.name, named.code, named.city],
  );
  const [, fixedUnits] = (await em.query(
    `UPDATE products SET unit = 'pcs', updated_at = now()
      WHERE branch_id = $1 AND deleted_at IS NULL
        AND lower(trim(unit)) IN ('g', 'gm', 'gms', 'gram', 'grams', 'mg', 'kg', 'ml', 'l')`,
    [kept.id],
  )) as [unknown, number];
  console.log(`${fixedUnits} products changed to pcs`);
  console.log(`Ready: ${named.name} (${named.code}) takes stock in, stock out, office and online sales`);
}

async function main() {
  if (region.code !== 'us') throw new Error('This script runs only where REGION=us');
  await AppDataSource.initialize();
  try {
    await AppDataSource.transaction(setup);
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err: unknown) => {
  console.error('Setup failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
