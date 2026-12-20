import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { recordSaleDoctors } from './record-sale-doctors';

const fake = installFakeSupabase();
const app = createApp();

interface Who {
  id: string;
}

describe('recording one doctor on every old sale', () => {
  let admin: Who;
  let owner: Who;
  let branchId: string;
  let doctorA: string;
  let doctorB: string;
  let movedSale: string;

  const send = async (path: string, body: object) => {
    const response = await request(app)
      .post(`/api/v1${path}?branchId=${branchId}`)
      .set(bearer(owner))
      .send(body);
    expect(response.body.error).toBeUndefined();
    return response.body.data.id as string;
  };

  const report = async () => {
    const response = await request(app).get('/api/v1/branch/reports/doctor-sales').set(bearer(admin));
    return response.body.data.rows
      .map((r: { doctor: string; date: string; commission: string }) => [r.doctor, r.date, r.commission])
      .sort();
  };

  beforeAll(async () => {
    branchId = (await createBranch({ code: 'LHR', name: 'Lahore' })).id;
    admin = await createStaff(fake, { role: 'branch_admin', branchId });
    owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    const doctor = async (displayName: string) => {
      const staff = await createStaff(fake, { role: 'doctor', branchId });
      return send('/branch/doctors', { staffId: staff.id, displayName, commissionPercent: '3' });
    };
    doctorA = await doctor('Dr A');
    doctorB = await doctor('Dr B');
    const categoryId = await send('/branch/categories', { name: 'Skin' });
    const productId = await send('/branch/products', { name: 'Serum', categoryId });
    await send(`/branch/products/${productId}/purchases`, {
      date: '2026-01-01',
      quantity: '20',
      unitPrice: '1000',
    });
    const accountSheetId = await send('/branch/account-sheets', {
      accountName: 'Cash',
      accountCode: 'C-1',
      type: 'cash',
    });
    const patient = (name: string, phone: string) =>
      send('/branch/patients', { name, phone, city: 'Lahore' });
    const ali = await patient('Ali', '923331110001');
    const walkIn = await patient('Walk In', '923331110002');
    for (const [doctorId, date] of [
      [doctorA, '2026-02-01'],
      [doctorB, '2026-03-01'],
    ])
      await send('/branch/appointments', {
        patientId: ali,
        doctorId,
        date,
        timeFrom: '10:00',
        timeTo: '10:30',
        mode: 'physical',
        visitType: 'new',
        payments: [],
      });
    const sell = (patientId: string, date: string, extra: object = {}) =>
      send('/branch/sales', {
        patientId,
        saleType: 'office',
        date,
        items: [{ productId, qty: '1' }],
        payments: [{ method: 'cash', amount: '1000', accountSheetId, date }],
        ...extra,
      });
    await sell(ali, '2026-02-10');
    await sell(ali, '2026-03-10');
    movedSale = await sell(ali, '2026-03-11');
    await sell(walkIn, '2026-02-10');
    await sell(ali, '2026-03-12', { doctorId: doctorA });
    await AppDataSource.query(
      `INSERT INTO audit_logs (action, entity, entity_id, after) VALUES ('move_branch', 'doctor', $1, $2)`,
      [doctorA, JSON.stringify({ saleIds: [movedSale] })],
    );
  });

  it('previews the commission of each doctor without saving', async () => {
    const before = await report();
    expect(before).toHaveLength(7);
    const preview = await recordSaleDoctors(AppDataSource);
    expect(preview).toMatchObject({ saved: false, recorded: 3, countedTwice: 3, withoutVisit: 1 });
    expect(preview.doctors.map((d) => [d.doctor, d.salesBefore, d.salesAfter, d.difference])).toEqual([
      ['Dr A', 4, 3, expect.stringMatching(/^-/)],
      ['Dr B', 3, 1, expect.stringMatching(/^-/)],
    ]);
    expect(await report()).toEqual(before);
  });

  it('saves one doctor on every sale and then has nothing left to do', async () => {
    const done = await recordSaleDoctors(AppDataSource, { apply: true });
    expect(done.saved).toBe(true);
    const rows = await report();
    expect(rows.map((r: string[]) => [r[0], r[1]])).toEqual([
      ['Dr A', '2026-02-10'],
      ['Dr A', '2026-03-11'],
      ['Dr A', '2026-03-12'],
      ['Dr B', '2026-03-10'],
    ]);
    const total = rows.reduce((sum: number, r: string[]) => sum + Number(r[2]), 0);
    expect(total).toBe(Number(done.commissionAfter));
    expect((await recordSaleDoctors(AppDataSource)).recorded).toBe(0);
  });

  it('fills sales saved without a doctor from the last visit, only when asked', async () => {
    await AppDataSource.query(
      `UPDATE sales SET doctor_id = NULL, doctor_recorded = true WHERE date IN ('2026-02-10', '2026-03-10')`,
    );
    const noDoctor = async () => {
      const response = await request(app)
        .get('/api/v1/branch/reports/doctor-sales?doctorId=none')
        .set(bearer(admin));
      return response.body.data.rows
        .map((r: Record<string, string>) => [r.doctor, r.date, r.patient, r.lastVisitDoctor, r.commission])
        .sort();
    };
    expect(await noDoctor()).toEqual([
      ['No doctor', '2026-02-10', 'Ali', 'Dr A', '0.00'],
      ['No doctor', '2026-02-10', 'Walk In', null, '0.00'],
      ['No doctor', '2026-03-10', 'Ali', 'Dr B', '0.00'],
    ]);
    expect(await recordSaleDoctors(AppDataSource, { apply: true })).toMatchObject({ recorded: 0, filled: 0 });
    expect(await noDoctor()).toHaveLength(3);
    expect(await recordSaleDoctors(AppDataSource, { apply: true, fillEmpty: true })).toMatchObject({
      filled: 2,
    });
    expect(await noDoctor()).toEqual([['No doctor', '2026-02-10', 'Walk In', null, '0.00']]);
  });
});
