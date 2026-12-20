import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { today } from '../../lib/validation';
import { AuditLog } from '../audit/audit-log.entity';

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

describe('visiting doctors', () => {
  const day = today();
  let owner: Who;
  let visitor: Who;
  let resident: Who;
  let lahoreAdmin: Who;
  let karachiAdmin: Who;
  let lahoreId: string;
  let karachiId: string;
  let visitorDoctorId: string;
  let residentDoctorId: string;
  let patientId: string;
  let otherPatientId: string;
  let visitId: string;
  const productOf: Record<string, string> = {};
  const cashOf: Record<string, string> = {};

  const api = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, who: Who) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));

  const book = (who: Who, slot: object, branchId: string) =>
    api('post', '/branch/appointments', who).send({
      patientId,
      doctorId: visitorDoctorId,
      date: day,
      timeFrom: '10:00',
      timeTo: '10:30',
      mode: 'physical',
      visitType: 'new',
      payments: [{ method: 'cash', amount: '3000', accountSheetId: cashOf[branchId] }],
      ...slot,
    });

  const sell = (who: Who, branchId: string, extra: object = {}) =>
    api('post', '/branch/sales', who).send({
      patientId,
      saleType: 'office',
      items: [{ productId: productOf[branchId], qty: '1' }],
      payments: [{ method: 'cash', amount: '1000', accountSheetId: cashOf[branchId] }],
      ...extra,
    });

  const addStay = (body: object) =>
    api('post', `/admin/visiting-doctors/${visitorDoctorId}/visits`, owner).send(body);

  const summary = async (query = '') =>
    (await api('get', `/admin/visiting-doctors/${visitorDoctorId}/summary${query}`, owner)).body.data;

  beforeAll(async () => {
    const lahore = await createBranch({ code: 'LHR', name: 'Lahore' });
    const karachi = await createBranch({ code: 'KHI', name: 'Karachi', city: 'Karachi' });
    lahoreId = lahore.id;
    karachiId = karachi.id;
    owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    visitor = await createStaff(fake, { role: 'doctor', branchId: lahoreId });
    resident = await createStaff(fake, { role: 'doctor', branchId: lahoreId });
    lahoreAdmin = await createStaff(fake, { role: 'branch_admin', branchId: lahoreId });
    karachiAdmin = await createStaff(fake, { role: 'branch_admin', branchId: karachiId });

    const doctor = async (staffId: string, displayName: string) =>
      (
        await api('post', `/branch/doctors?branchId=${lahoreId}`, owner).send({
          staffId,
          displayName,
          consultationFee: '3000',
          commissionPercent: '4',
        })
      ).body.data?.id as string;
    visitorDoctorId = await doctor(visitor.id, 'Dr Visiting');
    residentDoctorId = await doctor(resident.id, 'Dr Resident');

    for (const branchId of [lahoreId, karachiId]) {
      const create = async (path: string, body: object) =>
        (await api('post', `${path}?branchId=${branchId}`, owner).send(body)).body.data?.id as string;
      const categoryId = await create('/branch/categories', { name: 'Skin' });
      productOf[branchId] = await create('/branch/products', { name: 'Serum', categoryId });
      await create(`/branch/products/${productOf[branchId]}/purchases`, {
        date: '2026-09-01',
        quantity: '20',
        unitPrice: '1000',
      });
      cashOf[branchId] = await create('/branch/account-sheets', {
        accountName: `Cash ${branchId.slice(0, 4)}`,
        accountCode: `C-${branchId.slice(0, 4)}`,
        type: 'cash',
      });
    }
    const patient = async (name: string, phone: string) =>
      (await api('post', '/branch/patients', lahoreAdmin).send({ name, phone, city: 'Lahore' })).body.data
        .id as string;
    patientId = await patient('Sana', '923331110001');
    otherPatientId = await patient('Hina', '923331110002');
  });

  it('is managed only by the super admin', async () => {
    for (const who of [lahoreAdmin, visitor]) {
      expect((await api('get', '/admin/visiting-doctors', who)).status).toBe(403);
      expect(
        (await api('post', '/admin/visiting-doctors', who).send({ doctorId: visitorDoctorId })).status,
      ).toBe(403);
    }
    expect((await addStay({ branchId: karachiId, from: day, to: null })).status).toBe(404);
  });

  it('keeps an ordinary doctor in their own branch', async () => {
    expect((await book(karachiAdmin, {}, karachiId)).status).toBe(404);
    expect((await api('get', `/branch/doctors/me?branchId=${karachiId}`, visitor)).status).toBe(403);
  });

  it('lets the doctor work in every branch and schedules a stay', async () => {
    const added = await api('post', '/admin/visiting-doctors', owner).send({ doctorId: visitorDoctorId });
    expect(added.status).toBe(200);
    expect(added.body.data).toHaveLength(1);
    expect(added.body.data[0]).toMatchObject({ name: 'Dr Visiting', currentVisit: null, visits: [] });

    const backwards = await addStay({ branchId: karachiId, from: day, to: dayFromToday(-1) });
    expect(backwards.status).toBe(400);
    const stay = await addStay({ branchId: karachiId, from: day, to: dayFromToday(10) });
    expect(stay.status).toBe(200);
    expect(stay.body.data[0].currentVisit).toMatchObject({ branchName: 'Karachi', from: day });
    visitId = stay.body.data[0].currentVisit.id;

    const clash = await addStay({ branchId: lahoreId, from: dayFromToday(10), to: null });
    expect(clash.status).toBe(409);
    expect(clash.body.error.message).toContain('Karachi');
    expect((await addStay({ branchId: lahoreId, from: dayFromToday(11), to: null })).status).toBe(200);
    expect(
      await AppDataSource.getRepository(AuditLog).countBy({ entity: 'doctor_visit', action: 'create' }),
    ).toBe(2);
  });

  it('books physical appointments only where the doctor is, and online ones from anywhere', async () => {
    const away = await book(lahoreAdmin, {}, lahoreId);
    expect(away.status).toBe(409);
    expect(away.body.error.message).toContain('is at Karachi');

    expect((await book(karachiAdmin, {}, karachiId)).status).toBe(201);
    const taken = await book(lahoreAdmin, { mode: 'online' }, lahoreId);
    expect(taken.status).toBe(409);
    const online = await book(lahoreAdmin, { mode: 'online', timeFrom: '11:00', timeTo: '11:30' }, lahoreId);
    expect(online.status).toBe(201);

    const toPhysical = await api('patch', `/branch/appointments/${online.body.data.id}`, lahoreAdmin).send({
      mode: 'physical',
    });
    expect(toPhysical.status).toBe(409);
    const later = await api('patch', `/branch/appointments/${online.body.data.id}`, lahoreAdmin).send({
      timeFrom: '12:00',
      timeTo: '12:30',
    });
    expect(later.status).toBe(200);
  });

  it('shows the doctor the branch they are in and lets them open the others', async () => {
    const me = (await api('get', '/auth/me', visitor)).body.data;
    expect(me.branch.code).toBe('KHI');
    expect(me.visitingBranches.map((b: { code: string }) => b.code)).toEqual(['KHI', 'LHR']);
    const times = async (query = '') =>
      (await api('get', `/branch/appointments${query}`, visitor)).body.data.map(
        (a: { timeFrom: string }) => a.timeFrom,
      );
    expect(await times()).toEqual(['10:00:00']);
    expect(await times(`?branchId=${lahoreId}`)).toEqual(['12:00:00']);

    const other = (await api('get', '/auth/me', resident)).body.data;
    expect(other.visitingBranches).toEqual([]);
    expect((await api('get', `/branch/appointments?branchId=${karachiId}`, resident)).status).toBe(403);
  });

  it('offers the doctor on sales of every branch and suggests the one the patient saw', async () => {
    const offered = (await api('get', `/branch/sales/doctors?patientId=${patientId}`, karachiAdmin)).body
      .data;
    expect(offered).toEqual({
      doctors: [{ id: visitorDoctorId, name: 'Dr Visiting', visiting: true }],
      suggestedDoctorId: visitorDoctorId,
    });
    const unseen = await api('get', `/branch/sales/doctors?patientId=${otherPatientId}`, karachiAdmin);
    expect(unseen.body.data.suggestedDoctorId).toBeNull();

    const foreign = await sell(karachiAdmin, karachiId, { doctorId: residentDoctorId });
    expect(foreign.status).toBe(404);
  });

  it('suggests the doctor of the last visit even when they work in another branch', async () => {
    const customer = (
      await api('post', '/branch/patients', lahoreAdmin).send({
        name: 'Zara',
        phone: '923331110003',
        city: 'Lahore',
      })
    ).body.data.id as string;
    const visit = await book(
      lahoreAdmin,
      { patientId: customer, doctorId: residentDoctorId, timeFrom: '15:00', timeTo: '15:30' },
      lahoreId,
    );
    expect(visit.status).toBe(201);
    const offered = (await api('get', `/branch/sales/doctors?patientId=${customer}`, karachiAdmin)).body.data;
    expect(offered.suggestedDoctorId).toBe(residentDoctorId);
    expect(offered.doctors.map((d: { name: string }) => d.name)).toEqual(['Dr Visiting', 'Dr Resident']);

    const sold = await sell(karachiAdmin, karachiId, { patientId: customer, doctorId: residentDoctorId });
    expect(sold.status).toBe(201);
    expect(sold.body.data.doctor).toEqual({ id: residentDoctorId, name: 'Dr Resident' });
    await api('delete', `/branch/sales/${sold.body.data.id}`, karachiAdmin);
    await AppDataSource.query('UPDATE sales SET deleted_at = now() WHERE id = $1', [sold.body.data.id]);
    await AppDataSource.query('UPDATE appointments SET deleted_at = now() WHERE id = $1', [
      visit.body.data.id,
    ]);
  });

  it('counts a sale for the saved doctor, and estimates only when none was saved', async () => {
    const saved = await sell(karachiAdmin, karachiId, {
      patientId: otherPatientId,
      doctorId: visitorDoctorId,
    });
    expect(saved.status).toBe(201);
    expect(saved.body.data.doctor).toEqual({ id: visitorDoctorId, name: 'Dr Visiting' });
    expect(saved.body.data.doctorRecorded).toBeUndefined();
    expect((await sell(lahoreAdmin, lahoreId)).status).toBe(201);
    const noDoctor = await sell(lahoreAdmin, lahoreId, { doctorId: null });
    expect(noDoctor.status).toBe(201);

    const figures = await summary();
    expect(figures.totals).toEqual({
      sales: '2000.00',
      officeSales: '2000.00',
      onlineSales: '0.00',
      estimatedSales: '1000.00',
      appointmentPayments: '6000.00',
      appointments: 2,
      salesCount: 2,
    });
    const karachi = figures.branches.find((b: { branch: string }) => b.branch === 'KHI');
    expect(karachi).toMatchObject({
      sales: '1000.00',
      estimatedSales: '0.00',
      appointmentPayments: '3000.00',
    });
    expect((await summary(`?branchId=${lahoreId}`)).totals.sales).toBe('1000.00');
    expect((await summary('?from=2020-01-01&to=2020-01-31')).totals.sales).toBe('0.00');

    const list = await api('get', `/admin/visiting-doctors/${visitorDoctorId}/sales`, owner);
    expect(list.body.meta.total).toBe(2);
    expect(list.body.data.map((s: { estimated: boolean }) => s.estimated).sort()).toEqual([false, true]);

    const moved = await api(
      'patch',
      `/branch/sales/${noDoctor.body.data.id}?branchId=${lahoreId}`,
      owner,
    ).send({
      doctorId: residentDoctorId,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.data.doctor.name).toBe('Dr Resident');
    expect((await summary()).totals.salesCount).toBe(2);
  });

  it('gives the dashboard a separate card, without commission or a place among the branch doctors', async () => {
    const data = (await api('get', '/branch/dashboard', owner)).body.data;
    expect(data.visitingDoctors).toHaveLength(1);
    expect(data.visitingDoctors[0]).toMatchObject({
      doctor: 'Dr Visiting',
      currentVisit: { branchCode: 'KHI' },
      totals: { sales: '2000.00', appointments: 2 },
    });
    const names = data.doctorsByBranch.flatMap((b: { doctors: { doctor: string }[] }) =>
      b.doctors.map((d) => d.doctor),
    );
    expect(names).toEqual(['Dr Resident']);
    expect(data.doctorsByBranch.map((b: { branch: string }) => b.branch)).toEqual(['KHI', 'LHR']);
    expect(data.byBranch.find((b: { branch: string }) => b.branch === 'LHR')).toMatchObject({
      officeSalesMonth: '2000.00',
      appointments: 1,
    });
    expect((await api('get', '/branch/dashboard', lahoreAdmin)).body.data.visitingDoctors).toBeUndefined();

    const report = await api('get', '/branch/reports/doctor-sales', owner);
    expect(report.status).toBe(200);
    const commissions = report.body.data.rows.map((r: { doctor: string; commission: string }) => [
      r.doctor,
      r.commission,
    ]);
    expect(commissions.sort()).toEqual([
      ['Dr Resident', '40.00'],
      ['Dr Visiting', '0.00'],
      ['Dr Visiting', '0.00'],
    ]);
  });

  it('changes and removes a stay, then returns the doctor to their own branch', async () => {
    const stay = `/admin/visiting-doctors/${visitorDoctorId}/visits/${visitId}`;
    const shorter = await api('put', stay, owner).send({ branchId: karachiId, from: day, to: day });
    expect(shorter.status).toBe(200);
    expect((await api('delete', stay, owner)).status).toBe(204);
    expect((await api('get', '/auth/me', visitor)).body.data.branch.code).toBe('LHR');
    const free = await book(lahoreAdmin, { timeFrom: '15:00', timeTo: '15:30' }, lahoreId);
    expect(free.status).toBe(201);

    expect((await api('delete', `/admin/visiting-doctors/${visitorDoctorId}`, owner)).status).toBe(204);
    expect((await api('get', '/admin/visiting-doctors', owner)).body.data).toEqual([]);
    expect((await api('get', `/branch/appointments?branchId=${karachiId}`, visitor)).status).toBe(403);
  });
});
