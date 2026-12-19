import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { today } from '../../lib/validation';
import { moveDoctorToBranch } from './move-doctor-branch';

const fake = installFakeSupabase();
const app = createApp();

interface Who {
  id: string;
}

const dayFromToday = (days: number) => {
  const date = new Date(`${today()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

describe('moving a doctor to a branch of their own', () => {
  const day = today();
  let owner: Who;
  let mover: Who;
  let lahoreAdmin: Who;
  let ownAdmin: Who;
  let lahoreId: string;
  let ownId: string;
  let moverDoctorId: string;
  let otherDoctorId: string;
  let sanaId: string;
  let hinaId: string;
  let lahoreProduct: string;
  let ownProduct: string;
  let cash: string;
  const saleIds: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'patch', path: string, who: Who) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));

  const book = (patientId: string, doctorId: string, date: string, timeFrom: string, timeTo: string) =>
    api('post', '/branch/appointments', lahoreAdmin).send({
      patientId,
      doctorId,
      date,
      timeFrom,
      timeTo,
      mode: 'physical',
      visitType: 'new',
      payments: [{ method: 'cash', amount: '3000', accountSheetId: cash }],
    });

  const sell = (who: Who, productId: string, patientId: string, extra: object = {}) =>
    api('post', '/branch/sales', who).send({
      patientId,
      saleType: 'office',
      items: [{ productId, qty: '2' }],
      payments: [{ method: 'cash', amount: '2000', accountSheetId: cash }],
      ...extra,
    });

  const stockOf = async (productId: string) => {
    const [row] = await AppDataSource.query(
      `SELECT SUM(qty)::int AS qty FROM stock_movements WHERE product_id = $1`,
      [productId],
    );
    return row.qty as number;
  };

  const totals = async () => {
    const [row] = await AppDataSource.query(
      `SELECT (SELECT SUM(amount) FROM sale_payments)::text AS sales,
              (SELECT SUM(amount) FROM appointment_payments)::text AS appointments,
              (SELECT COUNT(*) FROM stock_movements)::int AS movements`,
    );
    return row as object;
  };

  const invoices = async (who: Who) =>
    (await api('get', '/branch/sales', who)).body.data.map((s: { id: string }) => s.id).sort();

  beforeAll(async () => {
    lahoreId = (await createBranch({ code: 'LHR', name: 'Lahore' })).id;
    ownId = (await createBranch({ code: 'DRS', name: 'Own Branch' })).id;
    owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    mover = await createStaff(fake, { role: 'doctor', branchId: lahoreId });
    const other = await createStaff(fake, { role: 'doctor', branchId: lahoreId });
    lahoreAdmin = await createStaff(fake, { role: 'branch_admin', branchId: lahoreId });
    ownAdmin = await createStaff(fake, { role: 'branch_admin', branchId: ownId });

    const create = async (path: string, branchId: string, body: object) =>
      (await api('post', `${path}?branchId=${branchId}`, owner).send(body)).body.data?.id as string;
    const doctor = (staffId: string, displayName: string) =>
      create('/branch/doctors', lahoreId, { staffId, displayName, consultationFee: '3000' });
    moverDoctorId = await doctor(mover.id, 'Dr Mover');
    otherDoctorId = await doctor(other.id, 'Dr Other');

    const product = async (branchId: string) => {
      const categoryId = await create('/branch/categories', branchId, { name: 'Skin' });
      const id = await create('/branch/products', branchId, { name: 'Serum', categoryId });
      await create(`/branch/products/${id}/purchases`, branchId, {
        date: dayFromToday(-60),
        quantity: '20',
        unitPrice: '1000',
      });
      return id;
    };
    lahoreProduct = await product(lahoreId);
    ownProduct = await product(ownId);
    cash = await create('/branch/account-sheets', lahoreId, {
      accountName: 'Cash',
      accountCode: 'C-1',
      type: 'cash',
    });

    const patient = (name: string, phone: string) =>
      create('/branch/patients', lahoreId, { name, phone, city: 'Lahore' });
    sanaId = await patient('Sana', '923331110001');
    hinaId = await patient('Hina', '923331110002');

    const booked = [
      await book(sanaId, moverDoctorId, day, '10:00', '10:30'),
      await book(hinaId, moverDoctorId, dayFromToday(5), '10:00', '10:30'),
      await book(hinaId, otherDoctorId, day, '10:00', '10:30'),
    ];
    expect(booked.map((b) => b.status)).toEqual([201, 201, 201]);

    const sales = {
      estimated: await sell(lahoreAdmin, lahoreProduct, sanaId),
      saved: await sell(lahoreAdmin, lahoreProduct, hinaId, { doctorId: moverDoctorId }),
      otherEstimated: await sell(lahoreAdmin, lahoreProduct, hinaId),
      otherSaved: await sell(lahoreAdmin, lahoreProduct, sanaId, { doctorId: otherDoctorId }),
    };
    for (const [key, sale] of Object.entries(sales)) {
      expect(sale.status).toBe(201);
      saleIds[key] = sale.body.data.id;
    }
    await AppDataSource.query(
      `UPDATE sales SET doctor_recorded = false, doctor_id = NULL WHERE id = ANY($1::uuid[])`,
      [[saleIds.estimated, saleIds.otherEstimated]],
    );
  });

  it('refuses an unknown doctor, an unclear name or a wrong branch', async () => {
    const move = (doctor: string, to: string) => moveDoctorToBranch(AppDataSource, { doctor, to });
    await expect(move('Nobody', 'DRS')).rejects.toThrow('No doctor is named');
    await expect(move('Dr', 'DRS')).rejects.toThrow('More than one doctor');
    await expect(move('Mover', 'XXX')).rejects.toThrow('No branch has the code');
    await expect(move('Mover', 'LHR')).rejects.toThrow('already in LHR');
  });

  it('only previews until it is told to save', async () => {
    const preview = await moveDoctorToBranch(AppDataSource, { doctor: 'mover', to: 'DRS' });
    expect(preview.saved).toBe(false);
    expect(preview.counts).toMatchObject({ appointments: 2, 'appointment payments': 2, sales: 2 });
    expect(preview.sales).toEqual({
      total: expect.any(String),
      received: '4000.00',
      estimated: 1,
      waitingForDispatch: 0,
    });
    expect(await invoices(ownAdmin)).toEqual([]);
    expect(await invoices(lahoreAdmin)).toHaveLength(4);
    expect((await api('get', '/branch/appointments', ownAdmin)).body.meta.total).toBe(0);
  });

  it('moves only the work of that doctor and changes no stock or money', async () => {
    const before = await totals();
    const numbers = await AppDataSource.query('SELECT id, invoice_no FROM sales ORDER BY id');
    const done = await moveDoctorToBranch(AppDataSource, { doctor: 'mover', to: 'DRS', apply: true });
    expect(done.saved).toBe(true);

    expect(await invoices(ownAdmin)).toEqual([saleIds.estimated, saleIds.saved].sort());
    expect(await invoices(lahoreAdmin)).toEqual([saleIds.otherEstimated, saleIds.otherSaved].sort());
    expect((await api('get', '/branch/appointments', ownAdmin)).body.meta.total).toBe(2);
    expect((await api('get', '/branch/appointments', lahoreAdmin)).body.meta.total).toBe(1);
    expect(await totals()).toEqual(before);
    expect(await AppDataSource.query('SELECT id, invoice_no FROM sales ORDER BY id')).toEqual(numbers);
    expect(await stockOf(lahoreProduct)).toBe(12);
    expect(await stockOf(ownProduct)).toBe(20);
    expect((await api('get', '/auth/me', mover)).body.data.branch.code).toBe('DRS');

    const strays = await AppDataSource.query(
      `SELECT 1 FROM sale_items i JOIN sales s ON s.id = i.sale_id WHERE i.branch_id <> s.branch_id
       UNION ALL SELECT 1 FROM sale_payments p JOIN sales s ON s.id = p.sale_id WHERE p.branch_id <> s.branch_id
       UNION ALL SELECT 1 FROM appointment_payments p JOIN appointments a ON a.id = p.appointment_id
                  WHERE p.branch_id <> a.branch_id`,
    );
    expect(strays).toEqual([]);
    const [log] = await AppDataSource.query(
      `SELECT after FROM audit_logs WHERE entity = 'doctor' AND action = 'move_branch'`,
    );
    expect(log.after.saleIds.sort()).toEqual([saleIds.estimated, saleIds.saved].sort());
  });

  it('finds a moved sale by the order number printed on it', async () => {
    const printed = async (who: Who) =>
      (
        await api('get', '/branch/sales/delivery-slips?invoiceFrom=2&invoiceTo=2&page=1&pageSize=10', who)
      ).body.data.slips.map((s: { invoiceNo: string }) => s.invoiceNo);
    await AppDataSource.query(`UPDATE sales SET invoice_no = 'LHR-009438' WHERE id = $1`, [saleIds.saved]);
    const search = async (who: Who, from: number, to: number) =>
      (
        await api('get', `/branch/sales/delivery-slips?invoiceFrom=${from}&invoiceTo=${to}`, who)
      ).body.data.slips.map((s: { saleId: string }) => s.saleId);
    expect(await search(ownAdmin, 9438, 9438)).toEqual([saleIds.saved]);
    expect(await search(lahoreAdmin, 9438, 9438)).toEqual([]);
    expect(await printed(ownAdmin)).toEqual([]);
  });

  it('returns the medicine of a moved sale to the branch it left', async () => {
    const returned = await api('post', '/branch/returns', ownAdmin).send({
      saleId: saleIds.saved,
      reason: 'other',
      note: 'Sent back',
      items: [{ productId: lahoreProduct, qty: '1' }],
    });
    expect(returned.body.error).toBeUndefined();
    expect(returned.status).toBe(201);
    const { id, items } = returned.body.data;
    const resolved = await api('post', `/branch/returns/${id}/items/${items[0].id}/resolve`, ownAdmin).send({
      disposition: 'restocked',
    });
    expect(resolved.status).toBe(200);
    expect(await stockOf(lahoreProduct)).toBe(13);
    expect(await stockOf(ownProduct)).toBe(20);
  });

  it('sells the next medicine from the stock of the own branch with a new number', async () => {
    const sale = await sell(ownAdmin, ownProduct, sanaId, { doctorId: moverDoctorId });
    expect(sale.status).toBe(201);
    expect(sale.body.data.invoiceNo).toBe('DRS-000003');
    expect(await stockOf(ownProduct)).toBe(18);
    expect((await sell(lahoreAdmin, lahoreProduct, hinaId)).body.data.invoiceNo).toBe('LHR-000005');

    const data = (await api('get', '/branch/dashboard', owner)).body.data;
    const own = data.byBranch.find((b: { branch: string }) => b.branch === 'DRS');
    expect(own).toMatchObject({ officeSalesMonth: '6000.00', appointments: expect.any(Number) });
    const doctors = data.doctorsByBranch.find((b: { branch: string }) => b.branch === 'DRS').doctors;
    expect(doctors.map((d: { doctor: string }) => d.doctor)).toEqual(['Dr Mover']);
  });
});
