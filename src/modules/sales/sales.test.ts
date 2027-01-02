import request from 'supertest';
import Decimal from 'decimal.js';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { closeOldOnlineOrders } from '../possoft-import/close-old-orders';
import { AuditLog } from '../audit/audit-log.entity';
import { StaffProfile } from '../staff/staff-profile.entity';
import { BundleItem } from '../bundles/bundle-item.entity';
import { Bundle } from '../bundles/bundle.entity';
import { StockMovement } from '../inventory/stock-movement.entity';

const fake = installFakeSupabase();
const app = createApp();

describe('POS sales', () => {
  let admin: { id: string };
  let owner: { id: string };
  let ownerBranch: string;
  const owned = (method: 'post' | 'patch', path: string) =>
    request(app)
      [method](`/api/v1${path}${path.includes('?') ? '&' : '?'}branchId=${ownerBranch}`)
      .set(bearer(owner));
  const catalog = (path: string, body: object) => owned('post', path).send(body);
  let frontDesk: { id: string };
  let otherFrontDesk: { id: string };
  let accountant: { id: string };
  let deliveryPrint: { id: string };
  let pharmacy: { id: string };
  let islamabadAdmin: { id: string };
  let serum: string;
  let toner: string;
  let bundleId: string;
  let cashSheet: string;
  let bankSheet: string;
  let patientId: string;
  let lahoreId: string;
  let saleId: string;
  let onlineSaleId: string;

  const api = (method: 'get' | 'post' | 'patch' | 'delete', path: string, who: { id: string }) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));

  const pay = (amount = '1') => [{ method: 'cash', amount, accountSheetId: cashSheet }];

  const overallApproval = async (who: { id: string }, saleAmount: string, discountPercent: string) => {
    const asked = await api('post', '/branch/discount-requests', who).send({ saleAmount, discountPercent });
    await api('post', `/admin/discount-requests/${asked.body.data.id}/approve`, owner).send({});
    return asked.body.data.id as string;
  };

  async function stock(productId: string) {
    const res = await api('get', '/branch/inventory/stock?pageSize=100', admin);
    return res.body.data.find((r: { productId: string }) => r.productId === productId)?.quantity as string;
  }

  beforeAll(async () => {
    const lahore = await createBranch({ code: 'LHR', city: 'Lahore' });
    lahoreId = lahore.id;
    const islamabad = await createBranch({ code: 'ISB', city: 'Islamabad' });
    admin = await createStaff(fake, { role: 'branch_admin', branchId: lahore.id });
    owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    ownerBranch = lahore.id;
    frontDesk = await createStaff(fake, { role: 'team_manager', branchId: lahore.id });
    otherFrontDesk = await createStaff(fake, { role: 'team_manager', branchId: lahore.id });
    accountant = await createStaff(fake, { role: 'accountant', branchId: lahore.id });
    deliveryPrint = await createStaff(fake, { role: 'delivery_print', branchId: lahore.id });
    pharmacy = await createStaff(fake, { role: 'pharmacy', branchId: lahore.id });
    islamabadAdmin = await createStaff(fake, { role: 'branch_admin', branchId: islamabad.id });

    const categoryId = (await catalog('/branch/categories', { name: 'Skin' })).body.data.id;
    const product = async (name: string, quantity: string, unitPrice: string) => {
      const created = await catalog('/branch/products', { name, categoryId });
      await catalog(`/branch/products/${created.body.data.id}/purchases`, {
        date: '2026-09-01',
        quantity,
        unitPrice,
      });
      return created;
    };
    serum = (await product('Serum', '10', '1000')).body.data.id;
    toner = (await product('Toner', '5', '500')).body.data.id;
    const bundleRepo = AppDataSource.getRepository(Bundle);
    const bundle = await bundleRepo.save(
      bundleRepo.create({
        branchId: ownerBranch,
        name: 'Glow Kit',
        totalPrice: new Decimal('1700'),
        createdBy: owner.id,
      }),
    );
    const bundleItemRepo = AppDataSource.getRepository(BundleItem);
    const bundleItems: Partial<BundleItem>[] = [
      { bundleId: bundle.id, productId: serum, qty: new Decimal('1'), price: new Decimal('900') },
      { bundleId: bundle.id, productId: toner, qty: new Decimal('2'), price: new Decimal('400') },
    ];
    await bundleItemRepo.save(bundleItemRepo.create(bundleItems));
    bundleId = bundle.id;
    cashSheet = (
      await owned('post', '/branch/account-sheets').send({
        accountName: 'Cash',
        accountCode: 'C1',
        type: 'cash',
      })
    ).body.data.id;
    bankSheet = (
      await owned('post', '/branch/account-sheets').send({
        accountName: 'Meezan',
        accountCode: 'M1',
        type: 'bank',
        bankName: 'Meezan',
      })
    ).body.data.id;
    patientId = (
      await api('post', '/branch/patients', frontDesk).send({
        name: 'Ayesha',
        phone: '923001234567',
        city: 'Kasur',
        address: 'Main Road',
      })
    ).body.data.id;
  });

  it('prices items on the server, expands bundles, takes payments and reduces stock', async () => {
    const overallId = await overallApproval(frontDesk, '3700', '10');
    const res = await request(app)
      .post('/api/v1/branch/sales')
      .set(bearer(frontDesk))
      .field(
        'data',
        JSON.stringify({
          patientId,
          date: '2026-09-10',
          saleType: 'office',
          discountPercent: '10',
          discountRequestId: overallId,
          items: [
            { productId: serum, qty: '2' },
            { bundleId, qty: '1' },
          ],
          payments: [
            { method: 'cash', amount: '2000', accountSheetId: cashSheet },
            {
              method: 'online',
              amount: '500',
              accountSheetId: bankSheet,
              senderBank: 'HBL',
              proofIndex: 0,
            },
          ],
        }),
      )
      .attach('paymentProofs', Buffer.from('png'), { filename: 'p.png', contentType: 'image/png' });
    expect(res.status).toBe(201);
    saleId = res.body.data.id;
    expect(res.body.data).toMatchObject({
      invoiceNo: 'LHR-000001',
      gdnNo: 'LHR-GDN-000001',
      saleType: 'office',
      city: 'Lahore',
      patientCity: 'Kasur',
      deliveryStatus: null,
      totalQty: '5.000',
      subtotal: '3700.00',
      discountPercent: '10.00',
      discountAmount: '370.00',
      total: '3330.00',
      received: '2500.00',
      remaining: '830.00',
      paymentStatus: 'partial',
      paymentMethods: ['cash', 'online'],
    });
    expect(res.body.data.payments.every((p: { approvedAt: string | null }) => p.approvedAt !== null)).toBe(
      true,
    );
    expect((await api('post', `/branch/sales/${saleId}/payments/approve`, frontDesk).send({})).status).toBe(
      403,
    );
    expect((await api('post', `/branch/sales/${saleId}/payments/approve`, admin).send({})).status).toBe(409);
    expect(
      res.body.data.items.map((i: { unitPrice: string; bundleId: string | null }) => [
        i.unitPrice,
        !!i.bundleId,
      ]),
    ).toEqual([
      ['1000.00', false],
      ['900.00', true],
      ['400.00', true],
    ]);
    expect(await stock(serum)).toBe('7.000');
    expect(await stock(toner)).toBe('3.000');
  });

  it('ignores client prices and blocks a sale when stock is short', async () => {
    const short = await api('post', '/branch/sales', frontDesk).send({
      patientId,
      saleType: 'office',
      items: [{ productId: toner, qty: '4', unitPrice: '1' }],
      payments: pay(),
    });
    expect(short.status).toBe(422);
    expect(short.body.error.details.shortages[0]).toMatchObject({
      productName: 'Toner',
      available: '3',
      required: '4',
    });
    expect(await stock(toner)).toBe('3.000');
    const noItems = await api('post', '/branch/sales', frontDesk).send({
      patientId,
      saleType: 'office',
      items: [],
    });
    expect(noItems.status).toBe(400);
    const unpaid = await api('post', '/branch/sales', frontDesk).send({
      patientId,
      saleType: 'office',
      items: [{ productId: toner, qty: '1' }],
      payments: [],
    });
    expect(unpaid.status).toBe(400);
    expect(JSON.stringify(unpaid.body.error)).toContain('payment');
  });

  it('turns an underpayment into the discount with posSoft "Auto"', async () => {
    const before = await stock(serum);
    const [lahoreBranch] = (await AppDataSource.query(`SELECT id FROM branches WHERE code = 'LHR'`)) as {
      id: string;
    }[];
    const allowOnline = (onlineSales: boolean) =>
      api('patch', `/admin/branches/${lahoreBranch!.id}`, owner).send({ onlineSales });
    expect((await allowOnline(false)).body.data.onlineSales).toBe(false);
    const refused = await api('post', '/branch/sales', admin).send({
      patient: { name: 'Walk In', phone: '923331112222', city: 'Lahore' },
      saleType: 'online',
      items: [{ productId: serum, qty: '1' }],
      payments: [{ method: 'cash', amount: '1000', accountSheetId: cashSheet }],
    });
    expect(refused.status).toBe(403);
    expect(refused.body.error.message).toContain('does not take online orders');
    expect((await allowOnline(true)).body.data.onlineSales).toBe(true);
    const res = await api('post', '/branch/sales', admin).send({
      patient: { name: 'Walk In', phone: '923331112222', city: 'Lahore' },
      saleType: 'online',
      autoDiscount: true,
      discountRequestId: await overallApproval(admin, '1000', '10'),
      items: [{ productId: serum, qty: '1' }],
      payments: [{ method: 'cash', amount: '900', accountSheetId: cashSheet }],
    });
    expect(res.status).toBe(201);
    onlineSaleId = res.body.data.id;
    expect(res.body.data).toMatchObject({
      invoiceNo: 'LHR-000002',
      deliveryStatus: 'pending',
      discountAmount: '100.00',
      discountPercent: '10.00',
      total: '900.00',
      remaining: '0.00',
      paymentStatus: 'awaiting_approval',
    });
    expect(
      (await api('post', `/branch/sales/${onlineSaleId}/payments/approve`, admin).send({})).body.data
        .paymentStatus,
    ).toBe('paid');
    expect(await stock(serum)).toBe(before);
    const dispatched = await api('post', `/branch/sales/${onlineSaleId}/dispatch`, admin).send({});
    expect(dispatched.status).toBe(200);
    expect(dispatched.body.data.deliveryStatus).toBe('delivered');
    expect(Number(await stock(serum))).toBe(Number(before) - 1);
  });

  it('adjusts stock by the difference on edit and lets front desk edit only their own sales', async () => {
    expect((await api('patch', `/branch/sales/${saleId}`, otherFrontDesk).send({ note: 'x' })).status).toBe(
      403,
    );
    const res = await api('patch', `/branch/sales/${saleId}`, frontDesk).send({
      items: [{ productId: serum, qty: '1' }],
      discountPercent: '0',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ subtotal: '1000.00', total: '1000.00', remaining: '-1500.00' });
    expect(await stock(serum)).toBe('8.000');
    expect(await stock(toner)).toBe('5.000');
    const adjust = await AppDataSource.getRepository(StockMovement).find({
      where: { referenceId: saleId, type: 'sale_edit_adjust' },
    });
    expect(adjust.map((m) => m.qty.toString()).sort()).toEqual(['2', '2']);
    const log = await AppDataSource.getRepository(AuditLog).findOneBy({
      entity: 'sale',
      entityId: saleId,
      action: 'update',
    });
    expect(log).not.toBeNull();
  });

  it('moves the stock of an office sale to its new date when the date is changed', async () => {
    const res = await api('patch', `/branch/sales/${saleId}`, frontDesk).send({ date: '2026-08-15' });
    expect(res.status).toBe(200);
    expect(res.body.data.date).toBe('2026-08-15');
    expect(await stock(serum)).toBe('8.000');
    const moves = await AppDataSource.getRepository(StockMovement).find({ where: { referenceId: saleId } });
    const reversed = new Set(moves.map((m) => m.reversalOfId).filter(Boolean));
    const live = moves.filter((m) => !m.reversalOfId && !reversed.has(m.id));
    expect(live.length).toBeGreaterThan(0);
    expect(live.every((m) => m.date === '2026-08-15')).toBe(true);
  });

  it('sends cash only to a cash account and online only to a bank account', async () => {
    const cashToBank = await api('post', `/branch/sales/${saleId}/payments`, frontDesk).send({
      method: 'cash',
      amount: '1',
      accountSheetId: bankSheet,
    });
    expect(cashToBank.status).toBe(400);
    const onlineToCash = await api('post', `/branch/sales/${saleId}/payments`, frontDesk).send({
      method: 'online',
      amount: '1',
      accountSheetId: cashSheet,
    });
    expect(onlineToCash.status).toBe(400);
  });

  it('recomputes totals when payments change', async () => {
    const payments = (await api('get', `/branch/sales/${saleId}`, frontDesk)).body.data.payments;
    const removed = await api('delete', `/branch/sales/${saleId}/payments/${payments[0].id}`, frontDesk);
    expect(removed.status).toBe(204);
    const after = await api('get', `/branch/sales/${saleId}`, frontDesk);
    expect(after.body.data).toMatchObject({
      received: '500.00',
      remaining: '500.00',
      paymentStatus: 'partial',
    });
    const listed = await api('get', `/branch/sales?search=${after.body.data.invoiceNo}`, frontDesk);
    expect(listed.body.data[0]).toMatchObject({
      total: '1000.00',
      remaining: '500.00',
      netAmount: '1000.00',
    });
    expect(listed.body.meta.totals).toMatchObject({ received: '500.00', net: '1000.00' });
    const proof = await api('get', `/branch/sales/${saleId}/payments/${payments[1].id}/proof-url`, frontDesk);
    expect(proof.status).toBe(200);
    const added = await api('post', `/branch/sales/${saleId}/payments`, frontDesk).send({
      method: 'cash',
      amount: '500',
      accountSheetId: cashSheet,
    });
    expect(added.body.data).toMatchObject({
      received: '1000.00',
      remaining: '0.00',
      paymentStatus: 'paid',
    });
  });

  it('keeps several screenshots on an online payment', async () => {
    const online = (await api('get', `/branch/sales/${saleId}`, frontDesk)).body.data.payments.find(
      (p: { method: string }) => p.method === 'online',
    );
    expect(online.proofs).toHaveLength(1);
    const png = (name: string) => [Buffer.from('png'), { filename: name, contentType: 'image/png' }] as const;
    const added = await request(app)
      .post(`/api/v1/branch/sales/${saleId}/payments/${online.id}/proof`)
      .set(bearer(frontDesk))
      .attach('proof', ...png('a.png'))
      .attach('proof', ...png('b.png'));
    expect(added.status).toBe(200);
    const proofs = added.body.data.payments.find((p: { id: string }) => p.id === online.id).proofs;
    expect(proofs.map((p: { originalName: string }) => p.originalName)).toEqual(['p.png', 'a.png', 'b.png']);

    const url = await api(
      'get',
      `/branch/sales/${saleId}/payments/${online.id}/proofs/${proofs[2].id}/url`,
      frontDesk,
    );
    expect(url.status).toBe(200);
    const removed = await api(
      'delete',
      `/branch/sales/${saleId}/payments/${online.id}/proofs/${proofs[0].id}`,
      frontDesk,
    );
    expect(removed.body.data.payments.find((p: { id: string }) => p.id === online.id)).toMatchObject({
      hasProof: true,
      proofOriginalName: 'a.png',
    });

    const tooMany = await request(app)
      .post(`/api/v1/branch/sales/${saleId}/payments/${online.id}/proof`)
      .set(bearer(frontDesk))
      .attach('proof', ...png('c.png'))
      .attach('proof', ...png('d.png'))
      .attach('proof', ...png('e.png'))
      .attach('proof', ...png('f.png'));
    expect(tooMany.status).toBe(400);

    const sale = await request(app)
      .post(`/api/v1/branch/sales/${saleId}/payments`)
      .set(bearer(frontDesk))
      .field(
        'data',
        JSON.stringify({ method: 'online', amount: '1', accountSheetId: bankSheet, senderBank: 'MCB' }),
      )
      .attach('proof', ...png('x.png'))
      .attach('proof', ...png('y.png'));
    expect(sale.status).toBe(201);
    const newest = sale.body.data.payments.find((p: { senderBank: string }) => p.senderBank === 'MCB');
    expect(newest.proofs).toHaveLength(2);
    await api('delete', `/branch/sales/${saleId}/payments/${newest.id}`, frontDesk);
  });

  it('returns an online sale into the returns section, once, and restocks it after inspection', async () => {
    expect(
      (await api('post', `/branch/sales/${saleId}/delivery`, admin).send({ status: 'delivered' })).status,
    ).toBe(422);
    const delivered = await api('post', `/branch/sales/${onlineSaleId}/delivery`, admin).send({
      status: 'delivered',
    });
    expect(delivered.body.data.deliveryStatus).toBe('delivered');
    expect(await stock(serum)).toBe('8.000');
    const returned = await api('post', `/branch/sales/${onlineSaleId}/delivery`, admin).send({
      status: 'returned',
    });
    expect(returned.body.data.deliveryStatus).toBe('returned');
    expect(await stock(serum)).toBe('8.000');
    const pending = await api('get', `/branch/returns?saleId=${onlineSaleId}`, admin);
    expect(pending.body.data).toHaveLength(1);
    const wrongReturn = pending.body.data[0];
    expect((await api('delete', `/branch/returns/${wrongReturn.id}`, admin)).status).toBeLessThan(300);
    const undone = await api('get', `/branch/sales/${onlineSaleId}`, admin);
    expect(undone.body.data.deliveryStatus).toBe('delivered');
    expect((await api('get', `/branch/returns?saleId=${onlineSaleId}`, admin)).body.data).toHaveLength(0);
    await api('post', `/branch/sales/${onlineSaleId}/delivery`, admin).send({ status: 'returned' });
    const again = await api('get', `/branch/returns?saleId=${onlineSaleId}`, admin);
    expect(again.body.data).toHaveLength(1);
    const deliveryReturn = again.body.data[0];
    expect(deliveryReturn).toMatchObject({
      status: 'pending',
      reason: 'customer_refused',
      totalQty: '1.000',
    });
    expect(deliveryReturn.returnNo).toMatch(/^LHR-RET-\d{6}$/);
    const keeper = await createStaff(fake, { role: 'store_keeper', branchId: deliveryReturn.branchId });
    const restocked = await api(
      'post',
      `/branch/returns/${deliveryReturn.id}/items/${deliveryReturn.items[0].id}/resolve`,
      keeper,
    ).send({ disposition: 'restocked', note: 'Sealed' });
    expect(restocked.body.data.status).toBe('pending');
    expect(restocked.body.data.items[0]).toMatchObject({
      disposition: 'pending',
      proposedDisposition: 'restocked',
    });
    expect(await stock(serum)).toBe('8.000');
    expect((await api('get', '/branch/badges', admin)).body.data.returns).toBe(1);
    const waiting = await api('get', '/branch/returns?stage=approve', admin);
    expect(waiting.body.data.map((r: { id: string }) => r.id)).toEqual([deliveryReturn.id]);
    expect(
      (
        await api(
          'post',
          `/branch/returns/${deliveryReturn.id}/items/${deliveryReturn.items[0].id}/approve`,
          keeper,
        ).send({})
      ).status,
    ).toBe(403);
    const approved = await api(
      'post',
      `/branch/returns/${deliveryReturn.id}/items/${deliveryReturn.items[0].id}/approve`,
      admin,
    ).send({});
    expect(approved.body.data.status).toBe('completed');
    expect(await stock(serum)).toBe('9.000');
    expect((await api('delete', `/branch/sales/${onlineSaleId}`, admin)).status).toBe(409);
    expect(
      (await api('post', `/branch/sales/${onlineSaleId}/delivery`, admin).send({ status: 'delivered' }))
        .status,
    ).toBe(409);
    expect(
      (
        await api('patch', `/branch/sales/${onlineSaleId}`, admin).send({
          items: [{ productId: serum, qty: '1' }],
        })
      ).status,
    ).toBe(409);

    const report = await api(
      'get',
      `/branch/inventory/report?from=2026-01-01&to=2030-12-31&productId=${serum}`,
      admin,
    );
    const row = report.body.data.rows[0];
    expect(row).toMatchObject({ returned: '1.000' });
  });

  it('lists with posSoft filters and totals, prints the bill and delivery slips', async () => {
    const list = await api('get', '/branch/sales?saleType=office', frontDesk);
    expect(list.body.data.map((s: { id: string }) => s.id)).toEqual([saleId]);
    expect(list.body.meta.totals).toMatchObject({ total: '1000.00', received: '1000.00' });
    expect(list.body.data[0].products).toEqual([{ name: 'Serum', qty: '1.000' }]);
    const byProduct = await api('get', `/branch/sales?productId=${toner}`, frontDesk);
    expect(byProduct.body.data).toEqual([]);
    const search = await api('get', '/branch/sales?search=LHR-000002', frontDesk);
    expect(search.body.data.map((s: { id: string }) => s.id)).toEqual([onlineSaleId]);
    expect(
      (await api('get', `/branch/sales?method=online&accountSheetId=${bankSheet}`, admin)).body.meta.total,
    ).toBe(1);

    const bill = await api('get', `/branch/sales/${saleId}/bill`, frontDesk);
    expect(bill.body.data).toMatchObject({
      branch: { code: 'LHR', city: 'Lahore' },
      customer: { name: 'Ayesha', address: 'Main Road' },
      sale: { invoiceNo: 'LHR-000001', total: '1000.00' },
      items: [{ sr: 1, product: 'Serum', qty: '1.000' }],
    });
    expect(bill.body.data.payments.cash).toHaveLength(1);
    expect(bill.body.data.payments.online).toHaveLength(1);

    const slips = await api(
      'get',
      '/branch/sales/delivery-slips?from=2026-01-01&to=2030-12-31&invoiceFrom=1&invoiceTo=1',
      deliveryPrint,
    );
    expect(slips.status).toBe(200);
    expect(slips.body.data.slips).toHaveLength(1);
    expect(slips.body.data.slips[0]).toMatchObject({
      invoiceNo: 'LHR-000001',
      to: { name: 'Ayesha', city: 'Kasur' },
      items: [{ name: 'Serum', qty: '1.000' }],
      from: { city: 'Lahore' },
    });
    const handedOver = await api(
      'get',
      '/branch/sales/delivery-slips?dateBy=dispatched&from=2026-01-01&to=2030-12-31&invoiceFrom=1&invoiceTo=1',
      deliveryPrint,
    );
    expect(handedOver.body.data.slips).toHaveLength(1);
    expect(handedOver.body.data.slips[0].dispatchedOn).toBe(handedOver.body.data.slips[0].date);
    const [second] = (await AppDataSource.query(
      `SELECT date::text AS date FROM sales WHERE invoice_no = 'LHR-000002'`,
    )) as { date: string }[];
    await AppDataSource.query(`UPDATE sales SET date = '2026-01-02' WHERE invoice_no = 'LHR-000002'`);
    const ordered = await api('get', '/branch/sales/delivery-slips?page=1&pageSize=10', deliveryPrint);
    const byNumber = ordered.body.data.slips.map((slip: { invoiceNo: string }) => slip.invoiceNo);
    expect(byNumber.length).toBeGreaterThan(1);
    expect(byNumber).toEqual([...byNumber].sort().reverse());
    await AppDataSource.query(`UPDATE sales SET date = $1 WHERE invoice_no = 'LHR-000002'`, [second!.date]);
    expect((await api('get', '/branch/sales', deliveryPrint)).status).toBe(403);
    expect((await api('get', '/branch/sales/delivery-slips', frontDesk)).status).toBe(403);
    const superAdmin = await createStaff(fake, { role: 'super_admin', branchId: null });
    const everywhere = await api(
      'get',
      '/branch/sales/delivery-slips?from=2026-01-01&to=2030-12-31',
      superAdmin,
    );
    expect(everywhere.status).toBe(200);
    expect(everywhere.body.data.slips.length).toBeGreaterThan(0);
    expect(everywhere.body.data.slips[0]).toMatchObject({ branch: { code: expect.any(String) } });
    expect(everywhere.body.data.meta).toBeUndefined();
    const paged = await api(
      'get',
      '/branch/sales/delivery-slips?from=2026-01-01&to=2030-12-31&page=1&pageSize=1',
      superAdmin,
    );
    expect(paged.body.data.slips).toHaveLength(1);
    expect(paged.body.data.meta).toMatchObject({
      page: 1,
      pageSize: 1,
      total: everywhere.body.data.slips.length,
    });
    expect(paged.body.data.totalQty).toEqual(expect.any(String));
    const allDates = await api('get', '/branch/sales/delivery-slips', deliveryPrint);
    const numbers = (allDates.body.data.slips as { invoiceNo: string }[]).map((r) => r.invoiceNo);
    expect(numbers.length).toBeGreaterThan(0);
    expect(numbers).toEqual([...numbers].sort().reverse());
  });

  it('keeps roles and branches apart', async () => {
    expect((await api('get', '/branch/sales', pharmacy)).status).toBe(403);
    const doctor = await createStaff(fake, { role: 'doctor', branchId: lahoreId });
    const patientSales = await api('get', `/branch/sales?patientId=${patientId}`, doctor);
    expect(patientSales.status).toBe(200);
    expect(patientSales.body.data.map((s: { id: string }) => s.id)).toContain(saleId);
    expect((await api('get', '/branch/sales', doctor)).status).toBe(403);
    expect((await api('get', `/branch/sales/${saleId}`, doctor)).status).toBe(403);
    expect((await api('patch', `/branch/sales/${saleId}`, accountant).send({ note: 'x' })).status).toBe(403);
    expect((await api('get', `/branch/sales/${saleId}`, islamabadAdmin)).status).toBe(404);
    const foreign = await api('post', '/branch/sales', islamabadAdmin).send({
      patientId,
      saleType: 'office',
      items: [{ productId: serum, qty: '1' }],
    });
    expect(foreign.status).toBe(400);
  });

  it('removes a sale, reversing its stock and payments', async () => {
    expect((await api('delete', `/branch/sales/${saleId}`, otherFrontDesk)).status).toBe(403);
    expect((await api('delete', `/branch/sales/${saleId}`, frontDesk)).status).toBe(204);
    expect(await stock(serum)).toBe('10.000');
    expect((await api('get', `/branch/sales/${saleId}`, admin)).status).toBe(404);
    const next = await api('post', '/branch/sales', admin).send({
      patientId,
      saleType: 'office',
      items: [{ productId: toner, qty: '1' }],
      payments: pay(),
    });
    expect(next.body.data.invoiceNo).toBe('LHR-000003');
  });

  it('takes a line discount only after the Super Admin approves it, with the sale discount on top', async () => {
    const superAdmin = await createStaff(fake, { role: 'super_admin', branchId: null });
    const body = (discountRequestId?: string, overallId?: string) => ({
      patientId,
      saleType: 'office',
      discountPercent: '10',
      ...(overallId ? { discountRequestId: overallId } : {}),
      items: [
        {
          productId: serum,
          qty: '2',
          discountPercent: '25',
          ...(discountRequestId ? { discountRequestId } : {}),
        },
        { productId: serum, qty: '1' },
      ],
      payments: pay(),
    });
    const unasked = await api('post', '/branch/sales', admin).send(body());
    expect(unasked.status).toBe(422);
    expect(unasked.body.error.message).toContain('approval');
    const asked = await api('post', '/branch/discount-requests', frontDesk).send({
      productId: serum,
      qty: '2',
      discountPercent: '25',
      note: 'Regular patient',
      patientId,
    });
    expect(asked.status).toBe(201);
    expect(asked.body.data.customer).toMatchObject({ id: patientId, name: expect.any(String) });
    const walkIn = await api('post', '/branch/discount-requests', frontDesk).send({
      productId: serum,
      qty: '1',
      discountPercent: '10',
      customerName: 'New Walk-in',
    });
    expect(walkIn.body.data.customer).toEqual({ id: null, name: 'New Walk-in', phone: null });
    expect(
      (await api('post', `/branch/discount-requests/${walkIn.body.data.id}/cancel`, frontDesk)).status,
    ).toBe(200);
    expect(asked.body.data).toMatchObject({
      requestNo: expect.stringMatching(/^LHR-DR-/),
      status: 'pending',
      discountAmount: '500.00',
      requestedBy: { id: frontDesk.id, role: 'team_manager' },
    });
    const requestId = asked.body.data.id as string;
    expect((await api('post', '/branch/sales', admin).send(body(requestId))).status).toBe(422);
    expect((await api('post', `/admin/discount-requests/${requestId}/approve`, admin).send({})).status).toBe(
      403,
    );
    expect((await api('get', '/admin/discount-requests/pending-count', superAdmin)).body.data).toEqual({
      pending: 1,
    });
    const all = await api('get', '/branch/discount-requests?status=pending', superAdmin);
    expect(all.body.data.map((r: { id: string }) => r.id)).toEqual([requestId]);
    const approved = await api('post', `/admin/discount-requests/${requestId}/approve`, superAdmin).send({
      note: 'OK',
    });
    expect(approved.body.data).toMatchObject({ status: 'approved', decidedBy: { id: superAdmin.id } });
    const res = await api('post', '/branch/sales', admin).send(
      body(requestId, await overallApproval(admin, '2500', '10')),
    );
    expect(res.status).toBe(201);
    const after = (await api('get', `/branch/discount-requests?ids=${requestId}`, admin)).body.data[0];
    expect(after).toMatchObject({
      status: 'used',
      saleId: res.body.data.id,
      invoiceNo: res.body.data.invoiceNo,
    });
    expect((await api('post', '/branch/sales', admin).send(body(requestId))).status).toBe(422);
    const bySuper = await api('post', `/branch/sales?branchId=${res.body.data.branchId}`, superAdmin).send(
      body(),
    );
    expect(bySuper.status).toBe(201);
    expect(res.body.data.items.map((i: { discountAmount: string; lineTotal: string }) => i)).toEqual([
      expect.objectContaining({ discountPercent: '25.00', discountAmount: '500.00', lineTotal: '1500.00' }),
      expect.objectContaining({ discountPercent: '0.00', discountAmount: '0.00', lineTotal: '1000.00' }),
    ]);
    expect(res.body.data).toMatchObject({
      subtotal: '2500.00',
      discountAmount: '250.00',
      total: '2250.00',
    });
    const bill = await api('get', `/branch/sales/${res.body.data.id}/bill`, admin);
    expect(bill.body.data.items[0]).toMatchObject({ discountPercent: '25.00', lineTotal: '1500.00' });
    const listed = await api('get', `/branch/sales?search=${res.body.data.invoiceNo}`, admin);
    expect(listed.body.data[0]).toMatchObject({
      grossAmount: '3000.00',
      itemDiscount: '500.00',
      discountTotal: '750.00',
      total: '2250.00',
    });
    expect(listed.body.meta.totals).toMatchObject({
      gross: '3000.00',
      itemDiscount: '500.00',
      discountTotal: '750.00',
      total: '2250.00',
    });
    const tooMuch = await api('post', '/branch/sales', admin).send({
      patientId,
      saleType: 'office',
      items: [{ productId: serum, qty: '1', discountPercent: '120' }],
      payments: pay(),
    });
    expect(tooMuch.status).toBe(400);
  });

  it('takes an overall discount only after the Super Admin approves it, and not more than approved', async () => {
    const body = (discountPercent: string, discountRequestId?: string) => ({
      patientId,
      saleType: 'office',
      discountPercent,
      ...(discountRequestId ? { discountRequestId } : {}),
      items: [{ productId: toner, qty: '2' }],
      payments: pay(),
    });
    const unasked = await api('post', '/branch/sales', frontDesk).send(body('20'));
    expect(unasked.status).toBe(422);
    expect(unasked.body.error.message).toContain('overall discount');
    expect(
      (await api('post', '/branch/discount-requests', frontDesk).send({ discountPercent: '20' })).status,
    ).toBe(400);
    const asked = await api('post', '/branch/discount-requests', frontDesk).send({
      saleAmount: '1000',
      discountPercent: '20',
      note: 'Old patient',
      patientId,
    });
    expect(asked.status).toBe(201);
    expect(asked.body.data).toMatchObject({
      scope: 'sale',
      productId: null,
      bundleId: null,
      itemName: 'Overall discount on the sale',
      discountAmount: '200.00',
      status: 'pending',
    });
    const id = asked.body.data.id as string;
    const waiting = await api('post', '/branch/sales', frontDesk).send(body('20', id));
    expect(waiting.status).toBe(422);
    expect(waiting.body.error.message).toContain('waiting');
    await api('post', `/admin/discount-requests/${id}/approve`, owner).send({}).expect(200);
    const tooBig = await api('post', '/branch/sales', frontDesk).send(body('25', id));
    expect(tooBig.status).toBe(422);
    expect(tooBig.body.error.message).toContain('approved overall discount is 20.00%');
    const sold = await api('post', '/branch/sales', frontDesk).send(body('20', id));
    expect(sold.status).toBe(201);
    expect(sold.body.data).toMatchObject({ subtotal: '1000.00', discountAmount: '200.00', total: '800.00' });
    const used = (await api('get', `/branch/discount-requests?ids=${id}`, frontDesk)).body.data[0];
    expect(used).toMatchObject({ status: 'used', saleId: sold.body.data.id });
    expect((await api('post', '/branch/sales', frontDesk).send(body('20', id))).status).toBe(422);

    const saleUrl = `/branch/sales/${sold.body.data.id}`;
    expect((await api('patch', saleUrl, frontDesk).send({ note: 'Kept' })).status).toBe(200);
    expect((await api('patch', saleUrl, frontDesk).send({ discountPercent: '15' })).status).toBe(200);
    expect((await api('patch', saleUrl, frontDesk).send({ discountPercent: '20' })).status).toBe(200);
    const raised = await api('patch', saleUrl, frontDesk).send({ discountPercent: '30' });
    expect(raised.status).toBe(422);
    expect(
      (await api('patch', `${saleUrl}?branchId=${ownerBranch}`, owner).send({ discountPercent: '30' }))
        .status,
    ).toBe(200);
    const plain = await api('post', '/branch/sales', admin).send(body('0'));
    expect(plain.status).toBe(201);
    for (const id of [sold.body.data.id, plain.body.data.id]) {
      expect((await api('delete', `/branch/sales/${id}`, admin)).status).toBe(204);
    }
  });

  it('saves a sale once when the same Idempotency-Key is sent twice', async () => {
    const send = (key: string, qty = '1') =>
      api('post', '/branch/sales', admin)
        .set('Idempotency-Key', key)
        .send({ patientId, saleType: 'office', items: [{ productId: toner, qty }], payments: pay() });
    const key = `sale-${Date.now()}`;
    const first = await send(key);
    expect(first.status).toBe(201);
    const again = await send(key);
    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data.id).toBe(first.body.data.id);
    const listed = await api('get', `/branch/sales?search=${first.body.data.invoiceNo}`, admin);
    expect(listed.body.data).toHaveLength(1);

    const failedKey = `fail-${Date.now()}`;
    expect((await send(failedKey, '9999')).status).toBe(422);
    const retried = await send(failedKey);
    expect(retried.status).toBe(201);
    expect(retried.headers['idempotent-replayed']).toBeUndefined();
    expect((await send('bad key!')).status).toBe(400);

    for (const id of [first.body.data.id, retried.body.data.id]) {
      expect((await api('delete', `/branch/sales/${id}`, admin)).status).toBe(204);
    }
  });

  describe('online orders booked now and dispatched later', () => {
    const balance = async (productId: string) =>
      (await api('get', '/branch/inventory/stock?pageSize=100', admin)).body.data.find(
        (r: { productId: string }) => r.productId === productId,
      ) as { quantity: string; reservedQuantity: string };

    it('does not book stock for pending online orders imported from posSoft', async () => {
      const start = await balance(toner);
      const imported = await api('post', '/branch/sales', admin).send({
        patientId,
        saleType: 'online',
        date: '2026-10-02',
        items: [{ productId: toner, qty: '2' }],
        payments: [{ method: 'online', amount: '1000', accountSheetId: bankSheet, date: '2026-10-02' }],
      });
      expect(imported.status).toBe(201);
      await AppDataSource.query(`UPDATE sales SET created_by = NULL WHERE id = $1`, [imported.body.data.id]);
      expect((await balance(toner)).reservedQuantity).toBe(start.reservedQuantity);
      const office = await api('post', '/branch/sales', admin).send({
        patientId,
        saleType: 'office',
        items: [{ productId: toner, qty: '1' }],
        payments: pay(),
      });
      expect(office.status).toBe(201);
      for (const id of [office.body.data.id, imported.body.data.id])
        expect((await api('delete', `/branch/sales/${id}`, admin)).status).toBe(204);
    });

    it('books stock on Saturday, takes it out on Monday and keeps the dates apart', async () => {
      const start = await balance(toner);
      const order = await api('post', '/branch/sales', admin).send({
        patientId,
        saleType: 'online',
        date: '2026-10-03',
        items: [{ productId: toner, qty: '2' }],
        payments: [{ method: 'online', amount: '1000', accountSheetId: bankSheet, date: '2026-10-03' }],
      });
      expect(order.status).toBe(201);
      expect(order.body.data).toMatchObject({ deliveryStatus: 'pending', dispatchedOn: null });
      const booked = await balance(toner);
      expect(booked.quantity).toBe(start.quantity);
      expect(booked.reservedQuantity).toBe('2.000');

      const free = Number(start.quantity) - 2;
      const office = await api('post', '/branch/sales', admin).send({
        patientId,
        saleType: 'office',
        items: [{ productId: toner, qty: String(free + 1) }],
        payments: pay(),
      });
      expect(office.status).toBe(422);
      expect(office.body.error.details.shortages[0]).toMatchObject({ reserved: '2.000' });
      const tooMuch = await api('post', '/branch/sales', admin).send({
        patientId,
        saleType: 'online',
        items: [{ productId: toner, qty: String(free + 1) }],
        payments: pay(),
      });
      expect(tooMuch.status).toBe(422);

      expect(
        (
          await api('post', `/branch/sales/${order.body.data.id}/delivery`, admin).send({
            status: 'delivered',
          })
        ).status,
      ).toBe(409);
      expect(
        (
          await api('post', '/branch/returns', admin).send({
            saleId: order.body.data.id,
            date: '2026-10-04',
            reason: 'other',
            note: 'Return attempt',
            items: [{ productId: toner, qty: '1' }],
          })
        ).status,
      ).toBe(409);

      const calendar = await api('get', '/branch/sales/delivery-calendar?month=2026-10', admin);
      expect(calendar.status).toBe(200);
      expect(calendar.body.data.days.find((d: { date: string }) => d.date === '2026-10-03')).toMatchObject({
        orders: 1,
        awaiting: 1,
      });
      expect(calendar.body.data.awaiting).toEqual({ orders: 1, oldest: '2026-10-03' });
      const waiting = (await api('get', '/branch/sales?deliveryStatus=pending', admin)).body.data;
      expect(waiting.map((d: { invoiceNo: string }) => d.invoiceNo)).toEqual([order.body.data.invoiceNo]);
      const due = (await api('get', '/branch/sales?due=true', admin)).body.data;
      expect(due.every((d: { remaining: string }) => Number(d.remaining) > 0)).toBe(true);
      expect(due.map((d: { invoiceNo: string }) => d.invoiceNo)).not.toContain(order.body.data.invoiceNo);
      const notSent = await api(
        'get',
        '/branch/sales/delivery-slips?dateBy=dispatched&from=2026-10-03&to=2026-10-03',
        admin,
      );
      expect(notSent.body.data.slips).toEqual([]);
      const day = await api('get', '/branch/sales/deliveries?date=2026-10-03', admin);
      expect(day.body.data).toEqual([
        expect.objectContaining({
          invoiceNo: order.body.data.invoiceNo,
          items: [expect.objectContaining({ name: 'Toner', qty: '2.000', tracked: false })],
        }),
      ]);

      const early = await api('post', `/branch/sales/${order.body.data.id}/dispatch`, admin).send({
        date: '2026-10-05',
      });
      expect(early.status).toBe(409);
      expect(early.body.error.message).toContain('not verified');
      await api('post', `/branch/sales/${order.body.data.id}/payments/approve`, admin).send({});
      expect(
        (
          await api('post', `/branch/sales/${order.body.data.id}/dispatch`, admin).send({
            date: '2026-10-01',
          })
        ).status,
      ).toBe(400);
      const sent = await api('post', `/branch/sales/${order.body.data.id}/dispatch`, admin).send({
        date: '2026-10-05',
      });
      expect(sent.status).toBe(200);
      expect(sent.body.data).toMatchObject({
        deliveryStatus: 'delivered',
        dispatchedOn: '2026-10-05',
        deliveredOn: '2026-10-05',
      });
      const picked = await api('get', `/branch/sales/delivery-slips?saleIds=${order.body.data.id}`, admin);
      expect(picked.body.data.slips.map((x: { saleId: string }) => x.saleId)).toEqual([order.body.data.id]);
      const sentList = await api('get', '/branch/sales?deliveryStatus=dispatched', admin);
      expect(sentList.body.data.map((x: { id: string }) => x.id)).toContain(order.body.data.id);
      const sentSlips = await api(
        'get',
        '/branch/sales/delivery-slips?dateBy=dispatched&from=2026-10-05&to=2026-10-05',
        admin,
      );
      expect(sentSlips.body.data.slips.map((x: { invoiceNo: string }) => x.invoiceNo)).toEqual([
        order.body.data.invoiceNo,
      ]);
      const completed = (await api('get', '/branch/sales?completed=true', admin)).body.data as {
        id: string;
        paymentStatus: string;
        saleType: string;
        deliveryStatus: string | null;
      }[];
      expect(completed.map((s) => s.id)).toContain(order.body.data.id);
      const pending = (await api('get', '/branch/sales?pending=true', admin)).body.data as { id: string }[];
      expect(pending.map((s) => s.id)).not.toContain(order.body.data.id);
      expect(pending.some((p) => completed.some((s) => s.id === p.id))).toBe(false);
      expect(
        completed.every(
          (s) =>
            s.paymentStatus === 'paid' &&
            (s.saleType === 'office' || ['dispatched', 'delivered'].includes(s.deliveryStatus ?? '')),
        ),
      ).toBe(true);
      const after = await balance(toner);
      expect(after.reservedQuantity).toBe('0.000');
      expect(Number(after.quantity)).toBe(Number(start.quantity) - 2);
      const moves = await AppDataSource.getRepository(StockMovement).find({
        where: { referenceId: order.body.data.id },
      });
      expect(moves.map((m) => m.date)).toEqual(['2026-10-05']);
      const monday = await api('get', '/branch/sales/delivery-calendar?month=2026-10', admin);
      expect(monday.body.data.days.find((d: { date: string }) => d.date === '2026-10-05')).toMatchObject({
        dispatchedOn: 1,
      });
      expect((await api('post', `/branch/sales/${order.body.data.id}/dispatch`, admin).send({})).status).toBe(
        409,
      );

      const delivered = await api('post', `/branch/sales/${order.body.data.id}/delivery`, admin).send({
        status: 'delivered',
      });
      expect(delivered.body.data.deliveryStatus).toBe('delivered');
      expect(delivered.body.data.deliveredOn).toEqual(expect.any(String));
    });

    it('cancels a booked order with a refund and frees its stock', async () => {
      const order = await api('post', '/branch/sales', admin).send({
        patientId,
        saleType: 'online',
        date: '2026-10-04',
        items: [{ productId: toner, qty: '1' }],
        payments: [{ method: 'online', amount: '500', accountSheetId: bankSheet, date: '2026-10-04' }],
      });
      expect((await balance(toner)).reservedQuantity).toBe('1.000');
      const tooBig = await api('post', `/branch/sales/${order.body.data.id}/cancel`, admin).send({
        refund: { amount: '600', method: 'online', accountSheetId: bankSheet },
      });
      expect(tooBig.status).toBe(422);
      const unapproved = await api('post', `/branch/sales/${order.body.data.id}/cancel`, admin).send({
        refund: { amount: '500', method: 'online', accountSheetId: bankSheet },
      });
      expect(unapproved.status).toBe(422);
      expect(unapproved.body.error.message).toContain('Approve the payments first');
      await api('post', `/branch/sales/${order.body.data.id}/payments/approve`, admin).send({});
      const cancelled = await api('post', `/branch/sales/${order.body.data.id}/cancel`, admin).send({
        refund: { amount: '500', method: 'online', accountSheetId: bankSheet, date: '2026-10-05' },
      });
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.data.deliveryStatus).toBe('cancelled');
      const unpaid = await api('post', '/branch/sales', admin).send({
        patientId,
        saleType: 'online',
        date: '2026-10-04',
        items: [{ productId: toner, qty: '1' }],
        payments: [{ method: 'online', amount: '300', accountSheetId: bankSheet, date: '2026-10-04' }],
      });
      expect((await api('post', `/branch/sales/${unpaid.body.data.id}/cancel`, admin).send({})).status).toBe(
        200,
      );
      const late = await api('post', `/branch/sales/${unpaid.body.data.id}/payments/approve`, admin).send({});
      expect(late.status).toBe(409);
      expect((await balance(toner)).reservedQuantity).toBe('0.000');
      const refunds = (await api('get', `/branch/returns?saleId=${order.body.data.id}`, admin)).body.data;
      expect(refunds).toEqual([
        expect.objectContaining({ status: 'completed', refundAmount: '500.00', totalQty: '0.000' }),
      ]);
      expect((await api('post', `/branch/sales/${order.body.data.id}/cancel`, admin).send({})).status).toBe(
        409,
      );
      expect((await api('post', `/branch/sales/${order.body.data.id}/dispatch`, admin).send({})).status).toBe(
        409,
      );
    });
  });

  it('dates a sale on the day its payment came in, even when another date is typed', async () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const res = await api('post', '/branch/sales', admin).send({
      patientId,
      saleType: 'office',
      date: '2026-09-01',
      items: [{ productId: serum, qty: '1' }],
      payments: [{ method: 'cash', amount: '1000', date: yesterday, accountSheetId: cashSheet }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data.date).toBe(yesterday);
    expect(res.body.data.payments[0].date).toBe(yesterday);
    await api('delete', `/branch/sales/${res.body.data.id}`, admin).expect(204);
  });

  it('tells a first sale of a patient from a repeat sale', async () => {
    const buyer = (
      await api('post', '/branch/patients', admin).send({
        name: 'Repeat Buyer',
        phone: '923005556677',
        city: 'Lahore',
      })
    ).body.data.id as string;
    const sell = async (date: string) =>
      (
        await api('post', '/branch/sales', admin).send({
          patientId: buyer,
          saleType: 'office',
          items: [{ productId: serum, qty: '1' }],
          payments: [{ method: 'cash', amount: '1000', date, accountSheetId: cashSheet }],
        })
      ).body.data.id as string;
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const first = await sell(yesterday);
    const second = await sell(new Date().toISOString().slice(0, 10));
    const ids = async (type: string) =>
      (await api('get', `/branch/sales?patientId=${buyer}&customerType=${type}`, admin)).body.data.map(
        (s: { id: string }) => s.id,
      );
    expect(await ids('new')).toEqual([first]);
    expect(await ids('repeat')).toEqual([second]);
    const blocked = await api('delete', `/branch/patients/${buyer}`, admin);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/sales/);
    await api('delete', `/branch/sales/${first}`, admin).expect(204);
    expect(await ids('new')).toEqual([second]);
    await api('delete', `/branch/sales/${second}`, admin).expect(204);
    expect((await api('delete', `/branch/patients/${buyer}`, admin)).status).toBe(204);
  });

  it('gives the Sales role sales, customers and returns but no appointments', async () => {
    const salesUser = await createStaff(fake, { role: 'sales', branchId: ownerBranch });
    const sale = await api('post', '/branch/sales', salesUser).send({
      patientId,
      saleType: 'office',
      items: [{ productId: toner, qty: '1' }],
      payments: pay(),
    });
    expect(sale.status).toBe(201);
    expect((await api('get', '/branch/patients', salesUser)).status).toBe(200);
    expect((await api('get', '/branch/returns', salesUser)).status).toBe(200);
    expect((await api('get', '/branch/appointments', salesUser)).status).toBe(403);
    expect((await api('get', '/branch/consultations', salesUser)).status).toBe(403);
    const byAdmin = await api('post', '/branch/sales', admin).send({
      patientId,
      saleType: 'office',
      items: [{ productId: toner, qty: '1' }],
      payments: pay(),
    });
    expect(byAdmin.status).toBe(201);
    expect((await api('delete', `/branch/sales/${byAdmin.body.data.id}`, salesUser)).status).toBe(403);
    expect((await api('delete', `/branch/sales/${byAdmin.body.data.id}`, admin)).status).toBe(204);
    expect((await api('delete', `/branch/sales/${sale.body.data.id}`, salesUser)).status).toBe(204);
  });

  it('lists every branch by booking time, newest first, when no branch is chosen', async () => {
    const res = await request(app).get('/api/v1/branch/sales?pageSize=100').set(bearer(owner));
    expect(res.status).toBe(200);
    const times = (res.body.data as { createdAt: string }[]).map((r) => r.createdAt);
    expect(times.length).toBeGreaterThan(1);
    expect(times).toEqual([...times].sort().reverse());
  });

  it('marks imported online orders up to a day delivered without touching stock or new orders', async () => {
    const order = (date: string) =>
      api('post', '/branch/sales', admin).send({
        patientId,
        saleType: 'online',
        date,
        items: [{ productId: toner, qty: '1' }],
        payments: [{ method: 'online', amount: '500', accountSheetId: bankSheet, date }],
      });
    const imported = await order('2026-09-02');
    const booked = await order('2026-09-03');
    expect([imported.status, booked.status]).toEqual([201, 201]);
    await AppDataSource.query(`UPDATE sales SET created_by = NULL WHERE id = $1`, [imported.body.data.id]);
    const stockBefore = await AppDataSource.query(`SELECT COUNT(*)::int AS n FROM stock_movements`);
    const statusOf = async (id: string) =>
      (
        (await AppDataSource.query(
          `SELECT delivery_status AS status, dispatched_on::text AS "dispatchedOn" FROM sales WHERE id = $1`,
          [id],
        )) as { status: string; dispatchedOn: string | null }[]
      )[0];

    const dry = await closeOldOnlineOrders(AppDataSource, '2026-09-30', { dryRun: true });
    expect(dry.closed).toBeGreaterThanOrEqual(1);
    expect((await statusOf(imported.body.data.id))?.status).toBe('pending');

    const done = await closeOldOnlineOrders(AppDataSource, '2026-09-30');
    expect(done.closed).toBe(dry.closed);
    expect(await statusOf(imported.body.data.id)).toEqual({
      status: 'delivered',
      dispatchedOn: '2026-09-02',
    });
    expect((await statusOf(booked.body.data.id))?.status).toBe('pending');
    expect(done.leftForScanning.map((o) => o.invoiceNo)).toContain(booked.body.data.invoiceNo);
    expect(await AppDataSource.query(`SELECT COUNT(*)::int AS n FROM stock_movements`)).toEqual(stockBefore);

    expect((await closeOldOnlineOrders(AppDataSource, '2026-09-30')).closed).toBe(0);
    await api('delete', `/branch/sales/${booked.body.data.id}`, admin).expect(204);
  });

  it('filters sales by the day they were entered', async () => {
    const list = (query: string) => request(app).get(`/api/v1/branch/sales?${query}`).set(bearer(owner));
    const every = await list('enteredFrom=2000-01-01&enteredTo=2099-12-31');
    expect(every.body.meta.total).toBeGreaterThan(0);
    const future = await list('enteredFrom=2099-01-01');
    expect(future.body.meta.total).toBe(0);
    const past = await list('enteredTo=2000-01-01');
    expect(past.body.meta.total).toBe(0);
  });

  it('lets Payments & Sales view every branch sale and approve its payments but change nothing else', async () => {
    const home = await createBranch({ code: 'APPR', name: 'Approver Branch' });
    const approver = await createStaff(fake, { role: 'payment_approver', branchId: home.id });
    const every = await api('get', '/branch/sales', owner);
    const seen = await api('get', '/branch/sales', approver);
    expect(seen.status).toBe(200);
    expect(seen.body.meta.total).toBe(every.body.meta.total);

    const oneBranch = await api('get', `/branch/sales?branchId=${ownerBranch}`, approver);
    const { id, invoiceNo } = oneBranch.body.data[0];
    const inBranch = `branchId=${ownerBranch}`;
    const found = await api('get', `/branch/sales?search=${invoiceNo}`, approver);
    expect(found.body.data.map((s: { id: string }) => s.id)).toContain(id);
    expect((await api('get', `/branch/sales/${id}?${inBranch}`, approver)).status).toBe(200);
    expect((await api('get', `/branch/trace/${invoiceNo}`, approver)).body.data.id).toBe(id);
    const colleague = await createStaff(fake, { role: 'sales', branchId: home.id });
    expect((await api('get', `/branch/trace/${invoiceNo}`, colleague)).status).toBe(404);

    const [waiting] = (await AppDataSource.query(
      `UPDATE sale_payments SET approved_at = NULL, approved_by = NULL
        WHERE id = (SELECT p.id FROM sale_payments p JOIN sales s ON s.id = p.sale_id
                     WHERE s.branch_id = $1 AND s.deleted_at IS NULL AND p.deleted_at IS NULL
                       AND s.delivery_status IS DISTINCT FROM 'cancelled' LIMIT 1)
        RETURNING sale_id AS "saleId"`,
      [ownerBranch],
    )) as { saleId: string }[][];
    const saleId = waiting?.[0]?.saleId as string;
    await AppDataSource.query(`UPDATE sales SET payment_status = 'awaiting_approval' WHERE id = $1`, [
      saleId,
    ]);
    const badge = async () =>
      (await api('get', '/branch/badges', approver)).body.data.salesAwaitingApproval as number;
    const before = await badge();
    expect(before).toBeGreaterThan(0);
    const approveAs = (who: { id: string }) =>
      api('post', `/branch/sales/${saleId}/payments/approve?${inBranch}`, who).send({});
    expect((await approveAs(colleague)).status).toBe(403);
    const approved = await approveAs(approver);
    expect(approved.status).toBe(200);
    expect(approved.body.data.payments.every((p: { approvedAt: string | null }) => p.approvedAt)).toBe(true);
    expect(await badge()).toBe(before - 1);
    expect((await approveAs(approver)).status).toBe(409);
    expect((await api('post', `/branch/sales/${saleId}/cancel?${inBranch}`, approver).send({})).status).toBe(
      403,
    );
    expect((await api('delete', `/branch/sales/${id}?${inBranch}`, approver)).status).toBe(403);
    expect((await api('get', '/branch/sales?deleted=true', approver)).status).toBe(403);
  });

  it('lets the warehouse keeper view the sales of every branch but change none', async () => {
    const warehouse = await createBranch({ code: 'MAINWH', name: 'Main Warehouse', kind: 'warehouse' });
    const keeper = await createStaff(fake, { role: 'warehouse_keeper', branchId: warehouse.id });
    const every = await api('get', '/branch/sales', owner);
    const seen = await api('get', '/branch/sales', keeper);
    expect(seen.status).toBe(200);
    expect(seen.body.meta.total).toBe(every.body.meta.total);
    expect(seen.body.meta.byBranch.length).toBeGreaterThan(0);

    const oneBranch = await api('get', `/branch/sales?branchId=${ownerBranch}`, keeper);
    expect(oneBranch.body.meta.total).toBeGreaterThan(0);
    const { id } = oneBranch.body.data[0];
    const inBranch = `branchId=${ownerBranch}`;
    expect((await api('get', `/branch/sales/${id}?${inBranch}`, keeper)).status).toBe(200);
    expect((await api('get', `/branch/sales/${id}/bill?${inBranch}`, keeper)).status).toBe(200);
    expect((await api('get', '/branch/sales/cities', keeper)).status).toBe(200);
    expect((await api('get', '/admin/branches/options', keeper)).status).toBe(200);
    expect((await api('get', '/branch/sales?deleted=true', keeper)).status).toBe(403);
    expect((await api('delete', `/branch/sales/${id}?${inBranch}`, keeper)).status).toBe(403);
    expect((await api('get', '/admin/branches', keeper)).status).toBe(403);
    expect((await api('get', '/admin/branches/options', frontDesk)).status).toBe(403);
  });

  it('lets staff with all-branches access view and edit the sales of every branch', async () => {
    const [lahore] = (await AppDataSource.query(`SELECT id FROM branches WHERE code = 'LHR'`)) as {
      id: string;
    }[];
    const desk = await createStaff(fake, { role: 'sales', branchId: lahore!.id });
    const plain = await createStaff(fake, { role: 'sales', branchId: lahore!.id });
    await AppDataSource.getRepository(StaffProfile).update(desk.id, { canBookAllBranches: true });
    const [moved] = (await AppDataSource.query(
      `UPDATE sales SET branch_id = (SELECT id FROM branches WHERE code = 'ISB')
        WHERE id = (SELECT id FROM sales WHERE deleted_at IS NULL ORDER BY created_at LIMIT 1)
        RETURNING id, branch_id AS "branchId"`,
    )) as [{ id: string; branchId: string }[], number];
    const sale = moved[0]!;
    const every = await api('get', '/branch/sales', owner);
    const seen = await api('get', '/branch/sales', desk);
    const own = await api('get', '/branch/sales', plain);
    const inBranch = `branchId=${sale.branchId}`;
    const { id } = sale;
    expect((await api('get', `/branch/sales/${id}?${inBranch}`, desk)).status).toBe(200);
    expect((await api('get', `/branch/sales/${id}?${inBranch}`, plain)).status).toBe(403);
    const withoutBranch = await api('get', `/branch/sales/${id}`, desk);
    expect(withoutBranch.status).toBe(200);
    expect(withoutBranch.body.data.id).toBe(id);
    expect((await api('get', `/branch/sales/${id}`, plain)).status).toBe(404);
    expect((await api('delete', `/branch/sales/${id}?${inBranch}`, plain)).status).toBe(403);
    expect((await api('patch', `/branch/sales/${id}?${inBranch}`, plain).send({ note: 'x' })).status).toBe(
      403,
    );
    expect((await api('patch', `/branch/sales/${id}`, plain).send({ note: 'x' })).status).toBe(404);
    const edited = await api('patch', `/branch/sales/${id}?${inBranch}`, desk).send({
      note: 'Edited from Lahore',
    });
    expect(edited.status).toBe(200);
    expect(edited.body.data.note).toBe('Edited from Lahore');
    const editedWithoutBranch = await api('patch', `/branch/sales/${id}`, desk).send({ note: 'Second edit' });
    expect(editedWithoutBranch.status).toBe(200);
    expect(editedWithoutBranch.body.data.note).toBe('Second edit');
    for (const lookup of ['/branch/products', '/branch/categories/options', '/branch/inventory/stock']) {
      const ownStatus = (await api('get', lookup, desk)).status;
      expect([lookup, (await api('get', `${lookup}?${inBranch}`, desk)).status]).toEqual([lookup, ownStatus]);
      expect([lookup, (await api('get', `${lookup}?${inBranch}`, plain)).status]).toEqual([lookup, 403]);
    }
    expect((await api('post', `/branch/sales?${inBranch}`, desk).send({})).status).toBe(403);
    await AppDataSource.query(`UPDATE sales SET branch_id = $1 WHERE id = $2`, [lahore!.id, id]);
    expect(seen.status).toBe(200);
    expect(seen.body.meta.total).toBe(every.body.meta.total);
    expect(own.body.meta.total).toBe(every.body.meta.total - 1);
  });

  it('accepts an approved overall discount whose percent was rounded to two decimals', async () => {
    const sale = (requestId: string, paid: string, phone: string) =>
      api('post', '/branch/sales', admin).send({
        patient: { name: 'Round Off', phone, city: 'Lahore' },
        saleType: 'office',
        autoDiscount: true,
        discountRequestId: requestId,
        items: [{ productId: serum, qty: '3' }],
        payments: [{ method: 'cash', amount: paid, accountSheetId: cashSheet }],
      });
    const rounded = await overallApproval(admin, '3000', '33.33');
    const res = await sale(rounded, '2000', '923331119991');
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ discountAmount: '1000.00', total: '2000.00' });
    await api('delete', `/branch/sales/${res.body.data.id}`, admin);
    const tooBig = await sale(await overallApproval(admin, '3000', '33.33'), '1990', '923331119992');
    expect(tooBig.status).toBe(422);
  });
});
