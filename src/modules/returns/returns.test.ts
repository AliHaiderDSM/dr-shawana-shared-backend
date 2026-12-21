import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';

const fake = installFakeSupabase();
const app = createApp();

describe('Sale returns and barcodes', () => {
  let admin: { id: string };
  let owner: { id: string };
  let ownerBranch: string;
  const owned = (method: 'post' | 'patch', path: string) =>
    request(app)
      [method](`/api/v1${path}${path.includes('?') ? '&' : '?'}branchId=${ownerBranch}`)
      .set(bearer(owner));
  const catalog = (path: string, body: object) => owned('post', path).send(body);
  let frontDesk: { id: string };
  let pharmacy: { id: string };
  let doctor: { id: string };
  let islamabadAdmin: { id: string };
  let serum: string;
  let toner: string;
  let cashSheet: string;
  let saleId: string;

  const api = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, who: { id: string }) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));

  async function stock(productId: string) {
    const res = await api('get', '/branch/inventory/stock?pageSize=100', admin);
    return res.body.data.find((r: { productId: string }) => r.productId === productId)?.quantity as string;
  }

  beforeAll(async () => {
    const lahore = await createBranch({ code: 'LHR', city: 'Lahore' });
    const islamabad = await createBranch({ code: 'ISB', city: 'Islamabad' });
    admin = await createStaff(fake, { role: 'branch_admin', branchId: lahore.id });
    owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    ownerBranch = lahore.id;
    frontDesk = await createStaff(fake, { role: 'team_manager', branchId: lahore.id });
    pharmacy = await createStaff(fake, { role: 'pharmacy', branchId: lahore.id });
    doctor = await createStaff(fake, { role: 'doctor', branchId: lahore.id });
    islamabadAdmin = await createStaff(fake, { role: 'branch_admin', branchId: islamabad.id });

    const categoryId = (await catalog('/branch/categories', { name: 'Skin' })).body.data.id;
    const product = async (name: string, barcode: string | null) => {
      const created = await catalog('/branch/products', { name, categoryId, barcode });
      await catalog(`/branch/products/${created.body.data.id}/purchases`, {
        date: '2026-09-01',
        quantity: '10',
        unitPrice: '1000',
      });
      return created;
    };
    serum = (await product('Serum', '8964000123456')).body.data.id;
    toner = (await product('Toner', null)).body.data.id;
    cashSheet = (
      await owned('post', '/branch/account-sheets').send({
        accountName: 'Cash',
        accountCode: 'C1',
        type: 'cash',
      })
    ).body.data.id;
    const patientId = (
      await api('post', '/branch/patients', frontDesk).send({
        name: 'Sana',
        phone: '923001112223',
        city: 'Lahore',
      })
    ).body.data.id;
    const sale = await api('post', '/branch/sales', frontDesk).send({
      patientId,
      date: '2026-09-10',
      saleType: 'office',
      items: [
        { productId: serum, qty: '3' },
        { productId: toner, qty: '2' },
      ],
      payments: [{ method: 'cash', amount: '4000', accountSheetId: cashSheet }],
    });
    expect(sale.status).toBe(201);
    saleId = sale.body.data.id;
    expect(sale.body.data.paymentStatus).toBe('partial');
  });

  it('finds products by their printed barcode and keeps barcodes unique per branch', async () => {
    const found = await api('get', '/branch/products/barcode/8964000123456', pharmacy);
    expect(found.status).toBe(200);
    expect(found.body.data).toMatchObject({ id: serum, barcode: '8964000123456' });
    expect((await api('get', '/branch/products/barcode/0000000000', admin)).status).toBe(404);
    expect((await api('get', '/branch/products/barcode/8964000123456', islamabadAdmin)).status).toBe(404);
    expect(
      (await owned('patch', `/branch/products/${toner}`).send({ barcode: '8964000123456' })).status,
    ).toBe(409);
    const search = await api('get', '/branch/products?search=89640001', admin);
    expect(search.body.data.map((p: { id: string }) => p.id)).toEqual([serum]);
  });

  it('shows what is still returnable and refuses returning more than was sold', async () => {
    const returnable = await api('get', `/branch/returns/sale/${saleId}/returnable`, frontDesk);
    expect(returnable.body.data).toMatchObject({ received: '4000.00', refunded: '0.00' });
    expect(returnable.body.data.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ productId: serum, sold: '3.000', returned: '0.000', returnable: '3.000' }),
      ]),
    );
    const tooMany = await api('post', '/branch/returns', frontDesk).send({
      saleId,
      reason: 'other',
      note: 'Customer changed mind',
      items: [{ productId: serum, qty: '4' }],
    });
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.error.details.items[0]).toMatchObject({ returnable: '3.000', requested: '4.000' });
    const tooMuchRefund = await api('post', '/branch/returns', frontDesk).send({
      saleId,
      reason: 'other',
      note: 'Customer changed mind',
      items: [{ productId: serum, qty: '1' }],
      refund: { amount: '5000', method: 'cash', accountSheetId: cashSheet },
    });
    expect(tooMuchRefund.status).toBe(422);
  });

  it('holds returned stock until inspection, then restocks, writes off or sends back each item', async () => {
    const created = await api('post', '/branch/returns', frontDesk).send({
      saleId,
      reason: 'other',
      note: 'Box crushed in transit',
      items: [
        { productId: serum, qty: '2' },
        { productId: toner, qty: '2' },
      ],
      refund: { amount: '1500', method: 'cash', accountSheetId: cashSheet, date: '2026-09-12' },
    });
    expect(created.status).toBe(201);
    const ret = created.body.data;
    expect(ret).toMatchObject({ status: 'pending', totalQty: '4.000', refundAmount: '1500.00' });
    expect(ret.returnNo).toBe('LHR-RET-000001');
    expect(await stock(serum)).toBe('7.000');
    const listed = (await api('get', '/branch/sales?pageSize=100', admin)).body;
    const row = listed.data.find((s: { id: string }) => s.id === saleId);
    expect(row.refund).toBe('1500.00');
    expect(row).toMatchObject({ returns: 1, returnedQty: '4.000', enteredBy: expect.any(String) });
    expect(row.netAmount).toBe(row.total);
    expect(listed.meta.totals.refund).toBe('1500.00');
    expect(listed.meta.totals.net).toBe(listed.meta.totals.total);

    expect(
      (await api('post', '/branch/returns', pharmacy).send({ saleId, reason: 'other', items: [] })).status,
    ).toBe(403);
    expect((await api('get', '/branch/returns', doctor)).status).toBe(403);
    expect((await api('get', `/branch/returns/${ret.id}`, islamabadAdmin)).status).toBe(404);

    const serumItem = ret.items.find((i: { productId: string }) => i.productId === serum);
    const tonerItem = ret.items.find((i: { productId: string }) => i.productId === toner);
    const restocked = await api(
      'post',
      `/branch/returns/${ret.id}/items/${serumItem.id}/resolve`,
      pharmacy,
    ).send({
      disposition: 'restocked',
    });
    expect(restocked.status).toBe(200);
    expect(restocked.body.data.status).toBe('pending');
    expect(await stock(serum)).toBe('9.000');
    expect(
      (
        await api('post', `/branch/returns/${ret.id}/items/${serumItem.id}/resolve`, admin).send({
          disposition: 'damaged',
        })
      ).status,
    ).toBe(409);

    const damaged = await api('post', `/branch/returns/${ret.id}/items/${tonerItem.id}/resolve`, admin).send({
      disposition: 'damaged',
      note: 'Leaking',
    });
    expect(damaged.body.data.status).toBe('completed');
    expect(damaged.body.data.items.find((i: { id: string }) => i.id === tonerItem.id)).toMatchObject({
      disposition: 'damaged',
      resolutionNote: 'Leaking',
    });
    expect(await stock(toner)).toBe('8.000');
    expect((await api('delete', `/branch/returns/${ret.id}`, admin)).status).toBe(409);

    const remaining = await api('get', `/branch/returns/sale/${saleId}/returnable`, admin);
    expect(remaining.body.data).toMatchObject({ refunded: '1500.00' });
    expect(remaining.body.data.items.find((i: { productId: string }) => i.productId === serum)).toMatchObject(
      { returnable: '1.000' },
    );
  });

  it('records refunds as money leaving the account', async () => {
    const rows: { source: string; debit: string; credit: string }[] = await AppDataSource.query(
      `SELECT source, debit::text, credit::text FROM account_movements WHERE account_sheet_id = $1 ORDER BY source`,
      [cashSheet],
    );
    expect(rows).toEqual([
      { source: 'sale_payment', debit: '4000.00', credit: '0.00' },
      { source: 'sale_refund', debit: '0.00', credit: '1500.00' },
    ]);
  });

  it('keeps sales with returns intact and deletes a return that was never inspected', async () => {
    expect(
      (await api('patch', `/branch/sales/${saleId}`, admin).send({ items: [{ productId: serum, qty: '1' }] }))
        .status,
    ).toBe(409);
    expect((await api('delete', `/branch/sales/${saleId}`, admin)).status).toBe(409);

    const second = await api('post', '/branch/returns', frontDesk).send({
      saleId,
      reason: 'other',
      note: 'Second return',
      items: [{ productId: serum, qty: '1' }],
    });
    expect(second.body.data.returnNo).toBe('LHR-RET-000002');
    const withRefund = await api('put', `/branch/returns/${second.body.data.id}/refund`, frontDesk).send({
      refund: { amount: '2500', method: 'cash', accountSheetId: cashSheet },
    });
    expect(withRefund.body.data.refundAmount).toBe('2500.00');
    const tooMuch = await api('put', `/branch/returns/${second.body.data.id}/refund`, frontDesk).send({
      refund: { amount: '2501', method: 'cash', accountSheetId: cashSheet },
    });
    expect(tooMuch.status).toBe(422);
    const cleared = await api('put', `/branch/returns/${second.body.data.id}/refund`, frontDesk).send({
      refund: null,
    });
    expect(cleared.body.data).toMatchObject({ refundAmount: '0.00', refundMethod: null });

    const list = await api('get', '/branch/returns?status=pending&reason=other', admin);
    expect(list.body.data.map((r: { id: string }) => r.id)).toEqual([second.body.data.id]);
    expect((await api('get', '/branch/returns?disposition=damaged', admin)).body.meta.total).toBe(1);
    expect((await api('get', '/branch/returns?search=LHR-RET-000002', admin)).body.meta.total).toBe(1);

    expect((await api('delete', `/branch/returns/${second.body.data.id}`, frontDesk)).status).toBe(403);
    expect((await api('delete', `/branch/returns/${second.body.data.id}`, admin)).status).toBe(204);
    expect(await stock(serum)).toBe('9.000');
  });

  it('values each unit after its product discount and its price share of the overall discount', async () => {
    const sale = await request(app)
      .post(`/api/v1/branch/sales?branchId=${ownerBranch}`)
      .set(bearer(owner))
      .send({
        patient: { name: 'Hina', phone: '923004445556', city: 'Lahore' },
        saleType: 'office',
        discountPercent: '10',
        items: [
          { productId: serum, qty: '2', discountPercent: '20' },
          { productId: toner, qty: '1' },
        ],
        payments: [{ method: 'cash', amount: '1', accountSheetId: cashSheet }],
      });
    expect(sale.status).toBe(201);
    const { subtotal, total, items } = sale.body.data as {
      subtotal: string;
      total: string;
      items: { productId: string; qty: string; lineTotal: string }[];
    };
    const kept = Number(total) / Number(subtotal);
    const expected = (productId: string) => {
      const line = items.find((i) => i.productId === productId)!;
      return ((Number(line.lineTotal) / Number(line.qty)) * kept).toFixed(2);
    };
    const returnable = (await api('get', `/branch/returns/sale/${sale.body.data.id}/returnable`, admin)).body
      .data;
    expect(returnable.discountPercent).toBe('10.00');
    const price = (productId: string) =>
      returnable.items.find((i: { productId: string }) => i.productId === productId).unitPrice;
    expect(price(serum)).toBe(expected(serum));
    expect(price(toner)).toBe(expected(toner));
    expect(Number(price(serum)) * 2 + Number(price(toner))).toBeCloseTo(Number(total), 1);
  });

  it('sends a damaged item to the lab, which repairs it back into stock or removes it', async () => {
    const warehouse = await createBranch({ code: 'WHL', kind: 'warehouse' });
    const lab = await createStaff(fake, { role: 'lab_officer', branchId: warehouse.id });
    const sale = await api('post', '/branch/sales', frontDesk).send({
      patient: { name: 'Lubna', phone: '923007778889', city: 'Lahore' },
      saleType: 'office',
      items: [
        { productId: serum, qty: '1' },
        { productId: toner, qty: '1' },
      ],
      payments: [{ method: 'cash', amount: '2000', accountSheetId: cashSheet }],
    });
    expect(sale.status).toBe(201);
    const serumBefore = Number(await stock(serum));
    const tonerBefore = Number(await stock(toner));
    const ret = (
      await api('post', '/branch/returns', frontDesk).send({
        saleId: sale.body.data.id,
        reason: 'damaged',
        note: 'Damaged on arrival',
        items: [
          { productId: serum, qty: '1' },
          { productId: toner, qty: '1' },
        ],
      })
    ).body.data;
    const itemOf = (productId: string) =>
      ret.items.find((i: { productId: string }) => i.productId === productId);
    expect(
      (
        await api('post', `/branch/returns/${ret.id}/items/${itemOf(serum).id}/resolve`, admin).send({
          disposition: 'expired',
        })
      ).status,
    ).toBe(400);
    for (const productId of [serum, toner]) {
      const sent = await api(
        'post',
        `/branch/returns/${ret.id}/items/${itemOf(productId).id}/resolve`,
        admin,
      ).send({
        disposition: 'lab',
        note: 'Cap broken',
      });
      expect(sent.status).toBe(200);
      expect(sent.body.data.status).toBe('pending');
    }
    expect(
      (
        await api('post', `/branch/returns/${ret.id}/items/${itemOf(serum).id}/resolve`, admin).send({
          disposition: 'restocked',
        })
      ).status,
    ).toBe(409);

    expect((await api('get', '/branch/lab-returns', admin)).status).toBe(403);
    const waiting = (await api('get', '/branch/lab-returns', lab)).body.data;
    expect(waiting.map((i: { id: string }) => i.id).sort()).toEqual(
      [itemOf(serum).id, itemOf(toner).id].sort(),
    );
    expect(waiting[0]).toMatchObject({ returnNo: ret.returnNo, branch: { code: 'LHR' }, note: 'Cap broken' });
    expect((await api('get', '/branch/badges', lab)).body.data.labReturns).toBe(2);

    const decide = (productId: string, outcome: string, who: { id: string } = lab) =>
      api('post', `/branch/lab-returns/${itemOf(productId).id}/decide`, who).send({
        outcome,
        note: 'Checked',
      });
    expect((await decide(serum, 'restocked', admin)).status).toBe(403);
    expect((await decide(serum, 'restocked')).status).toBe(200);
    expect(Number(await stock(serum))).toBe(serumBefore + 1);
    const removed = await decide(toner, 'damaged');
    expect(removed.body.data.status).toBe('completed');
    expect(removed.body.data.items.find((i: { productId: string }) => i.productId === toner)).toMatchObject({
      disposition: 'damaged',
      resolutionNote: 'Cap broken · Lab: Checked',
    });
    expect(Number(await stock(toner))).toBe(tonerBefore);
    expect((await decide(toner, 'restocked')).status).toBe(409);

    expect((await api('get', '/branch/lab-returns', lab)).body.data).toEqual([]);
    const done = (await api('get', '/branch/lab-returns?status=done', lab)).body.data;
    expect(done.map((i: { disposition: string }) => i.disposition).sort()).toEqual(['damaged', 'restocked']);
  });

  it('takes an item that never came back off the return, and keeps the sale as delivered', async () => {
    const sale = await api('post', '/branch/sales', frontDesk).send({
      patient: { name: 'Rabia', phone: '923009990001', city: 'Lahore' },
      saleType: 'office',
      items: [
        { productId: serum, qty: '1' },
        { productId: toner, qty: '1' },
      ],
      payments: [{ method: 'cash', amount: '1', accountSheetId: cashSheet }],
    });
    expect(sale.status).toBe(201);
    const soldId = sale.body.data.id as string;
    const created = await api('post', '/branch/returns', frontDesk).send({
      saleId: soldId,
      reason: 'other',
      note: 'Parcel came back',
      items: [
        { productId: serum, qty: '1' },
        { productId: toner, qty: '1' },
      ],
    });
    expect(created.status).toBe(201);
    const ret = created.body.data;
    const itemOf = (productId: string) =>
      ret.items.find((i: { productId: string }) => i.productId === productId).id as string;
    const notReceived = (itemId: string, who = admin) =>
      api('delete', `/branch/returns/${ret.id}/items/${itemId}`, who);

    await api('post', `/branch/returns/${ret.id}/items/${itemOf(serum)}/resolve`, admin).send({
      disposition: 'restocked',
    });
    await AppDataSource.query(
      `UPDATE sales SET sale_type = 'online', delivery_status = 'returned', delivered_on = NULL WHERE id = $1`,
      [soldId],
    );
    const tonerStock = await stock(toner);
    expect((await notReceived(itemOf(toner), frontDesk)).status).toBe(403);
    expect((await notReceived(itemOf(serum))).status).toBe(409);
    expect(
      (await api('delete', `/branch/returns/${ret.id}/items/${itemOf(toner)}`, islamabadAdmin)).status,
    ).toBe(404);

    const kept = await notReceived(itemOf(toner));
    expect(kept.status).toBe(200);
    expect(kept.body.data).toMatchObject({ status: 'completed', totalQty: '1.000' });
    expect(kept.body.data.items.map((i: { productId: string }) => i.productId)).toEqual([serum]);
    expect(await stock(toner)).toBe(tonerStock);
    const [after] = await AppDataSource.query(
      `SELECT delivery_status AS status, delivered_on IS NOT NULL AS dated FROM sales WHERE id = $1`,
      [soldId],
    );
    expect(after).toEqual({ status: 'delivered', dated: true });
    const left = await api('get', `/branch/returns/sale/${soldId}/returnable`, admin);
    expect(left.body.data.items.find((i: { productId: string }) => i.productId === toner)).toMatchObject({
      returned: '0.000',
      returnable: '1.000',
    });

    const only = await api('post', '/branch/returns', frontDesk).send({
      saleId: soldId,
      reason: 'other',
      note: 'Wrong entry',
      items: [{ productId: toner, qty: '1' }],
    });
    const gone = await api(
      'delete',
      `/branch/returns/${only.body.data.id}/items/${only.body.data.items[0].id}`,
      admin,
    );
    expect(gone.status).toBe(204);
    expect((await api('get', `/branch/returns/${only.body.data.id}`, admin)).status).toBe(404);
  });
});
