import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { AuditLog } from '../audit/audit-log.entity';
import { CATALOG_SEED } from './catalog-seed';
import { catalogService } from './prescriptions.service';

const fake = installFakeSupabase();
const app = createApp();

interface CatalogRow {
  id: string;
  code: string;
  name: string;
  defaultDose: string | null;
  isActive: boolean;
}

describe('prescriptions', () => {
  let admin: { id: string };
  let frontDesk: { id: string };
  let doctorUser: { id: string };
  let otherDoctorUser: { id: string };
  let islamabadAdmin: { id: string };
  let lahoreId: string;
  let islamabadId: string;
  let superAdmin: { id: string };
  let managerUser: { id: string };
  let doctorId: string;
  let otherDoctorId: string;
  let patientId: string;
  let consultationId: string;
  let catalog: CatalogRow[];
  let prescriptionId: string;

  const api = (method: 'get' | 'post' | 'patch' | 'delete', path: string, who: { id: string }) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));
  const item = (code: string) => catalog.find((c) => c.code === code) as CatalogRow;

  beforeAll(async () => {
    const lahore = await createBranch({ code: 'LHR' });
    const islamabad = await createBranch({ code: 'ISB' });
    lahoreId = lahore.id;
    islamabadId = islamabad.id;
    await catalogService.seedBranch(lahore.id);
    await catalogService.seedBranch(islamabad.id);
    admin = await createStaff(fake, { role: 'branch_admin', branchId: lahore.id });
    frontDesk = await createStaff(fake, { role: 'front_desk', branchId: lahore.id });
    doctorUser = await createStaff(fake, { role: 'doctor', branchId: lahore.id });
    otherDoctorUser = await createStaff(fake, { role: 'doctor', branchId: lahore.id });
    islamabadAdmin = await createStaff(fake, { role: 'branch_admin', branchId: islamabad.id });
    managerUser = await createStaff(fake, { role: 'team_manager', branchId: lahore.id });
    superAdmin = await createStaff(fake, { role: 'super_admin', branchId: null });
    doctorId = (
      await api('post', '/branch/doctors', admin).send({
        staffId: doctorUser.id,
        displayName: 'Dr. Shawana',
        details: 'MBBS',
      })
    ).body.data.id;
    otherDoctorId = (await api('post', '/branch/doctors', admin).send({ staffId: otherDoctorUser.id })).body
      .data.id;
    patientId = (
      await api('post', '/branch/patients', frontDesk).send({
        name: 'Ayesha',
        phone: '923001234567',
        city: 'Lahore',
      })
    ).body.data.id;
    const appointmentId = (
      await api('post', '/branch/appointments', frontDesk).send({
        patientId,
        doctorId,
        date: '2026-09-01',
        timeFrom: '10:00',
        timeTo: '10:30',
        mode: 'physical',
        visitType: 'new',
      })
    ).body.data.id;
    consultationId = (await api('post', `/branch/appointments/${appointmentId}/consultation`, doctorUser))
      .body.data.id;
  });

  describe('catalog', () => {
    it('is seeded idempotently, and a new branch gets it on creation', async () => {
      const res = await api('get', '/branch/prescription-catalog', doctorUser);
      expect(res.status).toBe(200);
      catalog = res.body.data;
      const active = CATALOG_SEED.filter((c) => c.isActive).length;
      expect(catalog).toHaveLength(active);
      expect(catalog[0]).toMatchObject({ code: 'pres_fsh', name: 'FSH' });
      expect(item('pres_progest1')).toMatchObject({ defaultDose: 'Take one capsule every day at bed time' });

      const all = await api('get', '/branch/prescription-catalog?includeInactive=true', admin);
      expect(all.body.data).toHaveLength(CATALOG_SEED.length);
      expect(await catalogService.seedBranch((await branchOf(admin)) as string)).toBe(0);

      const branch = await api('post', '/admin/branches', superAdmin).send({
        name: 'Multan',
        code: 'MUX',
        city: 'Multan',
      });
      expect(branch.status).toBe(201);
      const multan = await api(
        'get',
        `/branch/prescription-catalog?branchId=${branch.body.data.id}`,
        superAdmin,
      );
      expect(multan.body.data).toHaveLength(active);
    });

    it('lets only the branch admin manage it', async () => {
      const created = await api('post', '/branch/prescription-catalog', admin).send({
        category: 'supplement',
        groupName: 'Supplements',
        name: 'Probiotic',
        defaultDose: 'one capsule daily',
      });
      expect(created.status).toBe(201);
      expect(created.body.data.code).toMatch(/^custom-/);
      expect((await api('post', '/branch/prescription-catalog', doctorUser).send({})).status).toBe(403);
      const off = await api('patch', `/branch/prescription-catalog/${item('pres_TXA').id}`, admin).send({
        isActive: false,
      });
      expect(off.body.data.isActive).toBe(false);
      expect((await api('get', '/branch/prescription-catalog', frontDesk)).status).toBe(200);
      expect((await api('post', '/branch/prescription-catalog', frontDesk).send({})).status).toBe(403);
    });
  });

  describe('writing prescriptions', () => {
    it('copies catalog items, keeps the catalog dose for every role and allows custom items', async () => {
      const res = await api('post', '/branch/prescriptions', doctorUser).send({
        consultationId,
        date: '2026-09-01',
        diagnosis: 'Perimenopause',
        notes: { blood: 'Fasting sample' },
        planTreatment: '<p>Start BHRT</p>',
        followupDate: '2026-10-01',
        items: [
          { catalogItemId: item('pres_estradiol1').id },
          { catalogItemId: item('pres_fsh').id, optional: true },
          { catalogItemId: item('pres_magnesium').id, dose: 'Elemental 120mg at bedtime' },
          { name: 'Sunscreen SPF 50', category: 'skin_care', dose: 'every morning' },
        ],
      });
      expect(res.status).toBe(201);
      prescriptionId = res.body.data.id;
      expect(res.body.data).toMatchObject({
        patientId,
        doctorId,
        consultationId,
        templateVersion: 'current',
        doctor: { name: 'Dr. Shawana' },
      });
      expect(res.body.data.prescriptionNo).toEqual(expect.any(Number));
      expect(res.body.data.items.map((i: { name: string }) => i.name)).toEqual([
        'FSH',
        'DSM Magnesium Glycinate 800mg',
        'Estradiol BHRT',
        'Sunscreen SPF 50',
      ]);
      expect(res.body.data.items[0].optional).toBe(true);
      expect(res.body.data.items[1].dose).toBe(item('pres_magnesium').defaultDose ?? null);
      expect(res.body.data.items[1].dose).not.toBe('Elemental 120mg at bedtime');
      expect(res.body.data.items[2].instructions).toContain('mid-thigh');
      expect(res.body.data.items[3]).toMatchObject({ catalogItemId: null, groupName: 'Other' });

      const byAdmin = await api('post', '/branch/prescriptions', admin).send({
        consultationId,
        diagnosis: 'Admin override',
        followupDate: '2026-10-01',
        items: [{ catalogItemId: item('pres_magnesium').id, dose: 'Elemental 120mg at bedtime' }],
      });
      expect(byAdmin.status).toBe(201);
      expect(byAdmin.body.data.items[0].dose).toBe(item('pres_magnesium').defaultDose ?? null);
      await AppDataSource.query(
        `UPDATE prescription_items SET dose = 'Elemental 120mg at bedtime' WHERE prescription_id = $1`,
        [byAdmin.body.data.id],
      );
      const adminEdit = await api('patch', `/branch/prescriptions/${byAdmin.body.data.id}`, admin).send({
        items: [{ catalogItemId: item('pres_magnesium').id, dose: 'Changed by admin' }],
      });
      expect(adminEdit.status).toBe(200);
      expect(adminEdit.body.data.items[0]).toMatchObject({ dose: 'Elemental 120mg at bedtime' });
      const doctorEdit = await api('patch', `/branch/prescriptions/${byAdmin.body.data.id}`, doctorUser).send(
        {
          items: [
            {
              catalogItemId: item('pres_magnesium').id,
              dose: 'Changed by doctor',
              instructions: 'Changed too',
            },
          ],
        },
      );
      expect(doctorEdit.status).toBe(200);
      expect(doctorEdit.body.data.items[0]).toMatchObject({ dose: 'Elemental 120mg at bedtime' });
      expect(doctorEdit.body.data.items[0].instructions).not.toBe('Changed too');
      await api('delete', `/branch/prescriptions/${byAdmin.body.data.id}`, admin);
    });

    it('dates a prescription of a consultation on the visit day when no date is sent', async () => {
      const res = await api('post', '/branch/prescriptions', doctorUser).send({
        consultationId,
        diagnosis: 'Visit day',
        followupDate: '2026-10-01',
      });
      expect(res.status).toBe(201);
      expect(res.body.data.date).toBe('2026-09-01');
      await api('delete', `/branch/prescriptions/${res.body.data.id}`, admin);
    });

    it('rejects inactive or foreign items and bad input', async () => {
      const base = { consultationId, diagnosis: 'x', followupDate: '2026-10-01' };
      expect(
        (
          await api('post', '/branch/prescriptions', doctorUser).send({
            ...base,
            items: [{ catalogItemId: item('pres_TXA').id }],
          })
        ).status,
      ).toBe(400);
      const foreign = (await api('get', '/branch/prescription-catalog', islamabadAdmin)).body.data[0].id;
      expect(
        (
          await api('post', '/branch/prescriptions', doctorUser).send({
            ...base,
            items: [{ catalogItemId: foreign }],
          })
        ).status,
      ).toBe(400);
      expect(
        (await api('post', '/branch/prescriptions', doctorUser).send({ ...base, diagnosis: '' })).status,
      ).toBe(400);
      const noFollowup = await api('post', '/branch/prescriptions', doctorUser).send({
        consultationId,
        diagnosis: 'x',
      });
      expect(noFollowup.status).toBe(400);
      const early = await api('post', '/branch/prescriptions', doctorUser).send({
        ...base,
        followupDate: '2026-08-01',
      });
      expect(early.status).toBe(400);
      expect(JSON.stringify(early.body.error)).toContain('follow up date');
      expect((await api('post', '/branch/prescriptions', doctorUser).send({ diagnosis: 'x' })).status).toBe(
        400,
      );
      expect(
        (await api('post', '/branch/prescriptions', admin).send({ patientId, diagnosis: 'x' })).status,
      ).toBe(400);
    });

    it('keeps doctors to their own prescriptions and lets the front desk write them', async () => {
      const forOther = await api('post', '/branch/prescriptions', doctorUser).send({
        patientId,
        doctorId: otherDoctorId,
        diagnosis: 'x',
        followupDate: '2099-12-31',
      });
      expect(forOther.status).toBe(403);
      const byAdmin = await api('post', '/branch/prescriptions', admin).send({
        patientId,
        doctorId: otherDoctorId,
        diagnosis: 'Admin written',
        followupDate: '2099-12-31',
      });
      expect(byAdmin.status).toBe(201);
      expect((await api('get', `/branch/prescriptions/${byAdmin.body.data.id}`, doctorUser)).status).toBe(
        404,
      );
      const otherDoctorSlip = await api(
        'get',
        `/branch/prescriptions/${byAdmin.body.data.id}/print`,
        doctorUser,
      );
      expect(otherDoctorSlip.status).toBe(200);
      expect(otherDoctorSlip.body.data.prescription.diagnosis).toBe('Admin written');
      expect(
        (await api('get', `/branch/prescriptions/${byAdmin.body.data.id}/print`, managerUser)).status,
      ).toBe(200);
      expect(
        (await api('get', `/branch/prescriptions/${byAdmin.body.data.id}/print`, islamabadAdmin)).status,
      ).toBe(404);
      expect(
        (
          await api('patch', `/branch/prescriptions/${byAdmin.body.data.id}`, doctorUser).send({
            diagnosis: 'y',
          })
        ).status,
      ).toBe(404);
      const own = await api('get', '/branch/prescriptions', doctorUser);
      expect(own.body.data.map((p: { id: string }) => p.id)).toEqual([prescriptionId]);

      const byDesk = await api('post', '/branch/prescriptions', frontDesk).send({
        patientId,
        doctorId,
        diagnosis: 'x',
        followupDate: '2099-12-31',
      });
      expect(byDesk.status).toBe(201);
      expect((await api('get', '/branch/prescriptions', frontDesk)).status).toBe(200);
      expect((await api('delete', `/branch/prescriptions/${byDesk.body.data.id}`, frontDesk)).status).toBe(
        403,
      );
      expect((await api('delete', `/branch/prescriptions/${byDesk.body.data.id}`, admin)).status).toBe(204);
      expect((await api('get', `/branch/prescriptions/${prescriptionId}`, islamabadAdmin)).status).toBe(404);

      const search = await api(
        'get',
        `/branch/prescriptions?search=PRE%23${own.body.data[0].prescriptionNo}`,
        admin,
      );
      expect(search.body.data.map((p: { id: string }) => p.id)).toEqual([prescriptionId]);
    });

    it('lists follow-up patients from the latest prescription of each patient', async () => {
      const followUps = async (who: { id: string }, query = '') => {
        const res = await api('get', `/branch/prescriptions/follow-ups${query}`, who);
        expect(res.status).toBe(200);
        return res.body.data as {
          prescriptionId: string;
          followupDate: string;
          patient: { name: string };
          doctor: { id: string };
          branch: { id: string; code: string };
          nextAppointment: { date: string } | null;
          followUpDone: boolean;
        }[];
      };
      const mine = await followUps(doctorUser);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        prescriptionId,
        followupDate: '2026-10-01',
        patient: { name: 'Ayesha' },
        doctor: { id: doctorId },
        nextAppointment: null,
      });
      const all = await followUps(admin);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatchObject({ followupDate: '2099-12-31', doctor: { id: otherDoctorId } });
      expect(await followUps(admin, '?to=2030-01-01')).toHaveLength(0);
      expect(await followUps(admin, '?state=upcoming')).toHaveLength(1);
      expect(await followUps(admin, '?state=overdue')).toHaveLength(0);
      expect(await followUps(doctorUser, '?state=upcoming')).toHaveLength(0);
      expect(await followUps(doctorUser, '?state=overdue')).toHaveLength(1);
      expect(await followUps(admin, '?search=ayes')).toHaveLength(1);
      expect(await followUps(admin, '?search=nobody')).toHaveLength(0);
      expect(await followUps(islamabadAdmin)).toHaveLength(0);

      const datedId = (
        (await AppDataSource.query(`SELECT id FROM prescriptions WHERE followup_date = '2099-12-31'`)) as {
          id: string;
        }[]
      )[0]?.id;
      await AppDataSource.query('UPDATE prescriptions SET followup_date = NULL WHERE id = $1', [datedId]);
      expect(await followUps(admin)).toHaveLength(0);
      const undated = await followUps(admin, '?followup=no_date');
      expect(undated).toHaveLength(1);
      expect(undated[0]?.followupDate).toBeNull();
      expect(await followUps(admin, '?followup=all')).toHaveLength(1);
      expect(await followUps(admin, '?followup=with_date')).toHaveLength(0);
      expect((await api('get', '/branch/prescriptions/follow-ups?followup=some', admin)).status).toBe(400);
      await AppDataSource.query(`UPDATE prescriptions SET followup_date = '2099-12-31' WHERE id = $1`, [
        datedId,
      ]);
      const everyBranch = await followUps(superAdmin);
      expect(everyBranch).toHaveLength(1);
      expect(everyBranch[0]).toMatchObject({ branch: { id: lahoreId, code: 'LHR' } });
      expect(await followUps(superAdmin, `?branchId=${lahoreId}`)).toHaveLength(1);
      expect(await followUps(superAdmin, `?branchId=${islamabadId}`)).toHaveLength(0);
      expect((await api('get', '/branch/prescriptions', superAdmin)).status).toBe(400);

      const created = await api('post', '/branch/patients', frontDesk).send({
        name: 'Bushra',
        phone: '923007654321',
        city: 'Lahore',
      });
      const newPatientId = created.body.data.id;
      const newAppointmentId = (
        await api('post', '/branch/appointments', frontDesk).send({
          patientId: newPatientId,
          doctorId: otherDoctorId,
          date: '2026-09-02',
          timeFrom: '11:00',
          timeTo: '11:30',
          mode: 'physical',
          visitType: 'new',
        })
      ).body.data.id;
      expect(await followUps(admin)).toHaveLength(1);
      const fresh = await followUps(admin, '?patients=new');
      expect(fresh).toHaveLength(1);
      expect(fresh[0]).toMatchObject({
        prescriptionId: null,
        followupDate: null,
        patient: { name: 'Bushra' },
        doctor: { id: otherDoctorId },
      });
      expect(await followUps(admin, '?patients=all')).toHaveLength(2);
      expect(await followUps(admin, '?patients=all&followup=no_date')).toHaveLength(1);
      expect(await followUps(admin, '?patients=new&state=upcoming')).toHaveLength(0);
      expect(await followUps(doctorUser, '?patients=new')).toHaveLength(0);
      expect(await followUps(doctorUser, '?patients=all')).toHaveLength(1);
      expect(await followUps(superAdmin, '?patients=new')).toHaveLength(1);
      expect(await followUps(islamabadAdmin, '?patients=new')).toHaveLength(0);
      const doctorFiltered = await followUps(admin, `?doctorId=${doctorId}`);
      expect(doctorFiltered).toHaveLength(1);
      expect(doctorFiltered[0]).toMatchObject({ prescriptionId, followupDate: '2026-10-01' });
      expect(await followUps(superAdmin, `?patients=all&doctorId=${doctorId}`)).toHaveLength(
        (await followUps(doctorUser, '?patients=all')).length,
      );
      expect((await api('get', '/branch/prescriptions/follow-ups?patients=some', admin)).status).toBe(400);
      await AppDataSource.query('UPDATE appointments SET deleted_at = now() WHERE id = $1', [
        newAppointmentId,
      ]);

      const [{ appointmentId }] = await AppDataSource.query(
        'SELECT appointment_id AS "appointmentId" FROM consultations WHERE id = $1',
        [consultationId],
      );
      const [{ id: nextId }] = await AppDataSource.query(
        `INSERT INTO appointments SELECT (jsonb_populate_record(a, jsonb_build_object('id', gen_random_uuid(), 'date', '2026-09-20', 'status', 'booked', 'appointment_no', a.appointment_no + 100000))).*
           FROM appointments a WHERE a.id = $1 RETURNING id`,
        [appointmentId],
      );
      expect((await followUps(doctorUser))[0]!.nextAppointment).toMatchObject({ date: '2026-09-20' });
      expect(await followUps(doctorUser, '?state=booked')).toHaveLength(1);
      expect(await followUps(doctorUser, '?state=not_booked')).toHaveLength(0);
      expect(await followUps(doctorUser, '?state=overdue')).toHaveLength(0);
      expect(await followUps(doctorUser, '?state=done')).toHaveLength(0);
      await AppDataSource.query(`UPDATE appointments SET status = 'completed' WHERE id = $1`, [nextId]);
      const done = await followUps(doctorUser, '?state=done');
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ followUpDone: true });
      expect(await followUps(doctorUser, '?state=booked')).toHaveLength(0);

      await AppDataSource.query(
        `INSERT INTO consultation_sections (branch_id, consultation_id, section_key, data)
         SELECT branch_id, id, 'basic_info', $2::jsonb FROM consultations WHERE id = $1
         ON CONFLICT DO NOTHING`,
        [consultationId, JSON.stringify({ occupation: 'Teacher', husbandOccupation: 'Banker' })],
      );
      const withJobs = await followUps(doctorUser, '?occupation=teacher&husbandOccupation=BANKER&city=lah');
      expect(withJobs).toHaveLength(1);
      expect(withJobs[0]).toMatchObject({ patient: { occupation: 'Teacher', husbandOccupation: 'Banker' } });
      expect(await followUps(doctorUser, '?occupation=Doctor')).toHaveLength(0);
      expect(await followUps(doctorUser, '?city=Karachi')).toHaveLength(0);

      await AppDataSource.query(
        `INSERT INTO consultation_sections (branch_id, consultation_id, section_key, data)
         SELECT branch_id, id, 'clinical_assessment', $2::jsonb FROM consultations WHERE id = $1`,
        [
          consultationId,
          JSON.stringify({
            menopauseStage: ['perimenopause', 'other_diagnoses'],
            menopauseType: ['natural'],
            diagnoses: ['pcos'],
            complaints: ['gsm', 'mood'],
            clinicalStatus: ['fully_adherent', 'improved'],
            treatmentPlan: ['start_ert', 'labs_ordered', 'referred_to_specialist'],
          }),
        ],
      );
      const lahore = `?branchId=${lahoreId}`;
      expect(
        await followUps(
          superAdmin,
          `${lahore}&menopauseStage=perimenopause&menopauseType=natural&complaint=mood&adherence=fully_adherent&progress=improved&treatment=start_ert`,
        ),
      ).toHaveLength(1);
      expect(await followUps(superAdmin, `${lahore}&menopauseStage=menopause`)).toHaveLength(0);
      expect(
        await followUps(superAdmin, `${lahore}&menopauseStage=other_diagnoses&diagnosis=pcos`),
      ).toHaveLength(1);
      expect(await followUps(superAdmin, `${lahore}&diagnosis=osteoporosis`)).toHaveLength(0);
      await AppDataSource.query(
        `UPDATE consultation_sections SET data = jsonb_set(data, '{menopauseStage}', '["perimenopause"]')
          WHERE consultation_id = $1 AND section_key = 'clinical_assessment'`,
        [consultationId],
      );
      expect(
        await followUps(superAdmin, `${lahore}&menopauseStage=other_diagnoses&diagnosis=pcos`),
      ).toHaveLength(1);
      await AppDataSource.query(
        `UPDATE consultation_sections SET data = jsonb_set(data, '{diagnoses}', '[]')
          WHERE consultation_id = $1 AND section_key = 'clinical_assessment'`,
        [consultationId],
      );
      expect(await followUps(superAdmin, `${lahore}&menopauseStage=other_diagnoses`)).toHaveLength(0);
      expect(await followUps(superAdmin, `${lahore}&progress=deteriorated`)).toHaveLength(0);
      expect(await followUps(superAdmin, '?complaint=gsm')).toHaveLength(1);
      expect(await followUps(superAdmin, `${lahore}&treatment=referred_to_specialist`)).toHaveLength(1);
      expect(await followUps(superAdmin, `${lahore}&treatment=labs_ordered`)).toHaveLength(1);
      expect(await followUps(superAdmin, `${lahore}&treatment=imaging_ordered`)).toHaveLength(0);
      const labsBefore = await followUps(superAdmin, `${lahore}&treatment=labs_ordered`);
      expect(labsBefore[0]).toMatchObject({ labResultsUploaded: false });
      const addRecord = (type: string) =>
        AppDataSource.query(
          `INSERT INTO medical_records (branch_id, patient_id, type, date, uploaded_by_patient)
           SELECT branch_id, patient_id, $2, CURRENT_DATE, true FROM consultations WHERE id = $1`,
          [consultationId, type],
        );
      await addRecord('imaging');
      expect((await followUps(superAdmin, `${lahore}&treatment=labs_ordered`))[0]).toMatchObject({
        labResultsUploaded: false,
      });
      await addRecord('medical_record');
      expect((await followUps(superAdmin, `${lahore}&treatment=labs_ordered`))[0]).toMatchObject({
        labResultsUploaded: true,
      });
      expect(
        (await api('get', `/branch/prescriptions/follow-ups${lahore}&treatment=nope`, superAdmin)).status,
      ).toBe(400);
      expect((await api('get', '/branch/prescriptions/follow-ups?complaint=gsm', doctorUser)).status).toBe(
        403,
      );
      expect((await api('get', '/branch/prescriptions/follow-ups?treatment=start_ert', admin)).status).toBe(
        403,
      );

      expect(await followUps(doctorUser, '?appointment=visited')).toHaveLength(1);
      expect(
        await followUps(doctorUser, '?appointmentFrom=2026-09-14&appointmentTo=2026-09-20'),
      ).toHaveLength(1);
      expect(
        await followUps(doctorUser, '?appointmentFrom=2026-09-21&appointmentTo=2026-09-27'),
      ).toHaveLength(0);
      expect(await followUps(admin, '?appointmentFrom=2026-01-01')).toHaveLength(0);
      const visitedRow = (await api('get', '/branch/prescriptions/follow-ups', doctorUser)).body.data[0];
      expect(visitedRow.lastVisit).toBe('2026-09-20');
      expect(visitedRow.date).not.toBe('2026-09-20');
      expect(await followUps(doctorUser, '?visitFrom=2026-09-20&visitTo=2026-09-20')).toHaveLength(1);
      expect(
        await followUps(doctorUser, `?visitFrom=${visitedRow.date}&visitTo=${visitedRow.date}`),
      ).toHaveLength(0);
      expect(await followUps(doctorUser, '?visitFrom=2099-01-01')).toHaveLength(0);
      const [lastVisit] = (await AppDataSource.query(
        `SELECT visit_type::text AS type FROM appointments
          WHERE patient_id = $1 AND status = 'completed' AND deleted_at IS NULL
          ORDER BY date DESC, time_from DESC LIMIT 1`,
        [visitedRow.patient.id],
      )) as { type: 'new' | 'followup' }[];
      const otherType = lastVisit!.type === 'new' ? 'followup' : 'new';
      expect(await followUps(doctorUser, `?lastVisitType=${lastVisit!.type}`)).toHaveLength(1);
      expect(await followUps(doctorUser, `?lastVisitType=${otherType}`)).toHaveLength(0);
      expect((await api('get', '/branch/prescriptions/follow-ups?lastVisitType=x', doctorUser)).status).toBe(
        400,
      );
      expect(await followUps(doctorUser, '?appointment=booked')).toHaveLength(0);
      expect(await followUps(doctorUser, '?appointment=not_booked')).toHaveLength(0);

      const row = (await api('get', '/branch/prescriptions/follow-ups', doctorUser)).body.data[0];
      const rowPatient = row.patient.id as string;
      expect(row.patient).toMatchObject({
        app: { status: 'not_invited', lastLoginAt: null },
        lastMessageAt: null,
      });
      expect(await followUps(doctorUser, '?app=not_invited')).toHaveLength(1);
      expect(await followUps(doctorUser, '?app=active')).toHaveLength(0);
      expect(await followUps(doctorUser, '?lastMessage=never')).toHaveLength(1);
      expect(await followUps(doctorUser, '?lastMessage=today')).toHaveLength(0);
      expect((await api('get', '/branch/prescriptions/follow-ups?app=sometimes', doctorUser)).status).toBe(
        400,
      );

      await AppDataSource.query(
        `INSERT INTO patient_accounts (patient_id, activated_at, last_login_at) VALUES ($1, now(), now())`,
        [rowPatient],
      );
      const [{ id: chatId }] = await AppDataSource.query(
        `INSERT INTO chat_conversations (patient_id, doctor_id) VALUES ($1, $2) RETURNING id`,
        [rowPatient, doctorId],
      );
      await AppDataSource.query(
        `INSERT INTO chat_messages (conversation_id, sender, body, created_at) VALUES
           ($1, 'patient', 'Old question', now() - interval '40 days'),
           ($1, 'patient', 'Uploaded records', now()),
           ($1, 'doctor', 'Reply', now())`,
        [chatId],
      );
      await AppDataSource.query(
        `UPDATE chat_messages SET kind = 'record_upload' WHERE body = 'Uploaded records'`,
      );
      expect(await followUps(doctorUser, '?app=active')).toHaveLength(1);
      expect(await followUps(doctorUser, '?lastMessage=older')).toHaveLength(1);
      expect(await followUps(doctorUser, '?lastMessage=today')).toHaveLength(0);
      await AppDataSource.query(
        `INSERT INTO chat_messages (conversation_id, sender, body) VALUES ($1, 'patient', 'Hello')`,
        [chatId],
      );
      expect(await followUps(doctorUser, '?lastMessage=today')).toHaveLength(1);
      expect(await followUps(doctorUser, '?lastMessage=week')).toHaveLength(1);
      expect(await followUps(doctorUser, '?lastMessage=older')).toHaveLength(0);

      expect(row.patient.flags).toEqual({
        loyalPatient: false,
        affordability: null,
        unaffordableItem: null,
        financialAssistance: null,
        category: null,
      });
      expect(await followUps(doctorUser, '?flag=loyal_patient')).toHaveLength(0);
      await AppDataSource.query(
        `UPDATE consultations SET loyal_patient = true, affordability = 'unable_to_afford',
           unaffordable_item = 'skincare', financial_assistance = 'off_50', category = 'vip'
         WHERE patient_id = $1`,
        [rowPatient],
      );
      for (const flag of [
        'loyal_patient',
        'financial_assistance',
        'financial_assistance:off_50',
        'affordability:unable_to_afford',
        'unaffordable:skincare',
        'category:vip',
      ])
        expect(await followUps(doctorUser, `?flag=${flag}`)).toHaveLength(1);
      for (const flag of [
        'financial_assistance:off_25',
        'affordability:limited_budget',
        'unaffordable:medication',
        'category:celebrity',
        'category:bitter',
        'category:overseas',
      ])
        expect(await followUps(doctorUser, `?flag=${flag}`)).toHaveLength(0);
      expect((await api('get', '/branch/prescriptions/follow-ups?flag=vip', doctorUser)).status).toBe(400);
      expect(
        (await api('get', '/branch/prescriptions/follow-ups', doctorUser)).body.data[0].patient.flags,
      ).toEqual({
        loyalPatient: true,
        affordability: 'unable_to_afford',
        unaffordableItem: 'skincare',
        financialAssistance: 'off_50',
        category: 'vip',
      });
      await AppDataSource.query(
        `UPDATE consultations SET loyal_patient = false, affordability = NULL, unaffordable_item = NULL,
           financial_assistance = NULL WHERE patient_id = $1`,
        [rowPatient],
      );
      const latest = (await api('get', '/branch/prescriptions/follow-ups?sort=-lastMessageAt', doctorUser))
        .body.data[0];
      expect(latest.patient.app.status).toBe('active');
      expect(latest.patient.lastMessageAt).not.toBeNull();
      await AppDataSource.query('DELETE FROM chat_conversations WHERE id = $1', [chatId]);
      await AppDataSource.query('DELETE FROM patient_accounts WHERE patient_id = $1', [rowPatient]);
      await AppDataSource.query(
        `UPDATE appointments SET deleted_at = NULL, status = 'cancelled' WHERE id = $1`,
        [newAppointmentId],
      );
      const september = 'visitFrom=2026-09-01&visitTo=2026-09-30';
      const ranged = (await api('get', `/branch/prescriptions/follow-ups?patients=all&${september}`, admin))
        .body.data as { patient: { name: string }; rangeAppointment: { date: string; status: string } }[];
      expect(
        ranged.map((r) => [r.patient.name, r.rangeAppointment.date, r.rangeAppointment.status]).sort(),
      ).toEqual([
        ['Ayesha', '2026-09-20', 'completed'],
        ['Bushra', '2026-09-02', 'cancelled'],
      ]);
      expect(await followUps(admin, `?patients=new&${september}`)).toHaveLength(0);
      expect(await followUps(admin, `?patients=all&visitFrom=2026-10-01&visitTo=2026-10-31`)).toHaveLength(0);
      expect(
        (await followUps(admin, `?patients=all&${september}&doctorId=${otherDoctorId}`)).map(
          (r) => r.patient.name,
        ),
      ).toEqual(['Bushra']);
      expect((await followUps(doctorUser, `?patients=all&${september}`)).map((r) => r.patient.name)).toEqual([
        'Ayesha',
      ]);
      expect((await followUps(admin, '?patients=all'))[0]).toMatchObject({ rangeAppointment: null });
      await AppDataSource.query('UPDATE appointments SET deleted_at = now() WHERE id = $1', [
        newAppointmentId,
      ]);
      await AppDataSource.query('DELETE FROM appointments WHERE id = $1', [nextId]);
    });

    it('replaces the items on edit and audits every change', async () => {
      const res = await api('patch', `/branch/prescriptions/${prescriptionId}`, doctorUser).send({
        diagnosis: 'Perimenopause with insomnia',
        items: [{ catalogItemId: item('pres_progest1').id }],
      });
      expect(res.status).toBe(200);
      expect(res.body.data.diagnosis).toBe('Perimenopause with insomnia');
      expect(res.body.data.items).toHaveLength(1);
      expect(res.body.data.notes).toEqual({ blood: 'Fasting sample' });

      const logs = await AppDataSource.getRepository(AuditLog).find({
        where: { entity: 'prescription', entityId: prescriptionId },
        order: { createdAt: 'ASC' },
      });
      expect(logs.map((l) => l.action)).toEqual(['create', 'update']);
      expect((logs[1]?.before as { items: unknown[] }).items).toHaveLength(4);
    });

    it('returns print data grouped in form order with the doctor signature', async () => {
      await api('patch', `/branch/prescriptions/${prescriptionId}`, doctorUser).send({
        items: [
          { catalogItemId: item('pres_estradiol1').id },
          { catalogItemId: item('pres_fsh').id },
          { catalogItemId: item('pres_tsh').id },
          { catalogItemId: item('pres_dexaScan').id },
        ],
      });
      const signature = await request(app)
        .post(`/api/v1/branch/doctors/${doctorId}/signature`)
        .set(bearer(admin))
        .attach('image', Buffer.from('png'), { filename: 'sign.png', contentType: 'image/png' });
      expect(signature.body.data.hasSignature).toBe(true);

      const print = await api('get', `/branch/prescriptions/${prescriptionId}/print`, doctorUser);
      expect(print.status).toBe(200);
      expect(print.body.data.doctor).toMatchObject({ name: 'Dr. Shawana', details: 'MBBS' });
      expect(print.body.data.doctor.signatureUrl).toContain('doctor-signatures/');
      expect(print.body.data.patient).toMatchObject({ name: 'Ayesha', city: 'Lahore' });
      expect(print.body.data.sections.map((s: { category: string }) => s.category)).toEqual([
        'lab',
        'imaging',
        'bhrt',
      ]);
      expect(print.body.data.sections[0]).toMatchObject({
        note: 'Fasting sample',
        groups: [{ groupName: 'Baseline', items: [{ name: 'FSH' }, { name: 'TSH' }] }],
      });
    });

    it('shows prescriptions in the patient timeline and lets only the branch admin delete', async () => {
      const timeline = await api('get', `/branch/patients/${patientId}/timeline`, doctorUser);
      expect(timeline.body.data.prescriptions.map((p: { id: string }) => p.id)).toEqual([prescriptionId]);
      expect((await api('delete', `/branch/prescriptions/${prescriptionId}`, doctorUser)).status).toBe(403);
      expect((await api('delete', `/branch/prescriptions/${prescriptionId}`, admin)).status).toBe(204);
      expect((await api('get', `/branch/prescriptions/${prescriptionId}`, admin)).status).toBe(404);
    });
  });

  async function branchOf(who: { id: string }) {
    const me = await request(app).get('/api/v1/auth/me').set(bearer(who));
    return me.body.data.branch?.id as string | undefined;
  }
});
