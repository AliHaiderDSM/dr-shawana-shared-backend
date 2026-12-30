import request from 'supertest';
import { bearer, createBranch, createStaff, TEST_PASSWORD } from '../../../tests/helpers/fixtures';
import { AppDataSource } from '../../database/data-source';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { catalogService } from '../prescriptions/prescriptions.service';

const fake = installFakeSupabase();
const app = createApp();

describe('doctor app', () => {
  let admin: { id: string };
  let frontDesk: { id: string };
  let doctorUser: { id: string };
  let otherDoctorUser: { id: string };
  let doctorId: string;
  let patientId: string;
  let strangerId: string;
  let appointmentId: string;
  let consultationId: string;
  let patientToken: string;

  const staff = (method: 'get' | 'post' | 'put' | 'patch', path: string, who: { id: string }) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));

  beforeAll(async () => {
    const lahore = (await createBranch({ code: 'LHD' })).id;
    await catalogService.seedBranch(lahore);
    const karachi = (await createBranch({ code: 'KHD' })).id;
    admin = await createStaff(fake, { role: 'branch_admin', branchId: lahore });
    frontDesk = await createStaff(fake, { role: 'front_desk', branchId: lahore });
    const karachiDesk = await createStaff(fake, { role: 'front_desk', branchId: karachi });
    doctorUser = await createStaff(fake, { role: 'doctor', branchId: lahore });
    otherDoctorUser = await createStaff(fake, { role: 'doctor', branchId: lahore });
    doctorId = (
      await staff('post', '/branch/doctors', admin).send({
        staffId: doctorUser.id,
        displayName: 'Dr. Shawana',
      })
    ).body.data.id;
    await staff('post', '/branch/doctors', admin).send({
      staffId: otherDoctorUser.id,
      displayName: 'Dr. Other',
    });
    patientId = (
      await staff('post', '/branch/patients', frontDesk).send({
        name: 'Hina',
        phone: '923005550101',
        city: 'Lahore',
      })
    ).body.data.id;
    strangerId = (
      await staff('post', '/branch/patients', karachiDesk).send({
        name: 'Sara',
        phone: '923005550102',
        city: 'Karachi',
      })
    ).body.data.id;
    appointmentId = (
      await staff('post', '/branch/appointments', frontDesk).send({
        patientId,
        doctorId,
        date: '2026-09-01',
        timeFrom: '10:00',
        timeTo: '10:30',
        mode: 'physical',
        visitType: 'new',
      })
    ).body.data.id;
    consultationId = (await staff('post', `/branch/appointments/${appointmentId}/consultation`, doctorUser))
      .body.data.id;
    const { code } = (await staff('post', `/branch/patients/${patientId}/app-access/code`, frontDesk)).body
      .data;
    patientToken = (
      await request(app).post('/api/v1/patient/auth/login').send({ phone: '03005550101', code })
    ).body.data.accessToken;
  });

  it('is for doctors only', async () => {
    expect((await staff('get', '/doctor/home', frontDesk)).status).toBe(403);
    expect((await request(app).get('/api/v1/doctor/home')).status).toBe(401);
  });

  it('shows the home counts and only the doctor’s own patients', async () => {
    const home = await staff('get', '/doctor/home', doctorUser);
    expect(home.status).toBe(200);
    expect(home.body.data).toMatchObject({
      doctor: { id: doctorId, name: 'Dr. Shawana' },
      counts: { patients: 1, unread: 0 },
    });
    const list = (await staff('get', '/doctor/patients', doctorUser)).body.data as {
      id: string;
      visits: number;
    }[];
    expect(list.map((p) => p.id)).toEqual([patientId]);
    expect(list[0]).toMatchObject({ visits: 1, conversationId: null });
    expect((await staff('get', '/doctor/patients?search=hin', doctorUser)).body.data).toHaveLength(1);
    expect((await staff('get', '/doctor/patients?search=zzz', doctorUser)).body.data).toHaveLength(0);
    expect((await staff('get', '/doctor/patients', otherDoctorUser)).body.data).toEqual([]);
    expect((await staff('get', `/doctor/patients/${strangerId}`, doctorUser)).status).toBe(404);
    expect((await staff('get', `/doctor/patients/${patientId}`, otherDoctorUser)).status).toBe(404);
  });

  it('lists the doctor’s past and upcoming appointments', async () => {
    const past = await staff('get', '/doctor/appointments?when=past', doctorUser);
    expect(past.status).toBe(200);
    expect(past.body.data).toMatchObject({
      page: 1,
      hasMore: false,
      items: [{ id: appointmentId, date: '2026-09-01', timeFrom: '10:00', patient: { id: patientId } }],
    });
    expect((await staff('get', '/doctor/appointments', doctorUser)).body.data.items).toEqual([]);
    expect((await staff('get', '/doctor/appointments?when=past', otherDoctorUser)).body.data.items).toEqual(
      [],
    );
    expect((await staff('get', '/doctor/appointments?when=soon', doctorUser)).status).toBe(400);
    const september = await staff('get', '/doctor/appointments?month=2026-09', doctorUser);
    expect(september.body.data).toMatchObject({ hasMore: false, items: [{ id: appointmentId }] });
    expect((await staff('get', '/doctor/appointments?month=2026-10', doctorUser)).body.data.items).toEqual(
      [],
    );
    expect((await staff('get', '/doctor/appointments?month=2026-13', doctorUser)).status).toBe(400);
    expect((await staff('get', '/doctor/home', doctorUser)).body.data.schedule).toEqual([]);
    expect((await staff('get', '/doctor/home', doctorUser)).body.data.counts.appointments).toBe(1);
  });

  it('writes clinical remarks and shows the patient file by date', async () => {
    const saved = await staff('put', `/doctor/consultations/${consultationId}/remarks`, doctorUser).send({
      remarks: '<p><strong>Start</strong> BHRT</p>',
    });
    expect(saved.status).toBe(200);
    expect(
      (
        await staff('put', `/doctor/consultations/${consultationId}/remarks`, otherDoctorUser).send({
          remarks: 'x',
        })
      ).status,
    ).toBe(404);
    const file = (await staff('get', `/doctor/patients/${patientId}`, doctorUser)).body.data;
    expect(file.patient).toMatchObject({ id: patientId, name: 'Hina' });
    expect(file.appointments[0]).toMatchObject({ id: appointmentId, date: '2026-09-01', mine: true });
    expect(file.remarks[0]).toMatchObject({
      consultationId,
      remarks: '<p><strong>Start</strong> BHRT</p>',
      editable: true,
      branch: expect.any(String),
      doctor: 'Dr. Shawana',
    });
    expect(file.prescriptions).toEqual([]);
    expect(file.records).toEqual([]);
    expect(file.bloodWork).toEqual({ dates: [], tests: [] });
  });

  it('sets educational resources on the doctor’s own latest consultation only', async () => {
    const saved = await staff(
      'put',
      `/doctor/consultations/${consultationId}/educational-resources`,
      doctorUser,
    ).send({
      glpDietPlan: 'yes',
      generalDietPlan: 'no',
      liverDetox: 'yes',
      skinCareRoutine: null,
      hairCareRoutine: null,
      pcos: 'yes',
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data.values).toMatchObject({ glpDietPlan: 'yes', generalDietPlan: 'no', pcos: 'yes' });
    expect(
      (
        await staff(
          'put',
          `/doctor/consultations/${consultationId}/educational-resources`,
          otherDoctorUser,
        ).send({ glpDietPlan: 'yes' })
      ).status,
    ).toBe(404);
    const file = (await staff('get', `/doctor/patients/${patientId}`, doctorUser)).body.data;
    expect(file.educationalResources).toMatchObject({
      consultationId,
      values: { glpDietPlan: 'yes', generalDietPlan: 'no', liverDetox: 'yes', pcos: 'yes' },
    });
  });

  it('writes the plan of treatment on the doctor’s own prescription only', async () => {
    const prescriptionId = (
      await staff('post', '/branch/prescriptions', doctorUser).send({
        consultationId,
        diagnosis: 'Follow-up',
        followupDate: '2099-12-31',
      })
    ).body.data.id;
    const path = `/doctor/prescriptions/${prescriptionId}/plan`;
    const saved = await staff('put', path, doctorUser).send({ planTreatment: '<p>Start <em>BHRT</em></p>' });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toEqual({ prescriptionId, planTreatment: '<p>Start <em>BHRT</em></p>' });
    expect((await staff('put', path, otherDoctorUser).send({ planTreatment: 'x' })).status).toBe(404);
    expect((await staff('put', path, frontDesk).send({ planTreatment: 'x' })).status).toBe(403);
    expect((await staff('put', path, doctorUser).send({})).status).toBe(400);

    const file = (await staff('get', `/doctor/patients/${patientId}`, doctorUser)).body.data;
    expect(file.prescriptions[0]).toMatchObject({
      id: prescriptionId,
      planTreatment: '<p>Start <em>BHRT</em></p>',
      editable: true,
    });
    const printed = (await staff('get', `/branch/prescriptions/${prescriptionId}`, doctorUser)).body.data;
    expect(printed.planTreatment).toBe('<p>Start <em>BHRT</em></p>');

    await staff('put', path, doctorUser).send({ planTreatment: '   ' });
    const cleared = (await staff('get', `/doctor/patients/${patientId}`, doctorUser)).body.data;
    expect(cleared.prescriptions[0].planTreatment).toBeNull();
    await request(app).delete(`/api/v1/branch/prescriptions/${prescriptionId}`).set(bearer(admin));
  });

  it('changes the follow up date from the app and records where it was changed', async () => {
    const prescriptionId = (
      await staff('post', '/branch/prescriptions', doctorUser).send({
        consultationId,
        diagnosis: 'Follow-up',
        followupDate: '2099-12-30',
      })
    ).body.data.id;
    const path = `/doctor/prescriptions/${prescriptionId}/follow-up`;
    const first = (await staff('get', `/doctor/patients/${patientId}`, doctorUser)).body.data;
    expect(first.prescriptions[0]).toMatchObject({ followupDate: '2099-12-30', followupChange: null });

    expect((await staff('put', path, otherDoctorUser).send({ followupDate: '2099-11-01' })).status).toBe(404);
    expect((await staff('put', path, frontDesk).send({ followupDate: '2099-11-01' })).status).toBe(403);
    expect((await staff('put', path, doctorUser).send({ followupDate: 'soon' })).status).toBe(400);
    expect((await staff('put', path, doctorUser).send({ followupDate: '2020-01-01' })).status).toBe(400);

    const saved = await staff('put', path, doctorUser).send({ followupDate: '2099-11-01' });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      prescriptionId,
      followupDate: '2099-11-01',
      followupChange: { via: 'app', at: expect.any(String), by: expect.any(String) },
    });
    const file = (await staff('get', `/doctor/patients/${patientId}`, doctorUser)).body.data;
    expect(file.prescriptions[0]).toMatchObject({
      followupDate: '2099-11-01',
      followupChange: { via: 'app' },
    });
    const followUps = (await staff('get', '/branch/prescriptions/follow-ups', admin)).body.data;
    expect(followUps).toEqual([
      expect.objectContaining({
        prescriptionId,
        followupDate: '2099-11-01',
        followupChange: expect.objectContaining({ via: 'app' }),
      }),
    ]);

    await staff('patch', `/branch/prescriptions/${prescriptionId}`, doctorUser).send({
      diagnosis: 'Same date',
    });
    expect(
      (await staff('get', `/branch/prescriptions/${prescriptionId}`, doctorUser)).body.data.followupChange,
    ).toMatchObject({ via: 'app' });

    const fromDashboard = await staff('patch', `/branch/prescriptions/${prescriptionId}`, doctorUser).send({
      followupDate: '2099-10-01',
    });
    expect(fromDashboard.body.data).toMatchObject({
      followupDate: '2099-10-01',
      followupChange: { via: 'dashboard', by: expect.any(String) },
    });
    await request(app).delete(`/api/v1/branch/prescriptions/${prescriptionId}`).set(bearer(admin));
  });

  it('adds and edits separate plans of treatment with ticked medicines and blood tests', async () => {
    const options = (await staff('get', '/doctor/plan-options', doctorUser)).body.data;
    expect(options.medicines.length).toBeGreaterThan(0);
    expect(options.bloodWork.length).toBeGreaterThan(0);
    expect(options.bloodWork.every((o: { category: string }) => o.category === 'lab')).toBe(true);
    expect(
      options.medicines.every((o: { category: string }) =>
        ['supplement', 'medicine', 'glp', 'bhrt'].includes(o.category),
      ),
    ).toBe(true);
    expect((await staff('get', '/doctor/plan-options', frontDesk)).status).toBe(403);
    const medicine = options.medicines[0];
    const test = options.bloodWork[0];

    const add = (who: { id: string }, id: string, body: object) =>
      staff('post', `/doctor/patients/${id}/plans`, who).send(body);
    const created = await add(doctorUser, patientId, {
      plan: '<p>Lose <strong>4 kg</strong></p>',
      catalogItemIds: [medicine.id, test.id],
    });
    expect(created.status).toBe(201);
    const planId = created.body.data.id;
    expect(created.body.data.items).toEqual([
      expect.objectContaining({ catalogItemId: medicine.id, kind: 'medicine', name: medicine.name }),
      expect.objectContaining({ catalogItemId: test.id, kind: 'blood_work', name: test.name }),
    ]);

    const onlyTests = await add(doctorUser, patientId, { plan: null, catalogItemIds: [test.id] });
    expect(onlyTests.status).toBe(201);
    expect(onlyTests.body.data.plan).toBeNull();

    const body = { plan: '<p>x</p>', catalogItemIds: [] };
    expect((await add(doctorUser, strangerId, body)).status).toBe(404);
    expect((await add(otherDoctorUser, patientId, body)).status).toBe(404);
    expect((await add(frontDesk, patientId, body)).status).toBe(403);
    expect((await add(doctorUser, patientId, { plan: '<p> </p>', catalogItemIds: [] })).status).toBe(400);
    expect((await add(doctorUser, patientId, { plan: 'x' })).status).toBe(400);
    expect(
      (
        await add(doctorUser, patientId, {
          plan: null,
          catalogItemIds: ['00000000-0000-4000-8000-000000000000'],
        })
      ).status,
    ).toBe(400);

    const edited = await staff('put', `/doctor/plans/${planId}`, doctorUser).send({
      plan: '<p>Lose 5 kg</p>',
      catalogItemIds: [test.id],
    });
    expect(edited.status).toBe(200);
    expect((await staff('put', `/doctor/plans/${planId}`, otherDoctorUser).send(body)).status).toBe(404);

    const file = (await staff('get', `/doctor/patients/${patientId}`, doctorUser)).body.data;
    expect(file.plans).toHaveLength(2);
    expect(file.plans.find((p: { id: string }) => p.id === planId)).toMatchObject({
      plan: '<p>Lose 5 kg</p>',
      items: [expect.objectContaining({ catalogItemId: test.id, kind: 'blood_work' })],
      doctor: 'Dr. Shawana',
      editable: true,
      branch: expect.any(String),
      date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
  });

  it('shows the patient their own plans with medicines and blood tests', async () => {
    const res = await request(app)
      .get('/api/v1/patient/treatment-plans')
      .set({ Authorization: 'Bearer ' + patientToken });
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    const withText = res.body.data.find((p: { plan: string | null }) => p.plan);
    expect(withText).toMatchObject({ plan: '<p>Lose 5 kg</p>', doctor: 'Dr. Shawana', medicines: [] });
    expect(withText.bloodWork).toHaveLength(1);
    expect(withText.bloodWork[0]).toEqual({ name: expect.any(String), groupName: expect.any(String) });
    expect(withText).not.toHaveProperty('items');
    expect((await request(app).get('/api/v1/patient/treatment-plans')).status).toBe(401);
  });

  it('tells the patient when a plan is added or changed', async () => {
    const patientCall = (method: 'post', url: string) =>
      request(app)
        [method](`/api/v1${url}`)
        .set({ Authorization: `Bearer ${patientToken}` });
    expect(
      (
        await patientCall('post', '/patient/push-token').send({
          token: 'ExponentPushToken[plan1]',
          platform: 'android',
        })
      ).status,
    ).toBe(204);
    const options = (await staff('get', '/doctor/plan-options', doctorUser)).body.data;
    const pushed = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response('{}', { status: 200 }));
    const sent = () =>
      pushed.mock.calls.map(([, init]) => JSON.parse(String(init?.body))[0] as Record<string, unknown>);
    try {
      const created = await staff('post', `/doctor/patients/${patientId}/plans`, doctorUser).send({
        plan: null,
        catalogItemIds: [options.medicines[0].id],
      });
      expect(created.status).toBe(201);
      const planId = created.body.data.id;
      expect(sent()[0]).toMatchObject({
        to: 'ExponentPushToken[plan1]',
        title: 'Dr. Shawana',
        body: 'Added medicines to your plan.',
        data: { type: 'treatment_plan', planId },
      });

      await staff('put', `/doctor/plans/${planId}`, doctorUser).send({
        plan: null,
        catalogItemIds: [options.medicines[0].id, options.bloodWork[0].id],
      });
      expect(sent()[1]).toMatchObject({ body: 'Updated your blood tests.', data: { planId } });

      await staff('put', `/doctor/plans/${planId}`, doctorUser).send({
        plan: null,
        catalogItemIds: [options.bloodWork[0].id, options.medicines[0].id],
      });
      expect(pushed).toHaveBeenCalledTimes(2);

      await staff('put', `/doctor/plans/${planId}`, doctorUser).send({
        plan: '<p>Walk daily</p>',
        catalogItemIds: [],
      });
      expect(sent()[2]).toMatchObject({ body: 'Updated your plan of treatment.' });

      const chat = await request(app)
        .get(`/api/v1/patient/chats/${doctorId}/messages`)
        .set({ Authorization: `Bearer ${patientToken}` });
      expect(chat.status).toBe(200);
      const planMessages = chat.body.data.items.filter((m: { planId: string | null }) => m.planId === planId);
      const medicine = options.medicines[0].name;
      const test = options.bloodWork[0].name;
      expect(planMessages.map((m: { body: string }) => m.body).sort()).toEqual(
        [
          `Added medicines to your plan.\nMedicines: ${medicine}`,
          `Updated your blood tests.\nBlood tests added: ${test}`,
          `Updated your plan of treatment.\nPlan of treatment: Walk daily\nMedicines removed: ${medicine}\nBlood tests removed: ${test}`,
        ].sort(),
      );
      expect(planMessages[0]).toMatchObject({ sender: 'doctor', planId });

      const mine = await request(app)
        .get('/api/v1/patient/treatment-plans')
        .set({ Authorization: `Bearer ${patientToken}` });
      const edited = mine.body.data.find((p: { id: string }) => p.id === planId);
      expect(new Date(edited.updatedAt).getTime()).toBeGreaterThanOrEqual(
        new Date(edited.createdAt).getTime(),
      );
    } finally {
      pushed.mockRestore();
    }
  });

  it('adds imaging to a plan and lists plan medicines with the patient medicines', async () => {
    const options = (await staff('get', '/doctor/plan-options', doctorUser)).body.data;
    expect(options.imaging.length).toBeGreaterThan(0);
    expect(options.imaging.every((o: { category: string }) => o.category === 'imaging')).toBe(true);
    const scan = options.imaging[0];
    const medicine = options.medicines[0];
    const created = await staff('post', `/doctor/patients/${patientId}/plans`, doctorUser).send({
      plan: null,
      catalogItemIds: [scan.id, medicine.id],
    });
    expect(created.status).toBe(201);
    const planId = created.body.data.id;

    const plans = await request(app)
      .get('/api/v1/patient/treatment-plans')
      .set({ Authorization: `Bearer ${patientToken}` });
    expect(plans.body.data.find((p: { id: string }) => p.id === planId)).toMatchObject({
      imaging: [{ name: scan.name, groupName: scan.groupName }],
      medicines: [expect.objectContaining({ name: medicine.name })],
      bloodWork: [],
    });

    const medicines = await request(app)
      .get('/api/v1/patient/medicines')
      .set({ Authorization: `Bearer ${patientToken}` });
    expect(medicines.status).toBe(200);
    const fromPlan = medicines.body.data.find((v: { planId: string | null }) => v.planId === planId);
    expect(fromPlan).toMatchObject({
      key: `plan-${planId}`,
      source: 'plan',
      prescriptionId: null,
      doctor: 'Dr. Shawana',
      items: [expect.objectContaining({ name: medicine.name, category: medicine.category })],
    });
    expect(fromPlan.items.some((i: { name: string }) => i.name === scan.name)).toBe(false);
  });

  it('shows the plans on the dashboard for the branch only', async () => {
    const res = await staff('get', `/branch/patients/${patientId}/treatment-plans`, admin);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(2);
    expect(res.body.data[0]).toEqual(
      expect.objectContaining({
        doctor: 'Dr. Shawana',
        medicines: expect.any(Array),
        bloodWork: expect.any(Array),
        createdAt: expect.any(String),
      }),
    );
    expect(res.body.data[0]).not.toHaveProperty('items');

    const editableFor = async (who: { id: string }) =>
      (await staff('get', `/branch/patients/${patientId}/treatment-plans`, who)).body.data.map(
        (p: { editable: boolean }) => p.editable,
      ) as boolean[];
    expect((await editableFor(doctorUser)).every(Boolean)).toBe(true);
    expect((await editableFor(otherDoctorUser)).some(Boolean)).toBe(false);
    expect((await editableFor(admin)).some(Boolean)).toBe(false);

    const options = (await staff('get', '/doctor/plan-options', doctorUser)).body.data;
    const created = await staff('post', `/doctor/patients/${patientId}/plans`, doctorUser).send({
      plan: null,
      catalogItemIds: [options.medicines[0].id, options.bloodWork[0].id],
    });
    const listed = await staff('get', `/branch/patients/${patientId}/treatment-plans`, doctorUser);
    expect(listed.body.data.find((p: { id: string }) => p.id === created.body.data.id)).toMatchObject({
      editable: true,
      medicines: [{ catalogItemId: options.medicines[0].id, name: options.medicines[0].name }],
      bloodWork: [{ catalogItemId: options.bloodWork[0].id, name: options.bloodWork[0].name }],
    });

    const elsewhere = (await createBranch({ code: 'KH2' })).id;
    const otherAdmin = await createStaff(fake, { role: 'branch_admin', branchId: elsewhere });
    const other = await staff('get', `/branch/patients/${patientId}/treatment-plans`, otherAdmin);
    expect(other.status).toBe(200);
    expect(other.body.data).toEqual([]);
  });

  it('shows blood work for the chart and table', async () => {
    const added = await staff('post', `/branch/patients/${patientId}/blood-work`, doctorUser).send({
      results: [
        { test: 'fsh', value: '20.5', testDate: '2026-08-01' },
        { test: 'fsh', value: '12', testDate: '2026-09-01' },
        { test: 'tsh', value: '2.1', testDate: '2026-09-01' },
      ],
    });
    expect(added.status).toBe(201);
    const { bloodWork } = (await staff('get', `/doctor/patients/${patientId}`, doctorUser)).body.data;
    expect(bloodWork.dates).toEqual(['2026-08-01', '2026-09-01']);
    expect(bloodWork.tests).toMatchObject([
      {
        test: 'fsh',
        unit: 'mIU/mL',
        points: [
          { date: '2026-08-01', value: 20.5, us: '20.5', international: '20.5' },
          { date: '2026-09-01', value: 12 },
        ],
      },
      { test: 'tsh', unit: 'µIU/mL', points: [{ date: '2026-09-01', value: 2.1 }] },
    ]);
  });

  it('tells which branch each record is from and when it came in', async () => {
    const saved = await staff('post', `/branch/patients/${patientId}/medical-records`, frontDesk)
      .field('data', JSON.stringify({ type: 'medical_record', date: '2026-09-02', note: 'CBC' }))
      .attach('files', Buffer.from('%PDF-1.4'), { filename: 'cbc.pdf', contentType: 'application/pdf' });
    expect(saved.status).toBe(201);
    const { records } = (await staff('get', `/doctor/patients/${patientId}`, doctorUser)).body.data;
    expect(records[0]).toMatchObject({
      note: 'CBC',
      branch: expect.any(String),
      createdAt: expect.any(String),
      files: [{ name: 'cbc.pdf' }],
    });
  });

  it('lets the doctor update the own profile', async () => {
    const before = await staff('get', '/doctor/profile', doctorUser);
    expect(before.status).toBe(200);
    expect(before.body.data).toMatchObject({ id: doctorId, displayName: 'Dr. Shawana' });
    const saved = await staff('put', '/doctor/profile', doctorUser).send({
      displayName: 'Dr. Shawana Malik',
      details: 'MBBS, FCPS (Gynae)',
      phone: '0321 5550000',
    });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      displayName: 'Dr. Shawana Malik',
      details: 'MBBS, FCPS (Gynae)',
      phone: '0321 5550000',
    });
    expect((await staff('get', '/doctor/home', doctorUser)).body.data.doctor.name).toBe('Dr. Shawana Malik');
    expect((await staff('put', '/doctor/profile', doctorUser).send({})).status).toBe(400);
    expect((await staff('put', '/doctor/profile', frontDesk).send({ displayName: 'X' })).status).toBe(403);
    await staff('put', '/doctor/profile', doctorUser).send({ displayName: 'Dr. Shawana' }).expect(200);
  });

  it('keeps one phone number per doctor, because doctors log in to the app with it', async () => {
    const taken = await staff('put', '/doctor/profile', otherDoctorUser).send({ phone: '+92 321 5550000' });
    expect(taken.status).toBe(409);
    expect(taken.body.error.message).toContain('already used by');
    const byAdmin = await request(app)
      .patch(`/api/v1/branch/staff/${otherDoctorUser.id}`)
      .set(bearer(admin))
      .send({ phone: '03215550000' });
    expect(byAdmin.status).toBe(409);
    const newDoctor = await request(app).post('/api/v1/branch/staff').set(bearer(admin)).send({
      role: 'doctor',
      firstName: 'Same',
      lastName: 'Phone',
      email: 'same.phone@dsm.test',
      username: 'samephone',
      password: 'Doctor12345',
      phone: '0321-5550000',
    });
    expect(newDoctor.status).toBe(409);
    expect(
      (await staff('put', '/doctor/profile', otherDoctorUser).send({ phone: '0321 5550001' })).status,
    ).toBe(200);
    expect((await staff('put', '/doctor/profile', doctorUser).send({ phone: '0321 5550000' })).status).toBe(
      200,
    );
  });

  it('starts a chat, sends to the patient and gets a push when the patient answers', async () => {
    const opened = await staff('post', `/doctor/patients/${patientId}/chat`, doctorUser);
    expect(opened.status).toBe(200);
    const conversationId = opened.body.data.conversationId as string;
    expect(
      (await staff('post', `/doctor/patients/${patientId}/chat`, doctorUser)).body.data.conversationId,
    ).toBe(conversationId);
    expect(
      (
        await staff('post', '/doctor/push-token', doctorUser).send({
          token: 'ExponentPushToken[doc1]',
          platform: 'android',
        })
      ).status,
    ).toBe(204);

    const pushed = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response('{}', { status: 200 }));
    try {
      const first = await staff('post', `/branch/chats/${conversationId}/messages`, doctorUser).send({
        body: 'How are you feeling?',
      });
      expect(first.status).toBe(201);
      const reply = await request(app)
        .post(`/api/v1/patient/chats/${doctorId}/messages`)
        .set({ Authorization: `Bearer ${patientToken}` })
        .send({ body: 'Better, thank you' });
      expect(reply.status).toBe(201);
      const toDoctor = pushed.mock.calls.find(([, init]) =>
        String(init?.body).includes('ExponentPushToken[doc1]'),
      );
      expect(JSON.parse(String(toDoctor?.[1]?.body))[0]).toMatchObject({
        title: 'Hina',
        data: { type: 'doctor_chat', conversationId, patientId },
      });
    } finally {
      pushed.mockRestore();
    }
    const home = (await staff('get', '/doctor/home', doctorUser)).body.data;
    expect(home.counts.unread).toBe(1);
    expect(home.chats[0]).toMatchObject({ conversationId, patient: { id: patientId }, unread: 1 });
    expect(
      (
        await staff('post', '/doctor/push-token/remove', doctorUser).send({
          token: 'ExponentPushToken[doc1]',
        })
      ).status,
    ).toBe(204);
  });

  it('logs both sides in from one form and sends each to its own side', async () => {
    const login = (identifier: string, password: string) =>
      request(app).post('/api/v1/app/login').send({ identifier, password });
    await request(app)
      .post('/api/v1/patient/me/password')
      .set({ Authorization: `Bearer ${patientToken}` })
      .send({ password: 'Patient123' })
      .expect(204);
    const patient = await login('0300 5550101', 'Patient123');
    expect(patient.status).toBe(200);
    expect(patient.body.data).toMatchObject({ role: 'patient', accessToken: expect.any(String) });

    const [doctorRow] = (await AppDataSource.query('SELECT email FROM staff_profiles WHERE id = $1', [
      doctorUser.id,
    ])) as { email: string }[];
    const byEmail = await login(doctorRow!.email, TEST_PASSWORD);
    expect(byEmail.status).toBe(200);
    expect(byEmail.body.data).toMatchObject({ role: 'doctor', refreshToken: expect.any(String) });

    await AppDataSource.query("UPDATE staff_profiles SET phone = '0321-7778899' WHERE id = $1", [
      doctorUser.id,
    ]);
    expect((await login('+92 321 7778899', TEST_PASSWORD)).body.data).toMatchObject({ role: 'doctor' });

    const [deskRow] = (await AppDataSource.query('SELECT email FROM staff_profiles WHERE id = $1', [
      frontDesk.id,
    ])) as { email: string }[];
    expect((await login(deskRow!.email, TEST_PASSWORD)).status).toBe(403);
    expect((await login('03005550101', 'wrong-pass')).status).toBe(401);
    expect((await login(doctorRow!.email, 'wrong-pass')).status).toBe(401);
  });

  it('shows only medicines and supplements of the doctor’s own patient', async () => {
    const prescription = await staff('post', '/branch/prescriptions', doctorUser).send({
      consultationId,
      date: '2026-09-01',
      diagnosis: 'Perimenopause',
      followupDate: '2026-10-01',
      items: [
        { name: 'Vitamin D', category: 'supplement', dose: '1 daily' },
        { name: 'Metformin', category: 'medicine', dose: '500 mg' },
        { name: 'Sunscreen', category: 'skin_care' },
      ],
    });
    expect(prescription.status).toBe(201);

    const medicines = await staff('get', `/doctor/patients/${patientId}/medicines`, doctorUser);
    expect(medicines.status).toBe(200);
    const fromPrescriptions = (medicines.body.data as { source: string; items: { name: string }[] }[]).filter(
      (v) => v.source === 'prescription',
    );
    expect(fromPrescriptions).toHaveLength(1);
    expect(fromPrescriptions[0]).toMatchObject({
      prescriptionId: prescription.body.data.id,
      doctor: 'Dr. Shawana',
    });
    expect(fromPrescriptions[0]!.items.map((i) => i.name).sort()).toEqual(['Metformin', 'Vitamin D']);
    expect((await staff('get', `/doctor/patients/${patientId}/medicines`, otherDoctorUser)).status).toBe(404);
    expect((await staff('get', `/doctor/patients/${strangerId}/medicines`, doctorUser)).status).toBe(404);
    expect((await staff('get', `/doctor/patients/${patientId}/medicines`, frontDesk)).status).toBe(403);
  });
});
