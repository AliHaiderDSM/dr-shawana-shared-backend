import { AppDataSource } from '../../database/data-source';
import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { StaffProfile } from '../staff/staff-profile.entity';

const fake = installFakeSupabase();
const app = createApp();

describe('booking appointments for other branches', () => {
  let lahoreId: string;
  let islamabadId: string;
  let booker: { id: string };
  let lahoreDesk: { id: string };
  let islamabadDesk: { id: string };
  let owner: { id: string };
  let islamabadDoctorId: string;
  let islamabadCashId: string;
  let bookedId: string;

  const api = (method: 'get' | 'post' | 'patch', path: string, who: { id: string }) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));

  const booking = (overrides: object = {}) => ({
    patient: { name: 'Sana Malik', phone: '03004445566', city: 'Islamabad' },
    doctorId: islamabadDoctorId,
    date: '2026-12-02',
    timeFrom: '11:00',
    timeTo: '11:30',
    mode: 'physical',
    visitType: 'new',
    fee: '5000',
    ...overrides,
  });

  beforeAll(async () => {
    lahoreId = (await createBranch({ code: 'LHR' })).id;
    islamabadId = (await createBranch({ code: 'ISB' })).id;
    owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    booker = await createStaff(fake, { role: 'front_desk', branchId: lahoreId });
    lahoreDesk = await createStaff(fake, { role: 'front_desk', branchId: lahoreId });
    islamabadDesk = await createStaff(fake, { role: 'front_desk', branchId: islamabadId });
    const doctorUser = await createStaff(fake, { role: 'doctor', branchId: islamabadId });
    islamabadDoctorId = (
      await api('post', `/branch/doctors?branchId=${islamabadId}`, owner).send({
        staffId: doctorUser.id,
        displayName: 'Dr. Islamabad',
      })
    ).body.data.id;
    islamabadCashId = (
      await api('post', `/branch/account-sheets?branchId=${islamabadId}`, owner).send({
        accountName: 'ISB Cash',
        accountCode: 'IC1',
        type: 'cash',
      })
    ).body.data.id;
  });

  it('refuses other branches until the Super Admin turns the option on', async () => {
    const res = await api('post', `/branch/appointments?branchId=${islamabadId}`, booker).send(booking());
    expect(res.status).toBe(403);
    expect((await api('get', '/branch/appointments/other-branches', booker)).status).toBe(403);

    const self = await api('patch', `/branch/staff/${booker.id}`, lahoreDesk).send({
      canBookAllBranches: true,
    });
    expect(self.status).toBe(403);

    const notLahore = await api(
      'patch',
      `/branch/staff/${islamabadDesk.id}?branchId=${islamabadId}`,
      owner,
    ).send({ canBookAllBranches: true });
    expect(notLahore.status).toBe(400);

    const granted = await api('patch', `/branch/staff/${booker.id}?branchId=${lahoreId}`, owner).send({
      canBookAllBranches: true,
    });
    expect(granted.status).toBe(200);
    expect(granted.body.data.canBookAllBranches).toBe(true);
  });

  it('drops the all-branches option from the session of staff who moved out of Lahore', async () => {
    const mine = await api('get', '/auth/me', booker);
    expect(mine.body.data.profile.canBookAllBranches).toBe(true);

    const moved = await createStaff(fake, { role: 'doctor', branchId: islamabadId });
    await AppDataSource.getRepository(StaffProfile).update(moved.id, { canBookAllBranches: true });
    const session = await api('get', '/auth/me', moved);
    expect(session.status).toBe(200);
    expect(session.body.data.profile.canBookAllBranches).toBe(false);
    expect((await api('get', '/admin/prescriptions', moved)).status).toBe(403);
  });

  it('lists the other branches to book for', async () => {
    const res = await api('get', '/branch/appointments/booking-branches', booker);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([expect.objectContaining({ id: islamabadId, code: 'ISB' })]);
    expect((await api('get', '/branch/appointments/booking-branches', lahoreDesk)).status).toBe(403);
  });

  it('books in the chosen branch with that branch doctor and account sheet', async () => {
    const doctors = await api('get', `/branch/doctors/options?branchId=${islamabadId}`, booker);
    expect(doctors.status).toBe(200);
    expect(doctors.body.data.map((d: { id: string }) => d.id)).toEqual([islamabadDoctorId]);
    const sheets = await api('get', `/branch/account-sheets/options?branchId=${islamabadId}`, booker);
    expect(sheets.body.data.map((s: { id: string }) => s.id)).toContain(islamabadCashId);
    expect((await api('get', `/branch/account-sheets?branchId=${islamabadId}`, booker)).status).toBe(403);

    const res = await api('post', `/branch/appointments?branchId=${islamabadId}`, booker).send(
      booking({
        payments: [{ method: 'cash', amount: '2000', date: '2026-11-29', accountSheetId: islamabadCashId }],
      }),
    );
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ branchId: islamabadId, receivedAmount: '2000.00' });
    bookedId = res.body.data.id;
  });

  it('shows the booking in that branch and in other branches, not in the own branch', async () => {
    const islamabad = await api('get', '/branch/appointments', islamabadDesk);
    expect(islamabad.body.data.map((a: { id: string }) => a.id)).toContain(bookedId);
    const lahore = await api('get', '/branch/appointments', lahoreDesk);
    expect(lahore.body.data.map((a: { id: string }) => a.id)).not.toContain(bookedId);

    const mine = await api('get', '/branch/appointments/other-branches', booker);
    expect(mine.status).toBe(200);
    expect(mine.body.data).toHaveLength(1);
    expect(mine.body.data[0]).toMatchObject({ id: bookedId, branch: { id: islamabadId } });
  });

  it('lets the booker work on every appointment of that branch', async () => {
    const other = await api('post', '/branch/appointments', islamabadDesk).send(
      booking({
        patient: { name: 'Local Patient', phone: '03007778899', city: 'Islamabad' },
        timeFrom: '12:00',
        timeTo: '12:30',
      }),
    );
    expect(other.status).toBe(201);

    const list = await api('get', `/branch/appointments?branchId=${islamabadId}`, booker);
    expect(list.body.data.map((a: { id: string }) => a.id).sort()).toEqual(
      [bookedId, other.body.data.id].sort(),
    );
    const opened = await api(
      'get',
      `/branch/appointments/${other.body.data.id}?branchId=${islamabadId}`,
      booker,
    );
    expect(opened.status).toBe(200);
    expect(opened.body.data.branch).toMatchObject({ id: islamabadId, code: 'ISB' });
    expect(
      (
        await api(
          'post',
          `/branch/appointments/${other.body.data.id}/status?branchId=${islamabadId}`,
          booker,
        ).send({
          status: 'completed',
        })
      ).status,
    ).toBe(200);
    const patientId = other.body.data.patientId as string;
    expect((await api('get', `/branch/patients/${patientId}?branchId=${islamabadId}`, booker)).status).toBe(
      200,
    );
    expect((await api('get', `/branch/consultations?branchId=${islamabadId}`, booker)).status).toBe(200);
    const link = await api(
      'get',
      `/branch/appointments/${other.body.data.id}/patient-link?branchId=${islamabadId}`,
      booker,
    );
    expect(link.status).toBe(200);
    expect(link.body.data.token).toEqual(expect.any(String));
    expect(
      (
        await api(
          'get',
          `/branch/appointments/${other.body.data.id}/patient-link?branchId=${islamabadId}`,
          lahoreDesk,
        )
      ).status,
    ).toBe(403);

    const edit = await api('patch', `/branch/appointments/${bookedId}?branchId=${islamabadId}`, booker).send({
      timeFrom: '11:30',
      timeTo: '12:00',
    });
    expect(edit.status).toBe(200);
    expect(edit.body.data.timeFrom).toBe('11:30:00');

    const all = await api('get', '/branch/appointments/other-branches?search=03007778899', booker);
    expect(all.body.data).toEqual([
      expect.objectContaining({
        id: other.body.data.id,
        bookedByMe: false,
        branch: expect.objectContaining({ id: islamabadId }),
      }),
    ]);
    const everyone = await api('get', '/branch/appointments/other-branches', booker);
    expect(everyone.body.meta.total).toBe(2);
    const doctors = await api('get', '/branch/appointments/booking-doctors', booker);
    expect(doctors.body.data.map((d: { branchId: string }) => d.branchId)).toEqual(
      doctors.body.data.map(() => islamabadId),
    );
    expect(doctors.body.data.length).toBeGreaterThan(0);
    const byDoctor = await api(
      'get',
      `/branch/appointments/other-branches?doctorId=${doctors.body.data[0].id}`,
      booker,
    );
    expect(byDoctor.status).toBe(200);
    const names = await api('get', '/branch/appointments/entry-names?otherBranches=true', booker);
    expect(names.status).toBe(200);
    const bookerName = (everyone.body.data as { id: string; createdByName: string }[]).find(
      (a) => a.id === bookedId,
    )!.createdByName;
    expect(names.body.data).toContain(bookerName);
    const byEntry = await api(
      'get',
      `/branch/appointments/other-branches?enteredBy=${encodeURIComponent(bookerName)}`,
      booker,
    );
    expect(byEntry.body.data.map((a: { id: string }) => a.id)).toEqual([bookedId]);

    await AppDataSource.query(
      `UPDATE appointments SET created_by = NULL, entered_by_name = 'Zainab Yaseen' WHERE id = $1`,
      [other.body.data.id],
    );
    const ownNames = await api('get', '/branch/appointments/entry-names', islamabadDesk);
    expect(ownNames.body.data).toEqual(expect.arrayContaining(['Zainab Yaseen', bookerName]));
    const imported = await api('get', '/branch/appointments?enteredBy=Zainab%20Yaseen', islamabadDesk);
    expect(imported.body.data.map((a: { id: string }) => a.id)).toEqual([other.body.data.id]);
    const counted = await api(
      'get',
      '/branch/appointments/summary?enteredBy=Zainab%20Yaseen&status=completed',
      islamabadDesk,
    );
    expect(counted.body.data.appointments).toBe(1);
    expect((await api('get', '/branch/appointments/entry-names?otherBranches=true', lahoreDesk)).status).toBe(
      403,
    );

    const mine = await api('get', '/branch/appointments/other-branches?mine=true', booker);
    expect(mine.body.data).toEqual([expect.objectContaining({ id: bookedId, bookedByMe: true })]);

    await AppDataSource.query(
      `UPDATE appointments SET created_by = NULL, entered_by_name = 'zainab  yaseen .' WHERE id = $1`,
      [bookedId],
    );
    const merged = (await api('get', '/branch/appointments/entry-names', islamabadDesk)).body
      .data as string[];
    expect(merged.filter((n) => n.toLowerCase().replace(/[^a-z]/g, '') === 'zainabyaseen')).toHaveLength(1);
    const both = await api('get', '/branch/appointments?enteredBy=ZAINAB%20Yaseen', islamabadDesk);
    expect(both.body.data.map((a: { id: string }) => a.id).sort()).toEqual(
      [bookedId, other.body.data.id].sort(),
    );

    const rename = (id: string, name: string) =>
      AppDataSource.query(`UPDATE appointments SET entered_by_name = $1 WHERE id = $2`, [name, id]);
    const listedNames = async (): Promise<string[]> =>
      (await api('get', '/branch/appointments/entry-names', islamabadDesk)).body.data as string[];
    const total = async (name: string) =>
      (await api('get', `/branch/appointments?enteredBy=${encodeURIComponent(name)}`, islamabadDesk)).body
        .meta.total as number;

    await rename(bookedId, 'Amna Rafiq');
    await rename(other.body.data.id, 'Amna Rafique');
    expect((await listedNames()).filter((n) => n.toLowerCase().startsWith('amna'))).toEqual(['Amna Rafique']);
    expect(await total('Amna Rafiq')).toBe(2);

    await rename(bookedId, 'Ayesha ..');
    await rename(other.body.data.id, 'Ayesha Malik');
    expect((await listedNames()).filter((n) => n.toLowerCase().startsWith('ayesha'))).toEqual([
      'Ayesha Malik',
    ]);
    expect(await total('Ayesha Malik')).toBe(2);
  });

  it('uses a fee discount approved for the own branch on a booking for another branch', async () => {
    const admin = await createStaff(fake, { role: 'branch_admin', branchId: lahoreId });
    const lahoreAdmin = await createStaff(fake, { role: 'branch_admin', branchId: lahoreId });
    const granted = await api('patch', `/branch/staff/${admin.id}?branchId=${lahoreId}`, owner).send({
      canBookAllBranches: true,
    });
    expect(granted.status).toBe(200);
    const ask = async (who: { id: string }, extra: object = {}) => {
      const asked = await api('post', '/branch/discount-requests', who).send({
        purpose: 'appointment',
        saleAmount: '7000',
        discountPercent: '28.58',
        ...extra,
      });
      expect(asked.status).toBe(201);
      await api('post', `/admin/discount-requests/${asked.body.data.id}/approve`, owner).send({});
      return asked.body.data.id as string;
    };
    const book = (who: { id: string }, discountRequestId: string, overrides: object = {}) =>
      api('post', `/branch/appointments?branchId=${islamabadId}`, who).send(
        booking({
          patient: { name: 'Asiya', phone: '03005550101', city: 'Karachi' },
          date: '2026-12-03',
          fee: '7000',
          discountAmount: '2000',
          discountRequestId,
          ...overrides,
        }),
      );

    const approved = await ask(admin);
    expect((await book(admin, approved, { discountAmount: '2500' })).status).toBe(422);
    const booked = await book(admin, approved);
    expect(booked.status).toBe(201);
    expect(booked.body.data).toMatchObject({ branchId: islamabadId, discountAmount: '2000.00' });
    const id = booked.body.data.id;
    const [used] = await AppDataSource.query(
      'SELECT status, appointment_id AS "appointmentId" FROM discount_requests WHERE id = $1',
      [approved],
    );
    expect(used).toEqual({ status: 'used', appointmentId: id });

    const again = {
      timeFrom: '15:00',
      timeTo: '15:30',
      patient: undefined,
      patientId: booked.body.data.patientId,
    };
    expect((await book(admin, approved, again)).status).toBe(422);
    expect((await book(islamabadDesk, await ask(lahoreAdmin), again)).status).toBe(422);

    const more = await ask(admin, { appointmentId: id, discountPercent: '50' });
    const raised = await api('patch', `/branch/appointments/${id}?branchId=${islamabadId}`, admin).send({
      discountAmount: '3500',
      discountRequestId: more,
    });
    expect(raised.status).toBe(200);
    expect(raised.body.data.discountAmount).toBe('3500.00');
    const refused = await api('post', '/branch/discount-requests', lahoreAdmin).send({
      purpose: 'appointment',
      saleAmount: '7000',
      discountPercent: '50',
      appointmentId: id,
    });
    expect(refused.status).toBe(400);
  });

  it('lets the front desk and a doctor ask for a fee discount, not for a sale discount', async () => {
    const doctor = await createStaff(fake, { role: 'doctor', branchId: lahoreId });
    const dispatcher = await createStaff(fake, { role: 'dispatcher', branchId: lahoreId });
    const ask = (who: { id: string }, purpose: string) =>
      api('post', '/branch/discount-requests', who).send({
        purpose,
        saleAmount: '7000',
        discountPercent: '20',
      });
    const mine: Record<string, string> = {};
    for (const who of [lahoreDesk, doctor]) {
      const asked = await ask(who, 'appointment');
      expect(asked.status).toBe(201);
      mine[who.id] = asked.body.data.id;
      expect((await ask(who, 'sale')).status).toBe(403);
    }
    for (const who of [lahoreDesk, doctor]) {
      const seen = await api('get', '/branch/discount-requests', who);
      expect(seen.status).toBe(200);
      expect(seen.body.data.map((r: { id: string }) => r.id)).toEqual([mine[who.id]]);
      expect((await api('get', '/branch/discount-requests/requesters', who)).status).toBe(403);
    }
    expect((await ask(dispatcher, 'appointment')).status).toBe(403);

    const requestId = mine[lahoreDesk.id];
    await api('post', `/admin/discount-requests/${requestId}/approve`, owner).send({});
    const followed = await api('get', `/branch/discount-requests?ids=${requestId}`, lahoreDesk);
    expect(followed.body.data).toEqual([expect.objectContaining({ id: requestId, status: 'approved' })]);
  });

  it('keeps every non-clinical module locked to the own branch', async () => {
    expect((await api('get', `/branch/patients?branchId=${islamabadId}`, lahoreDesk)).status).toBe(403);
    expect((await api('get', `/branch/sales?branchId=${islamabadId}`, booker)).status).toBe(403);
    expect((await api('get', `/branch/appointment-payments?branchId=${islamabadId}`, booker)).status).toBe(
      403,
    );
  });
});
