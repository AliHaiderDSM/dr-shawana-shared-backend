import request from 'supertest';
import { AppDataSource } from '../../database/data-source';
import { trimGrnLine } from './trim-grn-line';
import { syncCopyNames } from '../products/copy-names';
import { today } from '../../lib/validation';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { approvedRequest, confirmReceipts } from '../../../tests/helpers/stock-requests';

const fake = installFakeSupabase();
const app = createApp();

describe('Main Warehouse transfers to branches', () => {
  let superAdmin: { id: string };
  let keeper: { id: string };
  let lahoreAdmin: { id: string };
  let lahoreDesk: { id: string };
  let warehouseId: string;
  let lahoreId: string;
  let serum: string;
  let toner: string;
  let lahoreToner: string;
  let cashSheet: string;
  let serials: string[];
  let patientId: string;

  const asAdmin = (method: 'get' | 'post' | 'patch' | 'delete', path: string, branchId = warehouseId) =>
    request(app)
      [method](`/api/v1${path}${path.includes('?') ? '&' : '?'}branchId=${branchId}`)
      .set(bearer(superAdmin));
  const asKeeper = (method: 'get' | 'post' | 'patch' | 'delete', path: string) =>
    request(app)[method](`/api/v1${path}`).set(bearer(keeper));
  const asBranch = (method: 'get' | 'post' | 'patch' | 'delete', path: string, who = lahoreAdmin) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));

  const received = async <
    T extends { status: number; body: { data: { transferNo: string; toBranchId: string; date: string }[] } },
  >(
    res: T,
  ) => {
    if (res.status === 201) {
      const first = res.body.data[0]!;
      const done = await asAdmin(
        'post',
        `/branch/incoming-stock/${first.transferNo}/receive`,
        first.toBranchId,
      ).send({
        date: first.date,
      });
      expect(done.status).toBe(200);
    }
    return res;
  };

  const sendOut = async (
    body: {
      toBranchId: string;
      items: ({ productId: string; qty: string } & Record<string, unknown>)[];
    } & Record<string, unknown>,
  ) =>
    asKeeper('post', '/branch/stock-outs').send({
      ...body,
      stockRequestId: await approvedRequest(app, superAdmin, body.toBranchId, body.items),
    });

  const stockOf = async (productId: string, branchId: string) => {
    const res = await asAdmin('get', '/branch/inventory/stock?pageSize=100', branchId);
    return res.body.data.find((r: { productId: string }) => r.productId === productId)?.quantity as string;
  };

  beforeAll(async () => {
    const warehouse = await createBranch({ code: 'MAINWH', name: 'Main Warehouse', kind: 'warehouse' });
    const lahore = await createBranch({ code: 'LHR', name: 'Lahore' });
    warehouseId = warehouse.id;
    lahoreId = lahore.id;
    superAdmin = await createStaff(fake, { role: 'super_admin', branchId: null });
    lahoreAdmin = await createStaff(fake, { role: 'branch_admin', branchId: lahore.id });
    lahoreDesk = await createStaff(fake, { role: 'team_manager', branchId: lahore.id });
    cashSheet = (
      await request(app)
        .post(`/api/v1/branch/account-sheets?branchId=${lahore.id}`)
        .set(bearer(superAdmin))
        .send({ accountName: 'Cash', accountCode: 'CASH', type: 'cash' })
    ).body.data.id;

    const categoryId = (await asAdmin('post', '/branch/categories').send({ name: 'Skin' })).body.data.id;
    serum = (
      await asAdmin('post', '/branch/products').send({
        name: 'Vitamin C Serum',
        categoryId,
        salePrice: '1500',
      })
    ).body.data.id;
    toner = (
      await asAdmin('post', '/branch/products').send({ name: 'Rose Toner', categoryId, salePrice: '900' })
    ).body.data.id;
    const lahoreCategory = (await asAdmin('post', '/branch/categories', lahoreId).send({ name: 'Face' })).body
      .data.id;
    lahoreToner = (
      await asAdmin('post', '/branch/products', lahoreId).send({
        name: 'rose toner',
        categoryId: lahoreCategory,
      })
    ).body.data.id;
    await AppDataSource.query(`UPDATE products SET origin_product_id = id WHERE id = $1`, [lahoreToner]);
    patientId = (
      await asBranch('post', '/branch/patients', lahoreDesk).send({
        name: 'Sana',
        phone: '923001112223',
        city: 'Lahore',
      })
    ).body.data.id;

    const received = await asAdmin('post', '/branch/stock-ins').send({
      date: '2026-10-01',
      items: [
        {
          unitCost: '100',
          productId: serum,
          qty: '10',
          batch: 'B-001',
          expiryDate: '2028-01-31',
          labels: 'generate',
        },
        { unitCost: '100', productId: toner, qty: '100', batch: 'T-01', expiryDate: '2027-06-30' },
      ],
    });
    expect(received.status).toBe(201);
    expect(await stockOf(serum, warehouseId)).toBe('10.000');
    keeper = await createStaff(fake, { role: 'warehouse_keeper', branchId: warehouseId });
    await confirmReceipts(app, keeper);
    serials = (await asAdmin('get', `/branch/inventory/items?productId=${serum}`)).body.data.map(
      (i: { serial: string }) => i.serial,
    );
  });

  it('keeps the warehouse to the Super Admin and out of selling', async () => {
    const options = await request(app).get('/api/v1/admin/branches/options').set(bearer(superAdmin));
    expect(options.body.data[0]).toMatchObject({ id: warehouseId, kind: 'warehouse' });
    const list = await request(app).get('/api/v1/admin/branches').set(bearer(superAdmin));
    expect(list.body.data.map((b: { id: string }) => b.id)).toEqual([lahoreId]);
    expect((await asBranch('get', `/branch/inventory/stock?branchId=${warehouseId}`)).status).toBe(403);
    const sale = await asAdmin('post', '/branch/sales').send({
      patientId,
      saleType: 'office',
      items: [{ productId: toner, qty: '1' }],
      payments: [{ method: 'cash', amount: '1', accountSheetId: cashSheet }],
    });
    expect(sale.status).toBe(409);
    const staff = await asAdmin('post', '/branch/staff').send({
      firstName: 'W',
      lastName: 'H',
      email: 'w.h@test.dsm',
      username: 'w.h',
      role: 'team_manager',
      password: 'Secret123!',
    });
    expect(staff.status).toBe(409);
  });

  it('moves stock and labelled pieces to the chosen branch in one step', async () => {
    const missing = await sendOut({
      date: '2026-10-02',
      toBranchId: lahoreId,
      items: [{ productId: serum, qty: '4' }],
    });
    expect(missing.status).toBe(422);

    const res = await sendOut({
      date: '2026-10-02',
      toBranchId: lahoreId,
      note: 'Weekly supply',
      items: [
        { productId: serum, qty: '4', serials: serials.slice(0, 4) },
        { productId: toner, qty: '30' },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.data[0]).toMatchObject({
      destination: 'Lahore',
      toBranch: { id: lahoreId, name: 'Lahore' },
      receivedAt: null,
    });
    const transferNo = res.body.data[0].transferNo as string;
    expect(transferNo).toBe('MAINWH-TR-000001');
    expect(res.body.data[1].transferNo).toBe(transferNo);

    expect(await stockOf(serum, warehouseId)).toBe('6.000');
    expect(await stockOf(toner, warehouseId)).toBe('70.000');
    expect(await stockOf(lahoreToner, lahoreId)).toBe('0.000');
    const waiting = (await asBranch('get', '/branch/incoming-stock?status=waiting')).body.data;
    expect(waiting).toEqual([
      expect.objectContaining({
        transferNo,
        received: false,
        items: expect.arrayContaining([expect.objectContaining({ qty: '4.000', labels: 4 })]),
      }),
    ]);
    expect(
      (await asBranch('post', `/branch/incoming-stock/${transferNo}/receive`, lahoreDesk).send({})).status,
    ).toBe(403);
    expect(
      (await asBranch('post', `/branch/incoming-stock/${transferNo}/receive`).send({ date: '2026-10-01' }))
        .status,
    ).toBe(400);
    const got = await asBranch('post', `/branch/incoming-stock/${transferNo}/receive`).send({
      date: '2026-10-02',
    });
    expect(got.status).toBe(200);
    expect(got.body.data).toMatchObject({ transferNo, received: true, receivedBy: { id: lahoreAdmin.id } });
    expect((await asBranch('post', `/branch/incoming-stock/${transferNo}/receive`).send({})).status).toBe(
      409,
    );

    const lahoreProducts = (await asBranch('get', '/branch/products?pageSize=100')).body.data as {
      id: string;
      name: string;
      trackSerials: boolean;
      category: { name: string } | null;
    }[];
    const lahoreSerum = lahoreProducts.find((p) => p.name === 'Vitamin C Serum')!;
    expect(lahoreSerum).toMatchObject({ trackSerials: true, category: { name: 'Skin' } });
    expect(lahoreProducts.filter((p) => p.name.toLowerCase() === 'rose toner')).toHaveLength(1);
    const [relinked] = (await AppDataSource.query(
      `SELECT origin_product_id AS origin FROM products WHERE id = $1`,
      [lahoreToner],
    )) as { origin: string }[];
    expect(relinked?.origin).toBe(toner);
    expect(await stockOf(lahoreSerum.id, lahoreId)).toBe('4.000');
    expect(await stockOf(lahoreToner, lahoreId)).toBe('30.000');

    await AppDataSource.query(
      `UPDATE products SET image_path = 'MAINWH/products/serum.png'
        WHERE id = (SELECT origin_product_id FROM products WHERE id = $1)`,
      [lahoreSerum.id],
    );
    const withImage = (await asBranch('get', `/branch/products/${lahoreSerum.id}`)).body.data as {
      imageUrl: string | null;
    };
    expect(withImage.imageUrl).toContain('MAINWH/products/serum.png');
    const listed = (await asBranch('get', '/branch/products?pageSize=100')).body.data as {
      id: string;
      imageUrl: string | null;
    }[];
    expect(listed.find((p) => p.id === lahoreSerum.id)?.imageUrl).toContain('MAINWH/products/serum.png');

    const batches = (await asBranch('get', `/branch/inventory/batches?productId=${lahoreToner}`)).body.data;
    expect(batches[0]).toMatchObject({ batchNo: 'T-01', expiryDate: '2027-06-30', quantity: '30.000' });

    const stockIns = (await asBranch('get', '/branch/stock-ins')).body.data as {
      id: string;
      transferOutId: string;
    }[];
    expect(stockIns).toHaveLength(2);
    expect(
      stockIns.every(
        (s) => s.transferOutId === res.body.data[0].id || s.transferOutId === res.body.data[1].id,
      ),
    ).toBe(true);
    expect((await asBranch('delete', `/branch/stock-ins/${stockIns[0]!.id}`)).status).toBe(409);
    expect((await asBranch('patch', `/branch/stock-ins/${stockIns[0]!.id}`).send({ note: 'x' })).status).toBe(
      409,
    );

    const warehouseLabels = await asAdmin('get', `/branch/inventory/items/batches?productId=${serum}`);
    expect(warehouseLabels.body.data[0]).toMatchObject({
      total: 10,
      inStock: 6,
      inBranches: 4,
      sold: 0,
      other: 0,
    });
    const withSent = await asAdmin(
      'get',
      `/branch/inventory/items?productId=${serum}&batchId=${warehouseLabels.body.data[0].batchId}&includeSent=true`,
    );
    expect(withSent.body.data).toHaveLength(10);
    expect(
      withSent.body.data.filter((i: { atBranch: string | null }) => i.atBranch === 'Lahore'),
    ).toHaveLength(4);
    expect((await asAdmin('get', `/branch/inventory/items?productId=${serum}`)).body.data).toHaveLength(6);
    const [serumStockIn] = (await AppDataSource.query(
      `SELECT id FROM stock_ins WHERE product_id = $1 AND deleted_at IS NULL`,
      [serum],
    )) as { id: string }[];
    const fromReceipt = await asAdmin(
      'get',
      `/branch/inventory/items?source=stock_in&sourceId=${serumStockIn!.id}&pageSize=100`,
    );
    expect(fromReceipt.body.data).toHaveLength(10);
    const batchQuery = `productId=${serum}&batchId=${warehouseLabels.body.data[0].batchId}&includeSent=true`;
    for (const [group, count] of [
      ['in_stock', 6],
      ['in_branches', 4],
      ['sold', 0],
      ['other', 0],
    ] as const) {
      const res = await asAdmin('get', `/branch/inventory/items?${batchQuery}&group=${group}`);
      expect(res.body.meta.total).toBe(count);
    }

    const piece = await asBranch('get', `/branch/inventory/items/serial/${serials[0]}`);
    expect(piece.body.data).toMatchObject({ status: 'in_stock', branchName: 'Lahore', batchNo: 'B-001' });
    expect(
      piece.body.data.history.map((h: { type: string; branchName: string }) => `${h.type}@${h.branchName}`),
    ).toEqual(['received@Main Warehouse', 'dispatched@Main Warehouse', 'received@Lahore']);
    expect((await asAdmin('get', `/branch/inventory/items/serial/${serials[0]}`)).status).toBe(404);
    const anywhere = await asAdmin('get', `/branch/inventory/items/serial/${serials[0]}?scope=all`);
    expect(anywhere.body.data).toMatchObject({
      branchName: 'Lahore',
      batchNo: 'B-001',
      expiryDate: '2028-01-31',
    });
    expect((await asBranch('get', `/branch/inventory/items/serial/${serials[6]}?scope=all`)).status).toBe(
      404,
    );
  });

  it('corrects batch dates and unit cost from the warehouse entry everywhere the batch went', async () => {
    const t01 = (s: { batch: string | null }) => s.batch === 'T-01';
    const entry = (await asAdmin('get', '/branch/stock-ins')).body.data.find(t01);
    const res = await asAdmin('patch', `/branch/stock-ins/${entry.id}`).send({
      batch: 'T-01',
      manufacturingDate: '2026-06-01',
      expiryDate: '2027-07-31',
      unitCost: '70',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ manufacturingDate: '2026-06-01', expiryDate: '2027-07-31' });
    const own = (await asAdmin('get', `/branch/inventory/batches?productId=${entry.productId}`)).body.data;
    expect(own.find((b: { batchNo: string }) => b.batchNo === 'T-01')).toMatchObject({ unitCost: '70.00' });

    const batches = (await asBranch('get', `/branch/inventory/batches?productId=${lahoreToner}`)).body.data;
    expect(batches[0]).toMatchObject({
      batchNo: 'T-01',
      manufacturingDate: '2026-06-01',
      expiryDate: '2027-07-31',
      unitCost: '70.00',
    });
    const received = (await asBranch('get', '/branch/stock-ins')).body.data.find(t01);
    expect(received).toMatchObject({
      manufacturingDate: '2026-06-01',
      expiryDate: '2027-07-31',
      unitCost: '70.00',
    });
  });

  it('lets the branch sell the transferred pieces and reuses its product on the next transfer', async () => {
    const lahoreSerum = (await asBranch('get', '/branch/products?search=Vitamin')).body.data[0].id;
    const sale = await asBranch('post', '/branch/sales', lahoreDesk).send({
      patientId,
      saleType: 'office',
      items: [{ productId: lahoreSerum, qty: '1' }],
      serials: [serials[0]],
      payments: [{ method: 'cash', amount: '1', accountSheetId: cashSheet }],
    });
    expect(sale.status).toBe(201);
    expect(sale.body.data.invoiceNo).toMatch(/^LHR-/);

    const again = await received(
      await sendOut({
        date: '2026-10-03',
        toBranchId: lahoreId,
        items: [{ productId: serum, qty: '2', serials: serials.slice(4, 6) }],
      }),
    );
    expect(again.status).toBe(201);
    const products = (await asBranch('get', '/branch/products?search=Vitamin')).body.data;
    expect(products).toHaveLength(1);
    expect(await stockOf(lahoreSerum, lahoreId)).toBe('5.000');

    const trail = (await asBranch('get', `/branch/inventory/products/${lahoreSerum}/ledger`)).body.data
      .movements as { detail: string; batchNo: string; expiryDate: string }[];
    expect(trail.map((m) => m.detail)).toEqual([
      'From Super Admin Stock',
      'From Super Admin Stock',
      `Invoice ${sale.body.data.invoiceNo} · Sana`,
    ]);
    expect(trail[0]).toMatchObject({ batchNo: 'B-001', expiryDate: '2028-01-31' });
    const warehouseTrail = (await asAdmin('get', `/branch/inventory/products/${serum}/ledger`)).body.data
      .movements as { detail: string }[];
    expect(warehouseTrail.map((m) => m.detail)).toEqual(['Stock in', 'To Lahore', 'To Lahore']);
  });

  it('cancels a transfer only while the branch has not touched it', async () => {
    const outs = (await asAdmin('get', '/branch/stock-outs?sort=date')).body.data as {
      id: string;
      date: string;
      productId: string;
    }[];
    const first = outs.find((o) => o.date === '2026-10-02' && o.productId === serum)!;
    const second = outs.find((o) => o.date === '2026-10-03')!;
    expect((await asAdmin('delete', `/branch/stock-outs/${first.id}`)).status).toBe(409);
    expect((await asAdmin('patch', `/branch/stock-outs/${second.id}`).send({ qty: '1' })).status).toBe(409);

    expect((await asAdmin('delete', `/branch/stock-outs/${second.id}`)).status).toBe(204);
    expect(await stockOf(serum, warehouseId)).toBe('6.000');
    const back = await asAdmin('get', `/branch/inventory/items/serial/${serials[4]}`);
    expect(back.body.data).toMatchObject({ status: 'in_stock', branchName: 'Main Warehouse' });
  });

  it('lets branches get stock only from the Main Warehouse', async () => {
    const stockIn = await asBranch('post', '/branch/stock-ins').send({
      date: '2026-10-04',
      items: [{ unitCost: '100', productId: lahoreToner, qty: '5' }],
    });
    expect(stockIn.status).toBe(409);
    const purchase = await asAdmin('post', `/branch/products/${lahoreToner}/purchases`, lahoreId).send({
      date: '2026-10-04',
      quantity: '5',
      unitPrice: '500',
    });
    expect(purchase.status).toBe(409);
    const filtered = await asAdmin('get', `/branch/inventory/stock?productId=${toner}`);
    expect(filtered.body.data).toHaveLength(1);
    expect(filtered.body.data[0]).toMatchObject({ productId: toner, quantity: '70.000' });
  });

  it('warns about batches that expire within three months, everywhere for the Super Admin', async () => {
    const soon = today(new Date(Date.now() + 60 * 86_400_000));
    await asAdmin('post', '/branch/stock-ins').send({
      date: '2026-10-04',
      items: [{ unitCost: '100', productId: toner, qty: '10', batch: 'SOON-1', expiryDate: soon }],
    });
    await confirmReceipts(app, keeper);
    await received(
      await sendOut({
        date: '2026-10-04',
        toBranchId: lahoreId,
        items: [{ productId: toner, qty: '75' }],
      }),
    );

    const all = await request(app).get('/api/v1/branch/inventory/expiry-alerts').set(bearer(superAdmin));
    expect(all.status).toBe(200);
    const rows = all.body.data as {
      branchName: string;
      batchNo: string;
      quantity: string;
      daysLeft: number;
    }[];
    expect(rows.map((r) => `${r.branchName}:${r.batchNo}:${r.quantity}`).sort()).toEqual([
      'Lahore:SOON-1:10.000',
    ]);
    expect(rows[0]!.daysLeft).toBe(60);

    const branch = await asBranch('get', '/branch/inventory/expiry-alerts');
    expect(branch.body.data.map((r: { branchName: string }) => r.branchName)).toEqual(['Lahore']);
    const longer = await asBranch('get', '/branch/inventory/expiry-alerts?days=365');
    expect(longer.body.data.map((r: { batchNo: string }) => r.batchNo)).toEqual(['SOON-1', 'T-01']);

    const keeperBatches = await asKeeper('get', '/branch/inventory/batches?search=SOON-1&inStockOnly=true');
    expect(keeperBatches.status).toBe(200);
    expect(
      keeperBatches.body.data.map(
        (b: { branchName: string; batchNo: string; quantity: string; status: string }) =>
          `${b.branchName}:${b.batchNo}:${b.quantity}:${b.status}`,
      ),
    ).toEqual(['Lahore:SOON-1:10.000:expiring']);
    const lahoreBatch = keeperBatches.body.data[0] as { id: string };
    const detail = await asKeeper('get', `/branch/inventory/batches/${lahoreBatch.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.movements.length).toBeGreaterThan(0);
    const own = await asBranch('get', '/branch/inventory/batches');
    expect(new Set(own.body.data.map((b: { branchName: string }) => b.branchName))).toEqual(
      new Set(['Lahore']),
    );
  });

  it('reports per branch what was received, sold and is left, like the posSoft inventory report', async () => {
    const all = await request(app)
      .get(`/api/v1/branch/reports/branch-stock?from=2026-10-01&to=2026-12-31&productId=${serum}`)
      .set(bearer(superAdmin));
    expect(all.status).toBe(200);
    expect(all.body.data.rows).toEqual([
      {
        branch: 'LHR',
        product: 'Vitamin C Serum',
        transferred: '4.000',
        sold: '1.000',
        returned: '0.000',
        inBranch: '3.000',
      },
    ]);
    expect(all.body.data.byBranch).toEqual([
      { branch: 'LHR', transferred: '4.000', sold: '1.000', returned: '0.000', inBranch: '3.000' },
    ]);
    const own = await asBranch('get', '/branch/reports/branch-stock?from=2026-10-01&to=2026-12-31');
    expect(own.status).toBe(200);
    expect(own.body.data.rows.map((r: { product: string }) => r.product).sort()).toEqual([
      'Vitamin C Serum',
      'rose toner',
    ]);
  });

  it('shows the Super Admin where each product went and what each branch sold, without a filter', async () => {
    const report = await asAdmin(
      'get',
      `/branch/inventory/report?from=2026-10-01&to=2026-12-31&productId=${serum}`,
    );
    expect(report.status).toBe(200);
    expect(report.body.data.perBranch).toBe(true);
    expect(report.body.data.rows[0]).toMatchObject({
      stockOut: '4.000',
      branchSold: '1.000',
      inBranch: '3.000',
      branchReturned: '0.000',
      branchWrittenOff: '0.000',
      branches: [
        {
          branchName: 'Lahore',
          batches: [expect.objectContaining({ qty: '3.000' })],
          sent: '4.000',
          sold: '1.000',
          returned: '0.000',
          writtenOff: '0.000',
          inBranch: '3.000',
        },
      ],
    });
    const branch = await asBranch('get', '/branch/inventory/report?from=2026-10-01&to=2026-12-31');
    expect(branch.body.data.perBranch).toBe(false);

    await AppDataSource.query(
      `INSERT INTO products (branch_id, name, category_id, status)
       SELECT branch_id, 'Retired Copy', category_id, 'inactive' FROM products WHERE id = $1`,
      [lahoreToner],
    );
    await AppDataSource.query(`UPDATE products SET status = 'inactive' WHERE id = $1`, [lahoreToner]);
    const names = (
      (await asBranch('get', '/branch/inventory/report?from=2026-10-01&to=2026-12-31')).body.data.rows as {
        productId: string;
        name: string;
      }[]
    ).map((r) => r.productId);
    expect(names).toContain(lahoreToner);
    expect(
      (await AppDataSource.query(`SELECT id FROM products WHERE name = 'Retired Copy'`)).map(
        (r: { id: string }) => names.includes(r.id),
      ),
    ).toEqual([false]);
    await AppDataSource.query(`UPDATE products SET status = 'active' WHERE id = $1`, [lahoreToner]);
  });

  it('filters the inventory report by stock to, and lists every branch sale for the Super Admin', async () => {
    const report = await asAdmin(
      'get',
      `/branch/inventory/report?from=2026-10-01&to=2026-12-31&toBranchId=${lahoreId}&productId=${serum}`,
    );
    expect(report.status).toBe(200);
    expect(report.body.data.rows[0]).toMatchObject({
      name: 'Vitamin C Serum',
      stockOut: '4.000',
      branchSold: '1.000',
      inBranch: '3.000',
    });
    const otherDispatcher = await asAdmin(
      'get',
      `/branch/inventory/report?from=2026-10-01&to=2026-12-31&dispatcherId=${lahoreId}&productId=${serum}`,
    );
    expect(otherDispatcher.body.data.rows[0].stockOut).toBe('0.000');

    const sales = await request(app).get('/api/v1/branch/sales').set(bearer(superAdmin));
    expect(sales.status).toBe(200);
    expect(sales.body.data).toHaveLength(1);
    expect(sales.body.data[0].branch).toMatchObject({ code: 'LHR', name: 'Lahore' });
    expect(sales.body.meta.byBranch).toEqual([
      expect.objectContaining({
        branchName: 'Lahore',
        count: 1,
        received: '1.00',
        remaining: sales.body.data[0].remaining,
      }),
    ]);
    expect((await asBranch('get', '/branch/sales')).body.meta.byBranch).toBeUndefined();
    const byProduct = await request(app)
      .get(`/api/v1/branch/sales?productId=${serum}`)
      .set(bearer(superAdmin));
    expect(byProduct.body.data).toHaveLength(1);
    const byToner = await request(app).get(`/api/v1/branch/sales?productId=${toner}`).set(bearer(superAdmin));
    expect(byToner.body.data).toHaveLength(0);
    expect((await asBranch('get', `/branch/sales?branchId=${warehouseId}`)).status).toBe(403);
  });

  it('only transfers from the warehouse to an active branch', async () => {
    const fromBranch = await asBranch('post', '/branch/stock-outs').send({
      date: '2026-10-04',
      toBranchId: warehouseId,
      items: [{ productId: lahoreToner, qty: '1' }],
    });
    expect(fromBranch.status).toBe(409);
    const dispatch = await asBranch('post', '/branch/stock-outs').send({
      date: '2026-10-04',
      items: [{ productId: lahoreToner, qty: '1', destination: 'Karachi Office' }],
    });
    expect(dispatch.status).toBe(409);
    const toWarehouse = await asKeeper('post', '/branch/stock-outs').send({
      date: '2026-10-04',
      toBranchId: warehouseId,
      items: [{ productId: toner, qty: '1' }],
    });
    expect(toWarehouse.status).toBe(400);
    const plain = await asKeeper('post', '/branch/stock-outs').send({
      date: '2026-10-04',
      items: [{ productId: toner, qty: '1' }],
    });
    expect(plain.status).toBe(400);
    const outside = await asKeeper('post', '/branch/stock-outs').send({
      date: '2026-10-04',
      items: [{ productId: toner, qty: '1', destination: 'Karachi Office' }],
    });
    expect(outside.status).toBe(422);
    expect(outside.body.error.message).toContain('stock request');
    const direct = await asKeeper('post', '/branch/stock-outs').send({
      date: '2026-10-04',
      toBranchId: lahoreId,
      items: [{ productId: toner, qty: '1' }],
    });
    expect(direct.status).toBe(422);
  });

  it('corrects a GRN that was counted too high once its extra labels come back from an unreceived transfer', async () => {
    const atWarehouse = (await AppDataSource.query(
      `SELECT i.serial, i.source_id AS "stockInId" FROM inventory_items i
        WHERE i.branch_id = $1 AND i.product_id = $2 AND i.status = 'in_stock' AND i.source_type = 'stock_in'
        ORDER BY i.serial_no LIMIT 2`,
      [warehouseId, serum],
    )) as { serial: string; stockInId: string }[];
    expect(atWarehouse).toHaveLength(2);
    const extra = atWarehouse.map((r) => r.serial);
    const stockInId = atWarehouse[0]!.stockInId;
    const [line] = (await AppDataSource.query(
      `SELECT grn_no AS "grnNo", qty::text AS qty FROM stock_ins WHERE id = $1`,
      [stockInId],
    )) as { grnNo: string; qty: string }[];
    const before = Number(await stockOf(serum, warehouseId));

    const sent = await sendOut({
      date: '2026-10-06',
      toBranchId: lahoreId,
      items: [{ productId: serum, qty: '2', serials: extra }],
    });
    expect(sent.status).toBe(201);
    const actor = {
      userId: superAdmin.id,
      role: 'super_admin' as const,
      branchId: null,
      isSuperAdmin: true,
      ip: null,
    };
    await expect(trimGrnLine(AppDataSource, { grnNo: line!.grnNo, serials: extra, actor })).rejects.toThrow(
      /not back in stock/,
    );

    expect((await asAdmin('delete', `/branch/stock-outs/${sent.body.data[0].id}`)).status).toBe(204);
    expect(Number(await stockOf(serum, warehouseId))).toBe(before);

    const dry = await trimGrnLine(AppDataSource, { grnNo: line!.grnNo, serials: extra, actor, dryRun: true });
    expect(dry).toMatchObject({ before: String(Number(line!.qty)), after: String(Number(line!.qty) - 2) });
    expect(Number(await stockOf(serum, warehouseId))).toBe(before);

    const done = await trimGrnLine(AppDataSource, { grnNo: line!.grnNo, serials: extra, actor });
    expect(done.removedLabels).toEqual([...extra].sort());
    expect(Number(await stockOf(serum, warehouseId))).toBe(before - 2);
    const [after] = (await AppDataSource.query(`SELECT qty::text AS qty FROM stock_ins WHERE id = $1`, [
      stockInId,
    ])) as { qty: string }[];
    expect(Number(after!.qty)).toBe(Number(line!.qty) - 2);
    expect(
      await AppDataSource.query(
        `SELECT 1 FROM inventory_items WHERE serial = ANY($1) AND deleted_at IS NULL`,
        [extra],
      ),
    ).toEqual([]);
  });

  it('renames the branch copies when the warehouse product is renamed', async () => {
    const lahoreSerum = (await asBranch('get', '/branch/products?search=Vitamin')).body.data[0].id;
    await AppDataSource.query(`UPDATE products SET name = 'Vitamin C Serm' WHERE id = $1`, [lahoreSerum]);
    const dry = await syncCopyNames(AppDataSource, { dryRun: true });
    expect(dry.products).toContainEqual({
      id: lahoreSerum,
      branch: 'LHR',
      from: 'Vitamin C Serm',
      to: 'Vitamin C Serum',
    });
    expect((await asBranch('get', `/branch/products/${lahoreSerum}`)).body.data.name).toBe('Vitamin C Serm');
    expect((await syncCopyNames(AppDataSource, { dryRun: false })).renamed).toBe(dry.renamed);
    expect((await asBranch('get', `/branch/products/${lahoreSerum}`)).body.data.name).toBe('Vitamin C Serum');

    expect(
      (await asAdmin('patch', `/branch/products/${serum}`).send({ name: 'Vitamin C Serum Plus' })).status,
    ).toBe(200);
    expect((await asBranch('get', `/branch/products/${lahoreSerum}`)).body.data.name).toBe(
      'Vitamin C Serum Plus',
    );
    expect((await syncCopyNames(AppDataSource, { dryRun: true })).renamed).toBe(0);
    await asAdmin('patch', `/branch/products/${serum}`).send({ name: 'Vitamin C Serum' });
  });

  it('allows early dispatch of a batch in the warehouse and in every branch it went to', async () => {
    const warehouseBatches = (await asAdmin('get', `/branch/inventory/batches?productId=${toner}`)).body.data;
    const t01 = warehouseBatches.find((b: { batchNo: string }) => b.batchNo === 'T-01');
    const allow = (batchId: string, value: boolean) =>
      request(app)
        .put(`/api/v1/admin/inventory/batches/${batchId}/early-dispatch`)
        .set(bearer(superAdmin))
        .send({ allow: value });
    expect((await allow(t01.id, true)).status).toBe(200);
    const lahoreBatch = async (batchNo: string) =>
      (await asBranch('get', `/branch/inventory/batches?productId=${lahoreToner}`)).body.data.find(
        (b: { batchNo: string }) => b.batchNo === batchNo,
      );
    expect((await lahoreBatch('T-01')).earlyDispatch).toMatchObject({ at: expect.any(String) });

    const later = await asAdmin('post', '/branch/stock-ins').send({
      date: '2026-10-02',
      items: [{ unitCost: '100', productId: toner, qty: '5', batch: 'T-02', expiryDate: '2029-01-31' }],
    });
    expect(later.status).toBe(201);
    await confirmReceipts(app, keeper);
    const t02 = (await asAdmin('get', `/branch/inventory/batches?productId=${toner}`)).body.data.find(
      (b: { batchNo: string }) => b.batchNo === 'T-02',
    );
    expect((await allow(t02.id, true)).status).toBe(200);
    expect((await allow(t01.id, false)).body.data.earlyDispatch).toBeNull();
    expect((await lahoreBatch('T-01')).earlyDispatch).toBeNull();

    const sent = await received(
      await sendOut({ toBranchId: lahoreId, date: '2026-10-03', items: [{ productId: toner, qty: '2' }] }),
    );
    expect(sent.status).toBe(201);
    expect(await lahoreBatch('T-02')).toMatchObject({
      quantity: '2.000',
      earlyDispatch: { at: expect.any(String) },
    });
    expect((await allow(t02.id, false)).status).toBe(200);
    expect((await lahoreBatch('T-02')).earlyDispatch).toBeNull();
  });
});
