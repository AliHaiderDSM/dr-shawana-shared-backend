import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';

const fake = installFakeSupabase();
const app = createApp();

describe('Exchanges of an online order for other products', () => {
  let admin: { id: string };
  let owner: { id: string };
  let teamManager: { id: string };
  let dispatcher: { id: string };
  let islamabadAdmin: { id: string };
  let lahoreId: string;
  let serum: string;
  let toner: string;
  let cream: string;
  let cashSheet: string;
  let patientId: string;
  let serials: string[];
  let saleId: string;
  let invoiceNo: string;

  const api = (
    method: 'get' | 'post' | 'patch' | 'put' | 'delete',
    path: string,
    who: { id: string } = admin,
  ) => request(app)[method](`/api/v1${path}`).set(bearer(who));
  const catalog = (path: string, body: object) =>
    request(app).post(`/api/v1${path}?branchId=${lahoreId}`).set(bearer(owner)).send(body);
  const approvePayments = (id: string) =>
    AppDataSource.query(`UPDATE sale_payments SET approved_at = now() WHERE sale_id = $1`, [id]);

  beforeAll(async () => {
    const lahore = await createBranch({ code: 'LHR', city: 'Lahore' });
    const islamabad = await createBranch({ code: 'ISB', city: 'Islamabad' });
    lahoreId = lahore.id;
    admin = await createStaff(fake, { role: 'branch_admin', branchId: lahore.id });
    owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    teamManager = await createStaff(fake, { role: 'team_manager', branchId: lahore.id });
    dispatcher = await createStaff(fake, { role: 'dispatcher', branchId: lahore.id });
    islamabadAdmin = await createStaff(fake, { role: 'branch_admin', branchId: islamabad.id });
    cashSheet = (
      await catalog('/branch/account-sheets', { accountName: 'Cash', accountCode: 'CASH', type: 'cash' })
    ).body.data.id;
    const categoryId = (await catalog('/branch/categories', { name: 'Skin' })).body.data.id;
    serum = (await catalog('/branch/products', { name: 'Serum', categoryId, salePrice: '1000' })).body.data
      .id;
    toner = (await catalog('/branch/products', { name: 'Toner', categoryId, salePrice: '500' })).body.data.id;
    cream = (await catalog('/branch/products', { name: 'Cream', categoryId, salePrice: '800' })).body.data.id;
    const stockIn = await api('post', '/branch/stock-ins').send({
      date: '2026-09-01',
      items: [
        {
          productId: serum,
          qty: '3',
          unitCost: '400',
          batch: 'S-1',
          expiryDate: '2028-09-01',
          labels: 'generate',
        },
        { productId: toner, qty: '10', unitCost: '200', batch: 'T-1', expiryDate: '2028-09-01' },
        { productId: cream, qty: '10', unitCost: '300', batch: 'C-1', expiryDate: '2028-09-01' },
      ],
    });
    expect(stockIn.status).toBe(201);
    const pieces = await api('get', `/branch/inventory/items?pageSize=100&productId=${serum}`);
    serials = (pieces.body.data as { serial: string }[]).map((p) => p.serial).sort();
    patientId = (
      await api('post', '/branch/patients', teamManager).send({
        name: 'Sana',
        phone: '923001112223',
        city: 'Lahore',
      })
    ).body.data.id;
    const sale = await api('post', '/branch/sales', teamManager).send({
      patientId,
      date: '2026-10-01',
      saleType: 'online',
      items: [
        { productId: serum, qty: '1' },
        { productId: toner, qty: '1' },
      ],
      payments: [{ method: 'cash', amount: '1500', accountSheetId: cashSheet, date: '2026-10-01' }],
    });
    expect(sale.status).toBe(201);
    saleId = sale.body.data.id;
    invoiceNo = sale.body.data.invoiceNo;
    await approvePayments(saleId);
    const sent = await api('post', `/branch/sales/${saleId}/dispatch`, dispatcher).send({
      date: '2026-10-02',
      serials: [serials[0]],
    });
    expect(sent.status).toBe(200);
  });

  it('prices the products sent back at what was paid and the new ones at their price', async () => {
    const exchangeable = await api('get', `/branch/sales/${saleId}/exchangeable`);
    expect(exchangeable.status).toBe(200);
    expect(exchangeable.body.data.allowed).toBe(true);
    const tonerLine = exchangeable.body.data.items.find((i: { productId: string }) => i.productId === toner);
    expect(tonerLine).toMatchObject({ exchangeable: '1.000', unitPrice: '500.00', trackSerials: false });
    const serumLine = exchangeable.body.data.items.find((i: { productId: string }) => i.productId === serum);
    expect(serumLine).toMatchObject({ trackSerials: true, serials: [serials[0]] });

    const quote = await api('post', `/branch/sales/${saleId}/exchanges/quote`).send({
      returned: [{ productId: toner, qty: '1' }],
      given: [{ productId: cream, qty: '1' }],
    });
    expect(quote.status).toBe(200);
    expect(quote.body.data).toMatchObject({
      returnedValue: '500.00',
      givenValue: '800.00',
      difference: '300.00',
    });
    const tooMany = await api('post', `/branch/sales/${saleId}/exchanges/quote`).send({
      returned: [{ productId: toner, qty: '2' }],
      given: [{ productId: cream, qty: '1' }],
    });
    expect(tooMany.status).toBe(422);
  });

  it('exchanges for a dearer product after the Super Admin approves: return, refund and a new paid sale', async () => {
    const body = {
      note: 'Patient wants cream instead of toner',
      returned: [{ productId: toner, qty: '1' }],
      given: [{ productId: cream, qty: '1' }],
      method: 'cash',
      accountSheetId: cashSheet,
    };
    expect((await api('post', `/branch/sales/${saleId}/exchanges`, teamManager).send(body)).status).toBe(403);
    expect((await api('post', `/branch/sales/${saleId}/exchanges`, islamabadAdmin).send(body)).status).toBe(
      404,
    );
    const unpaid = await api('post', `/branch/sales/${saleId}/exchanges`).send(body);
    expect(unpaid.status).toBe(400);
    expect(unpaid.body.error.message).toContain('300.00 more');
    expect(
      (await api('post', `/branch/sales/${saleId}/exchanges`).send({ ...body, refundDifference: true }))
        .status,
    ).toBe(400);

    const created = await api('post', `/branch/sales/${saleId}/exchanges`).send({
      ...body,
      extraPayment: { method: 'cash', accountSheetId: cashSheet },
    });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    expect(created.body.data).toMatchObject({
      exchangeNo: `${invoiceNo}-EX1`,
      status: 'pending_approval',
      returnedValue: '500.00',
      givenValue: '800.00',
      difference: '300.00',
      settlement: { transfer: '500.00', extra: '300.00', cashBack: '0.00', refund: '500.00' },
      saleReturnId: null,
      newSaleId: null,
    });
    expect(created.body.data.returned[0]).toMatchObject({ productId: toner, qty: '1.000', total: '500.00' });
    expect(created.body.data.given[0]).toMatchObject({ productId: cream, qty: '1.000', total: '800.00' });

    const left = await api('get', `/branch/sales/${saleId}/exchangeable`);
    expect(left.body.data.items.find((i: { productId: string }) => i.productId === toner).exchangeable).toBe(
      '0.000',
    );
    expect((await api('post', `/admin/exchanges/${id}/approve`).send({})).status).toBe(403);

    const approved = await api('post', `/admin/exchanges/${id}/approve`, owner).send({ note: 'OK' });
    expect(approved.status).toBe(200);
    expect(approved.body.data.status).toBe('approved');
    const { saleReturnId, newSaleId, returnNo, newInvoiceNo } = approved.body.data;
    expect(returnNo).toMatch(/^LHR-RET-/);
    expect(newInvoiceNo).toMatch(/^LHR-/);

    const ret = await api('get', `/branch/returns/${saleReturnId}`);
    expect(ret.body.data).toMatchObject({ reason: 'exchange', refundAmount: '500.00', saleId });
    expect(ret.body.data.items[0]).toMatchObject({ productId: toner, qty: '1.000', disposition: 'pending' });

    const newSale = await api('get', `/branch/sales/${newSaleId}`);
    expect(newSale.body.data).toMatchObject({
      saleType: 'online',
      total: '800.00',
      received: '800.00',
      deliveryStatus: 'pending',
    });
    expect(newSale.body.data.note).toContain(`${invoiceNo}-EX1`);
    const payments = newSale.body.data.payments as { amount: string; approvedAt: string | null }[];
    expect(payments.find((p) => p.amount === '500.00')!.approvedAt).not.toBeNull();
    expect(payments.find((p) => p.amount === '300.00')!.approvedAt).toBeNull();

    expect((await api('post', `/admin/exchanges/${id}/reject`, owner).send({ note: 'late' })).status).toBe(
      409,
    );
    expect((await api('delete', `/branch/exchanges/${id}`)).status).toBe(409);
  });

  it('refunds the difference of a cheaper product when asked, and needs the labels sent back', async () => {
    const body = {
      note: 'Patient wants toner instead of serum',
      returned: [{ productId: serum, qty: '1' }],
      given: [{ productId: toner, qty: '1' }],
      method: 'cash',
      accountSheetId: cashSheet,
      refundDifference: true,
    };
    const noLabel = await api('post', `/branch/sales/${saleId}/exchanges`).send(body);
    expect(noLabel.status).toBe(422);
    const wrongLabel = await api('post', `/branch/sales/${saleId}/exchanges`).send({
      ...body,
      returned: [{ productId: serum, qty: '1', serials: [serials[1]] }],
    });
    expect(wrongLabel.status).toBe(400);
    const withExtra = await api('post', `/branch/sales/${saleId}/exchanges`).send({
      ...body,
      returned: [{ productId: serum, qty: '1', serials: [serials[0]] }],
      extraPayment: { method: 'cash', accountSheetId: cashSheet },
    });
    expect(withExtra.status).toBe(400);

    const created = await api('post', `/branch/sales/${saleId}/exchanges`).send({
      ...body,
      returned: [{ productId: serum, qty: '1', serials: [serials[0]] }],
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      exchangeNo: `${invoiceNo}-EX2`,
      difference: '-500.00',
      settlement: { transfer: '500.00', extra: '0.00', cashBack: '500.00', refund: '1000.00' },
    });
    expect(created.body.data.returned[0].serials).toEqual([serials[0]]);

    const id = created.body.data.id as string;
    expect((await api('post', `/admin/exchanges/${id}/reject`, owner).send({})).status).toBe(400);
    const rejected = await api('post', `/admin/exchanges/${id}/reject`, owner).send({ note: 'Not allowed' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data).toMatchObject({ status: 'rejected', decisionNote: 'Not allowed' });

    const again = await api('post', `/branch/sales/${saleId}/exchanges`).send({
      ...body,
      refundDifference: false,
      returned: [{ productId: serum, qty: '1', serials: [serials[0]] }],
    });
    expect(again.status).toBe(201);
    expect(again.body.data.settlement).toMatchObject({ refund: '500.00', cashBack: '0.00' });
    const list = await api('get', `/branch/exchanges?saleId=${saleId}&status=pending_approval`);
    expect(list.body.data.map((e: { id: string }) => e.id)).toEqual([again.body.data.id]);
    expect((await api('get', '/branch/exchanges', islamabadAdmin)).body.data).toHaveLength(0);
    expect((await api('delete', `/branch/exchanges/${again.body.data.id}`)).status).toBe(204);
  });

  it('returns labelled products sold without a label by quantity, and takes the expired reason', async () => {
    const sale = await api('post', '/branch/sales', teamManager).send({
      patientId,
      saleType: 'office',
      items: [{ productId: serum, qty: '1' }],
      serials: [serials[1]],
      payments: [{ method: 'cash', amount: '1000', accountSheetId: cashSheet }],
    });
    expect(sale.status).toBe(201);
    const id = sale.body.data.id as string;
    const body = {
      saleId: id,
      reason: 'expired',
      note: 'Expired with the patient',
      items: [{ productId: serum, qty: '1' }],
    };
    const labelled = await api('get', `/branch/returns/sale/${id}/returnable`);
    expect(labelled.body.data.items[0]).toMatchObject({ trackSerials: true, unlabelled: '0.000' });
    expect((await api('post', '/branch/returns', teamManager).send(body)).status).toBe(422);

    await AppDataSource.query(
      `UPDATE inventory_items SET status = 'in_stock', sale_id = NULL WHERE serial = $1`,
      [serials[1]],
    );
    const unlabelled = await api('get', `/branch/returns/sale/${id}/returnable`);
    expect(unlabelled.body.data.items[0]).toMatchObject({
      trackSerials: true,
      unlabelled: '1.000',
      serials: [],
    });
    expect(
      (
        await api('post', '/branch/returns', teamManager).send({
          ...body,
          items: [{ productId: serum, qty: '2' }],
        })
      ).status,
    ).toBe(422);
    const created = await api('post', '/branch/returns', teamManager).send(body);
    expect(created.status).toBe(201);
    expect(created.body.data.reason).toBe('expired');
    expect(created.body.data.items).toEqual([
      expect.objectContaining({ productId: serum, qty: '1.000', disposition: 'pending' }),
    ]);
  });

  it('does not exchange office sales', async () => {
    const office = await api('post', '/branch/sales', teamManager).send({
      patientId,
      saleType: 'office',
      items: [{ productId: toner, qty: '1' }],
      payments: [{ method: 'cash', amount: '500', accountSheetId: cashSheet }],
    });
    expect(office.status).toBe(201);
    const exchangeable = await api('get', `/branch/sales/${office.body.data.id}/exchangeable`);
    expect(exchangeable.body.data).toMatchObject({ allowed: false, items: [] });
    const created = await api('post', `/branch/sales/${office.body.data.id}/exchanges`).send({
      note: 'x',
      returned: [{ productId: toner, qty: '1' }],
      given: [{ productId: cream, qty: '1' }],
      method: 'cash',
      accountSheetId: cashSheet,
      extraPayment: { method: 'cash', accountSheetId: cashSheet },
    });
    expect(created.status).toBe(409);
  });
});
