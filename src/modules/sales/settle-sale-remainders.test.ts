import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { settleSaleRemainders } from './settle-sale-remainders';

const fake = installFakeSupabase();
const app = createApp();

describe('Settling small sale remainders', () => {
  let owner: { id: string };
  let branchId: string;
  let product: string;
  let cash: string;

  const api = (method: 'get' | 'post' | 'patch', path: string) =>
    request(app)
      [method](`/api/v1${path}${path.includes('?') ? '&' : '?'}branchId=${branchId}`)
      .set(bearer(owner));

  const sell = async (phone: string, paid: string) => {
    const res = await api('post', '/branch/sales').send({
      patient: { name: 'Buyer', phone, city: 'Lahore' },
      saleType: 'office',
      items: [{ productId: product, qty: '3' }],
      payments: [{ method: 'cash', amount: paid, accountSheetId: cash }],
    });
    expect(res.status).toBe(201);
    return res.body.data as { id: string; invoiceNo: string; total: string; paymentStatus: string };
  };

  beforeAll(async () => {
    const branch = await createBranch({ code: 'SET' });
    branchId = branch.id;
    owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    const categoryId = (await api('post', '/branch/categories').send({ name: 'Skin' })).body.data.id;
    product = (await api('post', '/branch/products').send({ name: 'Serum', categoryId })).body.data.id;
    await api('post', `/branch/products/${product}/purchases`).send({
      date: '2026-09-01',
      quantity: '20',
      unitPrice: '100',
    });
    cash = (
      await api('post', '/branch/account-sheets').send({
        accountName: 'Cash',
        accountCode: 'C1',
        type: 'cash',
      })
    ).body.data.id;
  });

  it('previews, then moves a small remainder into the discount and marks the sale paid', async () => {
    const small = await sell('923331110001', '290');
    const large = await sell('923331110002', '100');
    const full = await sell('923331110003', '300');
    expect(small).toMatchObject({ total: '300.00', paymentStatus: 'partial' });
    expect(full.paymentStatus).toBe('paid');
    const invoices = [small.invoiceNo, large.invoiceNo.toLowerCase(), full.invoiceNo, 'SET-999999'];

    const preview = await settleSaleRemainders(AppDataSource, { invoices, maxRemaining: '50', apply: false });
    const result = (invoice: string) => preview.find((r) => r.invoiceNo === invoice);
    expect(result(small.invoiceNo)).toMatchObject({ result: 'would settle', remaining: '10.00' });
    expect(result(large.invoiceNo)?.result).toBe('skipped');
    expect(result(full.invoiceNo)).toMatchObject({ result: 'skipped', reason: 'payment status is paid' });
    expect(result('SET-999999')).toMatchObject({ result: 'skipped', reason: 'invoice not found' });
    expect((await api('get', `/branch/sales/${small.id}`)).body.data.paymentStatus).toBe('partial');

    const applied = await settleSaleRemainders(AppDataSource, { invoices, maxRemaining: '50', apply: true });
    expect(applied.filter((r) => r.result === 'settled').map((r) => r.invoiceNo)).toEqual([small.invoiceNo]);
    expect((await api('get', `/branch/sales/${small.id}`)).body.data).toMatchObject({
      total: '290.00',
      discountAmount: '10.00',
      discountPercent: '3.33',
      received: '290.00',
      remaining: '0.00',
      paymentStatus: 'paid',
    });
    expect((await api('get', `/branch/sales/${large.id}`)).body.data).toMatchObject({
      remaining: '200.00',
      paymentStatus: 'partial',
    });
    const [audit] = (await AppDataSource.query(
      `SELECT before->>'remaining' AS before, after->>'paymentStatus' AS after
         FROM audit_logs WHERE entity = 'sale' AND action = 'settle_remainder' AND entity_id = $1`,
      [small.id],
    )) as { before: string; after: string }[];
    expect(audit).toEqual({ before: '10.00', after: 'paid' });

    const again = await settleSaleRemainders(AppDataSource, { invoices, maxRemaining: '50', apply: true });
    expect(again.filter((r) => r.result === 'settled')).toHaveLength(0);
  });
});
