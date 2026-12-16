import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { AuditLog } from '../audit/audit-log.entity';
import { StockMovement } from '../inventory/stock-movement.entity';

const fake = installFakeSupabase();
const app = createApp();

async function stockOf(productId: string) {
  const rows: { qty: string }[] = await AppDataSource.query(
    `SELECT COALESCE(SUM(qty), 0)::text AS qty FROM stock_movements WHERE product_id = $1`,
    [productId],
  );
  return rows[0]!.qty;
}

describe('products and purchase entries', () => {
  let lahoreAdmin: { id: string };
  let islamabadAdmin: { id: string };
  let accountant: { id: string };
  let storeKeeper: { id: string };
  let frontDesk: { id: string };
  let superAdmin: { id: string };
  let lahoreId: string;
  let islamabadId: string;
  let categoryId: string;
  let islamabadCategoryId: string;
  let supplierId: string;

  beforeAll(async () => {
    const lahore = await createBranch({ code: 'LHR' });
    const islamabad = await createBranch({ code: 'ISB' });
    lahoreAdmin = await createStaff(fake, { role: 'branch_admin', branchId: lahore.id });
    islamabadAdmin = await createStaff(fake, { role: 'branch_admin', branchId: islamabad.id });
    accountant = await createStaff(fake, { role: 'accountant', branchId: lahore.id });
    storeKeeper = await createStaff(fake, { role: 'store_keeper', branchId: lahore.id });
    frontDesk = await createStaff(fake, { role: 'team_manager', branchId: lahore.id });
    superAdmin = await createStaff(fake, { role: 'super_admin', branchId: null });
    lahoreId = lahore.id;
    islamabadId = islamabad.id;

    categoryId = (
      await request(app)
        .post('/api/v1/branch/categories')
        .query({ branchId: lahoreId })
        .set(bearer(superAdmin))
        .send({ name: 'Oils' })
    ).body.data.id;
    islamabadCategoryId = (
      await request(app)
        .post('/api/v1/branch/categories')
        .query({ branchId: islamabadId })
        .set(bearer(superAdmin))
        .send({ name: 'Oils' })
    ).body.data.id;
    supplierId = (
      await request(app)
        .post('/api/v1/branch/suppliers')
        .query({ branchId: lahoreId })
        .set(bearer(superAdmin))
        .send({ name: 'Falcon Traders', phone: '923001234567', type: 'supplier' })
    ).body.data.id;
  });

  const createProduct = (body: Record<string, unknown>, who?: { id: string }, branchId = lahoreId) =>
    who
      ? request(app).post('/api/v1/branch/products').set(bearer(who)).send(body)
      : request(app).post('/api/v1/branch/products').query({ branchId }).set(bearer(superAdmin)).send(body);

  const receive = (productId: string, body: Record<string, unknown>) =>
    request(app)
      .post(`/api/v1/branch/products/${productId}/purchases`)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin))
      .send(body);

  it('creates a product without stock and ignores a purchase sent with it', async () => {
    const res = await createProduct({
      name: 'Hair Oil',
      categoryId,
      batchNo: '100',
      sizeGrams: '100',
      sizeUnit: 'ml',
      initialPurchase: { supplierId, date: '2026-09-01', quantity: '20', unitPrice: '1500' },
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      name: 'Hair Oil',
      salePrice: '0.00',
      sizeGrams: '100.000',
      sizeUnit: 'ml',
      category: { name: 'Oils' },
    });
    expect(Number(await stockOf(res.body.data.id))).toBe(0);
    const bought = { supplierId, date: '2026-09-01', quantity: '20', unitPrice: '1500' };
    expect((await receive(res.body.data.id, bought)).status).toBe(201);
    expect(await stockOf(res.body.data.id)).toBe('20.000');
  });

  it('uses the latest purchase entry price as the sale price and keeps history', async () => {
    const product = (await createProduct({ name: 'Face Serum', categoryId })).body.data;
    const url = `/api/v1/branch/products/${product.id}/purchases`;

    const first = await request(app)
      .post(url)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin))
      .send({ date: '2026-09-02', quantity: '10', unitPrice: '800.50' });
    expect(first.status).toBe(201);
    const second = await request(app)
      .post(url)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin))
      .send({ date: '2026-09-01', quantity: '5', unitPrice: '900' });
    expect(second.status).toBe(201);

    let current = await request(app)
      .get(`/api/v1/branch/products/${product.id}`)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin));
    expect(current.body.data.salePrice).toBe('900.00');
    expect(await stockOf(product.id)).toBe('15.000');

    const corrected = await request(app)
      .patch(`${url}/${first.body.data.id}`)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin))
      .send({ quantity: '12' });
    expect(corrected.status).toBe(200);
    expect(await stockOf(product.id)).toBe('17.000');

    expect(
      (
        await request(app)
          .delete(`${url}/${second.body.data.id}`)
          .query({ branchId: lahoreId })
          .set(bearer(superAdmin))
      ).status,
    ).toBe(204);
    current = await request(app)
      .get(`/api/v1/branch/products/${product.id}`)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin));
    expect(current.body.data.salePrice).toBe('800.50');
    expect(await stockOf(product.id)).toBe('12.000');

    const history = await request(app).get(url).query({ branchId: lahoreId }).set(bearer(superAdmin));
    expect(history.body.data).toHaveLength(1);
    const movements = await AppDataSource.getRepository(StockMovement).find({
      where: { productId: product.id },
    });
    expect(movements.length).toBe(5);
    expect(movements.filter((m) => m.reversalOfId).length).toBe(2);

    const audits = await AppDataSource.getRepository(AuditLog).count({
      where: { entity: 'product_purchase' },
    });
    expect(audits).toBeGreaterThanOrEqual(4);
  });

  it('refuses to remove a purchase when that stock is already gone', async () => {
    const product = (
      await createProduct({
        name: 'Lip Balm',
        categoryId,
      })
    ).body.data;
    await receive(product.id, { date: '2026-09-01', quantity: '3', unitPrice: '300' });
    await AppDataSource.query(
      `INSERT INTO stock_movements (branch_id, product_id, type, qty, reference_type, reference_id, date)
       VALUES ($1, $2, 'sale', -2, 'test', gen_random_uuid(), '2026-09-02')`,
      [product.branchId, product.id],
    );
    const entries = await request(app)
      .get(`/api/v1/branch/products/${product.id}/purchases`)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin));
    const res = await request(app)
      .delete(`/api/v1/branch/products/${product.id}/purchases/${entries.body.data[0].id}`)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin));
    expect(res.status).toBe(422);
    expect(res.body.error.details.shortages[0]).toMatchObject({ available: '1', required: '3' });
  });

  it('keeps the stock ledger append-only', async () => {
    await expect(AppDataSource.query(`UPDATE stock_movements SET qty = 999`)).rejects.toThrow(/append-only/);
    await expect(AppDataSource.query(`DELETE FROM stock_movements`)).rejects.toThrow(/append-only/);
  });

  it('validates input and rejects a category of another branch', async () => {
    expect((await createProduct({ name: '', categoryId })).status).toBe(400);
    expect((await createProduct({ name: 'X', categoryId, salePrice: '-5' })).status).toBe(400);
    const res = await createProduct({ name: 'X', categoryId: islamabadCategoryId });
    expect(res.status).toBe(400);
  });

  it('rejects a duplicate SKU in the same branch only', async () => {
    expect((await createProduct({ name: 'A', categoryId, sku: 'SKU-1' })).status).toBe(201);
    expect((await createProduct({ name: 'B', categoryId, sku: 'sku-1' })).status).toBe(409);
    expect(
      (
        await createProduct(
          { name: 'B', categoryId: islamabadCategoryId, sku: 'SKU-1' },
          undefined,
          islamabadId,
        )
      ).status,
    ).toBe(201);
  });

  it('uploads a product image to the public bucket', async () => {
    const product = (await createProduct({ name: 'Soap', categoryId })).body.data;
    const res = await request(app)
      .post(`/api/v1/branch/products/${product.id}/image`)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin))
      .attach('image', Buffer.from('fake-png'), { filename: 'soap.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    expect(res.body.data.imagePath).toMatch(new RegExp(`^LHR/products/${product.id}/[0-9a-f-]+\\.png$`));
    expect(res.body.data.imageUrl).toContain('product-images');

    const replaced = await request(app)
      .post(`/api/v1/branch/products/${product.id}/image`)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin))
      .attach('image', Buffer.from('new-png'), { filename: 'soap2.png', contentType: 'image/png' });
    expect(replaced.status).toBe(200);
    expect(replaced.body.data.imagePath).not.toBe(res.body.data.imagePath);
    expect(fake.objects.has(`product-images/${res.body.data.imagePath}`)).toBe(true);

    const bad = await request(app)
      .post(`/api/v1/branch/products/${product.id}/image`)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin))
      .attach('image', Buffer.from('x'), { filename: 'evil.exe', contentType: 'application/x-msdownload' });
    expect(bad.status).toBe(400);
  });

  it('creates a missing storage bucket on the first upload', async () => {
    const product = (await createProduct({ name: 'Shampoo', categoryId })).body.data;
    fake.missingBuckets.add('product-images');
    const res = await request(app)
      .post(`/api/v1/branch/products/${product.id}/image`)
      .query({ branchId: lahoreId })
      .set(bearer(superAdmin))
      .attach('image', Buffer.from('fake-png'), { filename: 'shampoo.png', contentType: 'image/png' });
    expect(res.status).toBe(200);
    expect(fake.createdBuckets).toEqual([
      expect.objectContaining({ name: 'product-images', options: expect.objectContaining({ public: true }) }),
    ]);
  });

  describe('roles', () => {
    it('lets store keeper and front desk read but not create', async () => {
      expect((await request(app).get('/api/v1/branch/products').set(bearer(storeKeeper))).status).toBe(200);
      expect((await request(app).get('/api/v1/branch/products/options').set(bearer(frontDesk))).status).toBe(
        200,
      );
      expect((await createProduct({ name: 'Nope', categoryId }, storeKeeper)).status).toBe(403);
      expect((await createProduct({ name: 'Nope', categoryId }, frontDesk)).status).toBe(403);
    });

    it('leaves the catalog to the Super Admin: branch admin and accountant only read', async () => {
      const id = (await createProduct({ name: 'Admin item', categoryId })).body.data.id;
      for (const who of [lahoreAdmin, accountant]) {
        expect((await request(app).get('/api/v1/branch/products').set(bearer(who))).status).toBe(200);
        expect((await createProduct({ name: 'Nope', categoryId }, who)).status).toBe(403);
        expect(
          (await request(app).patch(`/api/v1/branch/products/${id}`).set(bearer(who)).send({ name: 'Y' }))
            .status,
        ).toBe(403);
        expect((await request(app).delete(`/api/v1/branch/products/${id}`).set(bearer(who))).status).toBe(
          403,
        );
      }
    });
  });

  describe('branch isolation', () => {
    it('Islamabad cannot see, edit or stock a Lahore product', async () => {
      const product = (await createProduct({ name: 'Lahore only', categoryId })).body.data;
      const base = `/api/v1/branch/products/${product.id}`;
      expect((await request(app).get(base).set(bearer(islamabadAdmin))).status).toBe(404);
      expect(
        (
          await request(app)
            .patch(base)
            .query({ branchId: islamabadId })
            .set(bearer(superAdmin))
            .send({ name: 'Hack' })
        ).status,
      ).toBe(404);
      expect(
        (
          await request(app)
            .post(`${base}/purchases`)
            .query({ branchId: islamabadId })
            .set(bearer(superAdmin))
            .send({ date: '2026-09-01', quantity: '1', unitPrice: '1' })
        ).status,
      ).toBe(404);
      const list = await request(app).get('/api/v1/branch/products?pageSize=100').set(bearer(islamabadAdmin));
      expect(list.body.data.map((p: { id: string }) => p.id)).not.toContain(product.id);
    });
  });
});
