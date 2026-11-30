import { truncateAllTables } from '../../../tests/helpers/db';
import { AppDataSource } from '../../database/data-source';
import { fixDuplicateProducts } from './fix-duplicate-products';

describe('fix duplicate branch products', () => {
  const ids: Record<string, string> = {};

  const branch = async (code: string, kind: string) =>
    (
      (await AppDataSource.query(
        `INSERT INTO branches (name, code, city, kind, status) VALUES ($1, $1, 'Multan', $2, 'active') RETURNING id`,
        [code, kind],
      )) as { id: string }[]
    )[0]!.id;
  const product = async (branchId: string, name: string, origin: string | null) => {
    const [category] = (await AppDataSource.query(
      `INSERT INTO categories (branch_id, name) VALUES ($1, $2) RETURNING id`,
      [branchId, `c-${name}-${Math.random()}`],
    )) as { id: string }[];
    return (
      (await AppDataSource.query(
        `INSERT INTO products (branch_id, name, category_id, origin_product_id) VALUES ($1, $2, $3, $4) RETURNING id`,
        [branchId, name, category!.id, origin],
      )) as { id: string }[]
    )[0]!.id;
  };
  const stateOf = async (id: string) =>
    (
      (await AppDataSource.query(
        `SELECT status::text AS status, origin_product_id AS origin FROM products WHERE id = $1`,
        [id],
      )) as { status: string; origin: string | null }[]
    )[0];

  beforeEach(async () => {
    await truncateAllTables();
    const warehouse = await branch('MAINWH', 'warehouse');
    const lahore = await branch('LHR', 'branch');
    const multan = await branch('MUL', 'branch');
    ids.warehouseDhea = await product(warehouse, 'DHEA', null);
    ids.lahoreDhea = await product(lahore, 'DHEA', ids.warehouseDhea);
    ids.oldDhea = await product(multan, 'DHEA', ids.lahoreDhea);
    ids.newDhea = await product(multan, 'dhea ', ids.warehouseDhea);
    ids.single = await product(multan, 'Book', null);
  });

  it('retires the old empty copy and links it to the warehouse product, keeping the one with stock', async () => {
    const dry = await fixDuplicateProducts(AppDataSource, { dryRun: true });
    expect(dry.retired).toEqual([expect.objectContaining({ branch: 'MUL', retiredId: ids.oldDhea })]);
    expect((await stateOf(ids.oldDhea!))?.status).toBe('active');

    const done = await fixDuplicateProducts(AppDataSource);
    expect(done.retired).toHaveLength(1);
    expect(await stateOf(ids.oldDhea!)).toEqual({ status: 'inactive', origin: ids.warehouseDhea });
    expect(await stateOf(ids.newDhea!)).toEqual({ status: 'active', origin: ids.warehouseDhea });
    expect((await stateOf(ids.single!))?.status).toBe('active');
    expect((await stateOf(ids.lahoreDhea!))?.status).toBe('active');
    expect((await fixDuplicateProducts(AppDataSource)).retired).toHaveLength(0);
  });
});
