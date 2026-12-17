import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { region } from '../../config/region';
import { hasPermission } from '../../lib/permissions';

const fake = installFakeSupabase();
const app = createApp();

describe('Online sales without approval or dispatch', () => {
  const normal = { direct: region.directOnlineSales, charge: region.onlineDeliveryCharge };
  let owner: { id: string };
  let branchId: string;
  let product: string;
  let cash: string;
  let saleId: string;

  const api = (method: 'get' | 'post' | 'patch' | 'delete', path: string) =>
    request(app)
      [method](`/api/v1${path}${path.includes('?') ? '&' : '?'}branchId=${branchId}`)
      .set(bearer(owner));

  const stock = async () => {
    const res = await api('get', '/branch/inventory/stock?pageSize=100');
    return Number(
      res.body.data.find((r: { productId: string }) => r.productId === product)?.quantity as string,
    );
  };

  beforeAll(async () => {
    Object.assign(region, { directOnlineSales: true, onlineDeliveryCharge: '12.00' });
    const branch = await createBranch({ code: 'USA', city: 'New York' });
    branchId = branch.id;
    owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    await api('patch', `/admin/branches/${branchId}`).send({ onlineSales: true });
    const categoryId = (await api('post', '/branch/categories').send({ name: 'Skin' })).body.data.id;
    product = (await api('post', '/branch/products').send({ name: 'Serum', categoryId })).body.data.id;
    await api('post', `/branch/products/${product}/purchases`).send({
      date: '2026-09-01',
      quantity: '10',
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

  afterAll(() => {
    Object.assign(region, { directOnlineSales: normal.direct, onlineDeliveryCharge: normal.charge });
  });

  it('is paid, sent and out of the stock as soon as it is saved', async () => {
    const before = await stock();
    const res = await api('post', '/branch/sales').send({
      patient: { name: 'Walk In', phone: '923331112222', city: 'Lahore' },
      saleType: 'online',
      items: [{ productId: product, qty: '2' }],
      payments: [{ method: 'cash', amount: '212', accountSheetId: cash }],
    });
    expect(res.status).toBe(201);
    saleId = res.body.data.id;
    expect(res.body.data).toMatchObject({
      deliveryCharge: '12.00',
      total: '212.00',
      paymentStatus: 'paid',
      deliveryStatus: 'delivered',
      dispatchedOn: res.body.data.date,
    });
    expect(res.body.data.gdnNo).toContain('USA-GDN-');
    expect(res.body.data.payments[0].approvedAt).not.toBeNull();
    expect(await stock()).toBe(before - 2);
    const completed = await api('get', '/branch/sales?completed=true');
    expect(completed.body.data.map((s: { id: string }) => s.id)).toContain(saleId);
  });

  it('adjusts the stock on edit, moves its dates together and stays approved', async () => {
    const before = await stock();
    const edited = await api('patch', `/branch/sales/${saleId}`).send({
      items: [{ productId: product, qty: '1' }],
      date: '2026-09-10',
    });
    expect(edited.status).toBe(200);
    expect(edited.body.data).toMatchObject({ date: '2026-09-10', dispatchedOn: '2026-09-10' });
    expect(await stock()).toBe(before + 1);
    const paymentId = edited.body.data.payments[0].id;
    const changed = await api('patch', `/branch/sales/${saleId}/payments/${paymentId}`).send({
      amount: '112',
    });
    expect(changed.body.data).toMatchObject({ remaining: '0.00', paymentStatus: 'paid' });
  });

  it('splits the sold stock into office and online, and takes no returns', async () => {
    const clinic = region.clinic;
    expect(hasPermission('super_admin', 'returns.view')).toBe(clinic);
    expect(hasPermission('sales', 'returns.create')).toBe(clinic);
    const office = await api('post', '/branch/sales').send({
      patient: { name: 'Desk', phone: '923331112224', city: 'Lahore' },
      saleType: 'office',
      items: [{ productId: product, qty: '3' }],
      payments: [{ method: 'cash', amount: '300', accountSheetId: cash }],
    });
    expect(office.status).toBe(201);
    Object.assign(region, { clinic: false });
    try {
      const stockReport = await api('get', '/branch/reports/stock');
      expect(stockReport.status).toBe(200);
      const keys = stockReport.body.data.columns.map((c: { key: string }) => c.key);
      expect(keys).toContain('sold');
      expect(keys).not.toContain('returned');
      expect(stockReport.body.data.totals).not.toHaveProperty('returned');
      const report = await api('get', '/branch/inventory/report');
      expect(report.status).toBe(200);
      expect(report.body.data.totals).toMatchObject({
        officeSold: '3.000',
        onlineSold: '1.000',
        sold: '4.000',
        adjusted: '0.000',
        closing: '6.000',
      });
      expect(
        (await api('post', `/branch/sales/${saleId}/delivery`).send({ status: 'returned' })).status,
      ).toBe(403);
    } finally {
      Object.assign(region, { clinic });
    }
    expect((await api('delete', `/branch/sales/${office.body.data.id}`)).status).toBeLessThan(300);
  });

  it('refuses a sale above the stock and gives the stock back on delete', async () => {
    const before = await stock();
    const tooMany = await api('post', '/branch/sales').send({
      patient: { name: 'Second', phone: '923331112223', city: 'Lahore' },
      saleType: 'online',
      items: [{ productId: product, qty: '50' }],
      payments: [{ method: 'cash', amount: '5012', accountSheetId: cash }],
    });
    expect(tooMany.status).toBe(422);
    expect((await api('delete', `/branch/sales/${saleId}`)).status).toBeLessThan(300);
    expect(await stock()).toBe(before + 1);
  });
});
