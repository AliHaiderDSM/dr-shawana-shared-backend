import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';

const fake = installFakeSupabase();
const app = createApp();

describe('GDN day-end report', () => {
  let dispatcher: { id: string };
  let lahoreDesk: { id: string };
  let lahoreAdmin: { id: string };
  let superAdmin: { id: string };
  let dispatchId: string;
  let lahoreId: string;
  let patientId: string;
  let seq = 0;

  const order = async (date: string, extra: { dispatchedOn?: string; cancelledOn?: string } = {}) => {
    seq += 1;
    const status = extra.dispatchedOn ? 'delivered' : extra.cancelledOn ? 'cancelled' : 'pending';
    await AppDataSource.query(
      `INSERT INTO sales (branch_id, invoice_seq, invoice_no, patient_id, sale_type, city, date, subtotal, total, received, remaining,
                          delivery_status, fulfillment_branch_id, dispatched_on, delivered_on, gdn_no, cancelled_on)
       VALUES ($1, $2, $3, $4, 'online', 'Lahore', $5, 1000, 1000, 600, 400, $6, $7, $8, $8, $9, $10)`,
      [
        lahoreId,
        seq,
        `LHR-${String(seq).padStart(6, '0')}`,
        patientId,
        date,
        status,
        dispatchId,
        extra.dispatchedOn ?? null,
        extra.dispatchedOn ? `DSP-GDN-${String(seq).padStart(6, '0')}` : null,
        extra.cancelledOn ?? null,
      ],
    );
  };

  const counterSale = async (date: string) => {
    seq += 1;
    await AppDataSource.query(
      `INSERT INTO sales (branch_id, invoice_seq, invoice_no, patient_id, sale_type, city, date, subtotal, total, gdn_no)
       VALUES ($1, $2, $3, $4, 'office', 'Lahore', $5, 500, 500, $6)`,
      [
        lahoreId,
        seq,
        `LHR-${String(seq).padStart(6, '0')}`,
        patientId,
        date,
        `LHR-GDN-${String(seq).padStart(6, '0')}`,
      ],
    );
  };

  const report = (who: { id: string }, date: string) =>
    request(app).get(`/api/v1/branch/sales/gdn-report?date=${date}`).set(bearer(who));

  beforeAll(async () => {
    dispatchId = (await createBranch({ code: 'DSP', name: 'Leading Pharma', kind: 'dispatch' })).id;
    lahoreId = (await createBranch({ code: 'LHR', name: 'Lahore' })).id;
    dispatcher = await createStaff(fake, { role: 'dispatcher', branchId: dispatchId });
    lahoreDesk = await createStaff(fake, { role: 'team_manager', branchId: lahoreId });
    lahoreAdmin = await createStaff(fake, { role: 'branch_admin', branchId: lahoreId });
    superAdmin = await createStaff(fake, { role: 'super_admin', branchId: null });
    patientId = (
      await request(app)
        .post('/api/v1/branch/patients')
        .set(bearer(lahoreDesk))
        .send({ name: 'Sana', phone: '923001112223', city: 'Lahore' })
    ).body.data.id;

    for (let i = 0; i < 3; i += 1) await order('2026-10-20', { dispatchedOn: '2026-10-20' });
    for (let i = 0; i < 6; i += 1) await order('2026-10-20', { dispatchedOn: '2026-10-21' });
    await order('2026-10-20', { cancelledOn: '2026-10-21' });
    for (let i = 0; i < 2; i += 1) await order('2026-10-21', { dispatchedOn: '2026-10-21' });
    for (let i = 0; i < 2; i += 1) await order('2026-10-21');
    for (let i = 0; i < 3; i += 1) await counterSale('2026-10-21');
    await counterSale('2026-10-20');
  });

  it('shows the first day: 10 booked, 3 sent, 7 carried to the next day', async () => {
    const res = await report(dispatcher, '2026-10-20');
    expect(res.status).toBe(200);
    expect(res.body.data.branch).toMatchObject({ name: 'Leading Pharma', dispatch: true });
    expect(res.body.data.summary).toMatchObject({
      opening: 0,
      newOrders: 10,
      dispatched: 3,
      dispatchedFromOpening: 0,
      dispatchedFromNew: 3,
      cancelled: 0,
      closing: 7,
      closingAmount: '7000.00',
      oldestPending: '2026-10-20',
    });
    const sent = res.body.data.orders.filter((o: { status: string }) => o.status === 'dispatched');
    expect(sent[0]).toMatchObject({
      gdnNo: expect.stringMatching(/GDN/),
      customer: { name: 'Sana' },
      bookedAt: { code: 'LHR' },
      total: '1000.00',
      received: '600.00',
      remaining: '400.00',
      returned: false,
    });
  });

  it('shows the next day with the earlier orders apart from the new ones', async () => {
    const { summary, orders } = (await report(dispatcher, '2026-10-21')).body.data;
    expect(summary).toMatchObject({
      opening: 7,
      newOrders: 4,
      dispatched: 8,
      dispatchedFromOpening: 6,
      dispatchedFromNew: 2,
      cancelled: 1,
      closing: 2,
      closingFromOpening: 0,
    });
    const early = orders.find(
      (o: { fromBefore: boolean; status: string }) => o.fromBefore && o.status === 'dispatched',
    );
    expect(early).toMatchObject({ date: '2026-10-20', dispatchedOn: '2026-10-21', waitingDays: 1 });
    expect(Number.isNaN(Date.parse(early.enteredAt))).toBe(false);

    const third = (await report(dispatcher, '2026-10-22')).body.data.summary;
    expect(third).toMatchObject({
      opening: 2,
      newOrders: 0,
      dispatched: 0,
      closing: 2,
      closingFromOpening: 2,
    });
  });

  it('covers a period: opening before it, dispatched within it, closing at its end', async () => {
    const period = (q: string) =>
      request(app).get(`/api/v1/branch/sales/gdn-report?${q}`).set(bearer(dispatcher));
    const res = await period('from=2026-10-20&to=2026-10-21');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ from: '2026-10-20', to: '2026-10-21' });
    expect(res.body.data.summary).toMatchObject({
      opening: 0,
      newOrders: 14,
      dispatched: 11,
      cancelled: 1,
      closing: 2,
    });
    const later = (await period('from=2026-10-21&to=2026-10-31')).body.data.summary;
    expect(later).toMatchObject({ opening: 7, newOrders: 4, dispatched: 8, cancelled: 1, closing: 2 });
    expect((await period('from=2026-10-22&to=2026-10-21')).status).toBe(400);
  });

  it('lets the Super Admin open any branch report', async () => {
    const res = await request(app)
      .get(`/api/v1/branch/sales/gdn-report?date=2026-10-21&branchId=${dispatchId}`)
      .set(bearer(superAdmin));
    expect(res.body).toBeDefined();
    expect(res.status).toBe(200);
    expect(res.body.data.summary.opening).toBe(7);
  });

  it('adds the office sales of a branch, each handed over with its own GDN on the day', async () => {
    const at = (type: string) =>
      request(app)
        .get(`/api/v1/branch/sales/gdn-report?date=2026-10-21&branchId=${lahoreId}&type=${type}`)
        .set(bearer(superAdmin));
    const office = (await at('office')).body.data;
    expect(office.type).toBe('office');
    expect(office.summary).toMatchObject({
      office: 3,
      officeAmount: '1500.00',
      opening: 0,
      newOrders: 3,
      dispatched: 3,
      closing: 0,
    });
    expect(office.orders[0]).toMatchObject({
      saleType: 'office',
      status: 'dispatched',
      dispatchedOn: '2026-10-21',
      gdnNo: expect.stringMatching(/^LHR-GDN-/),
    });
    const all = (await at('all')).body.data.summary;
    expect(all).toMatchObject({ office: 3, opening: 7, newOrders: 7, dispatched: 11, closing: 2 });
    expect((await at('online')).body.data.summary).toMatchObject({ office: 0, newOrders: 4 });
    const dispatchAll = (
      await request(app)
        .get('/api/v1/branch/sales/gdn-report?date=2026-10-21&type=all')
        .set(bearer(dispatcher))
    ).body.data.summary;
    expect(dispatchAll).toMatchObject({ office: 0, dispatched: 8 });
    const everyCounter = (
      await request(app)
        .get(`/api/v1/branch/sales/gdn-report?date=2026-10-21&type=all&branchId=${dispatchId}`)
        .set(bearer(superAdmin))
    ).body.data.summary;
    expect(everyCounter).toMatchObject({ office: 3, dispatched: 11 });
  });

  it('keeps the report to the Dispatch Department and the Super Admin', async () => {
    const branchAdmin = await report(lahoreAdmin, '2026-10-21');
    expect(branchAdmin.status).toBe(403);
    expect(branchAdmin.body.error.message).toContain('Dispatch Department');
    expect((await report(lahoreDesk, '2026-10-21')).status).toBe(403);
    const lahore = (
      await request(app)
        .get(`/api/v1/branch/sales/gdn-report?date=2026-10-21&branchId=${lahoreId}`)
        .set(bearer(superAdmin))
    ).body.data;
    expect(lahore.branch).toMatchObject({ code: 'LHR', dispatch: false });
    expect(lahore.summary.opening).toBe(7);
  });

  it('filters by the day an order was entered', async () => {
    const all = await request(app)
      .get(`/api/v1/branch/sales/gdn-report?date=2026-10-21&enteredFrom=2000-01-01&enteredTo=2099-12-31`)
      .set(bearer(dispatcher));
    const none = await request(app)
      .get(`/api/v1/branch/sales/gdn-report?date=2026-10-21&enteredFrom=2099-01-01`)
      .set(bearer(dispatcher));
    expect(all.body.data.orders.length).toBeGreaterThan(0);
    expect(none.body.data.orders).toEqual([]);
    expect(none.body.data.summary.dispatched).toBe(0);
  });

  it('reconciles the stock of each product with what left by GDN', async () => {
    const [category] = (await AppDataSource.query(
      `INSERT INTO categories (branch_id, name) VALUES ($1, 'Face') RETURNING id`,
      [dispatchId],
    )) as { id: string }[];
    const [product] = (await AppDataSource.query(
      `INSERT INTO products (branch_id, name, category_id) VALUES ($1, 'Serum', $2) RETURNING id`,
      [dispatchId, category!.id],
    )) as { id: string }[];
    for (const [type, qty, date] of [
      ['stock_in', 10, '2026-10-19'],
      ['stock_in', 5, '2026-10-21'],
      ['sale', -3, '2026-10-21'],
      ['sale_return', 1, '2026-10-21'],
      ['adjustment', -2, '2026-10-21'],
      ['sale', -4, '2026-10-22'],
    ] as const) {
      await AppDataSource.query(
        `INSERT INTO stock_movements (branch_id, product_id, type, qty, reference_type, reference_id, date)
         VALUES ($1, $2, $3, $4, 'test', gen_random_uuid(), $5)`,
        [dispatchId, product!.id, type, qty, date],
      );
    }
    const res = await request(app)
      .get('/api/v1/branch/sales/gdn-report/stock?date=2026-10-21')
      .set(bearer(dispatcher));
    expect(res.status).toBe(200);
    expect(res.body.data.products).toEqual([
      {
        name: 'Serum',
        opening: '10',
        stockIn: '5',
        gdnOut: '3',
        returned: '1',
        otherOut: '2',
        closing: '11',
      },
    ]);
    expect(res.body.data.totals.closing).toBe('11');
    expect(
      (await request(app).get('/api/v1/branch/sales/gdn-report/stock').set(bearer(lahoreAdmin))).status,
    ).toBe(403);
  });
});
