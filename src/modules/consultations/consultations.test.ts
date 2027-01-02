import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { env } from '../../config/env';
import { AppDataSource } from '../../database/data-source';
import { AuditLog } from '../audit/audit-log.entity';
import { patientAppService } from '../patient-app/patient-app.service';

const fake = installFakeSupabase();
const app = createApp();

describe('consultations and clinical records', () => {
  let admin: { id: string };
  let frontDesk: { id: string };
  let pharmacy: { id: string };
  let doctorUser: { id: string };
  let otherDoctorUser: { id: string };
  let islamabadAdmin: { id: string };
  let superAdmin: { id: string };
  let lahoreId: string;
  let islamabadId: string;
  let patientId: string;
  let newAppointmentId: string;
  let followupAppointmentId: string;
  let otherDoctorAppointmentId: string;
  let consultationId: string;
  let followupConsultationId: string;

  const api = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, who: { id: string }) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));
  const section = (key: string, body: object, who = doctorUser, id = consultationId) =>
    api('put', `/branch/consultations/${id}/sections/${key}`, who).send(body);

  const basicInfo = {
    name: 'Ayesha Khan',
    age: 48,
    city: 'Lahore',
    country: 'Pakistan',
    weightKg: 70,
    heightFeet: 5.4,
    maritalStatus: 'married',
    marriedYears: '20',
    hasKids: 'yes',
    kidsDetails: '2',
  };

  beforeAll(async () => {
    lahoreId = (await createBranch({ code: 'LHR' })).id;
    islamabadId = (await createBranch({ code: 'ISB' })).id;
    admin = await createStaff(fake, { role: 'branch_admin', branchId: lahoreId });
    frontDesk = await createStaff(fake, { role: 'front_desk', branchId: lahoreId });
    pharmacy = await createStaff(fake, { role: 'pharmacy', branchId: lahoreId });
    doctorUser = await createStaff(fake, { role: 'doctor', branchId: lahoreId });
    otherDoctorUser = await createStaff(fake, { role: 'doctor', branchId: lahoreId });
    islamabadAdmin = await createStaff(fake, { role: 'branch_admin', branchId: islamabadId });
    superAdmin = await createStaff(fake, { role: 'super_admin', branchId: null });

    const doctorId = (await api('post', '/branch/doctors', admin).send({ staffId: doctorUser.id })).body.data
      .id;
    const otherDoctorId = (await api('post', '/branch/doctors', admin).send({ staffId: otherDoctorUser.id }))
      .body.data.id;
    patientId = (
      await api('post', '/branch/patients', frontDesk).send({
        name: 'Ayesha',
        phone: '923001234567',
        city: 'Lahore',
      })
    ).body.data.id;
    const book = (body: object) =>
      api('post', '/branch/appointments', frontDesk).send({
        patientId,
        doctorId,
        mode: 'physical',
        visitType: 'new',
        ...body,
      });
    newAppointmentId = (await book({ date: '2026-09-01', timeFrom: '10:00', timeTo: '10:30' })).body.data.id;
    followupAppointmentId = (
      await book({ date: '2026-10-01', timeFrom: '10:00', timeTo: '10:30', visitType: 'followup' })
    ).body.data.id;
    otherDoctorAppointmentId = (
      await book({ date: '2026-10-02', timeFrom: '10:00', timeTo: '10:30', doctorId: otherDoctorId })
    ).body.data.id;
  });

  describe('consultations', () => {
    it('opens one consultation per appointment', async () => {
      const first = await api('post', `/branch/appointments/${newAppointmentId}/consultation`, frontDesk);
      expect(first.status).toBe(201);
      consultationId = first.body.data.id;
      expect(first.body.data).toMatchObject({ status: 'open', patientId, appointment: { visitType: 'new' } });
      expect(first.body.data.availableSections).not.toContain('follow_up');
      expect(first.body.data.availableSections).not.toContain('referral');
      expect(first.body.data.sections.basic_info).toBeNull();

      const again = await api('post', `/branch/appointments/${newAppointmentId}/consultation`, doctorUser);
      expect(again.status).toBe(200);
      expect(again.body.data.id).toBe(consultationId);
      const byAppointment = await api('get', `/branch/appointments/${newAppointmentId}/consultation`, admin);
      expect(byAppointment.body.data.id).toBe(consultationId);
    });

    it('validates basic info and updates the patient, as posSoft does', async () => {
      const missing = await section('basic_info', {
        ...basicInfo,
        maritalStatus: undefined,
        marriedYears: '',
      });
      expect(missing.status).toBe(400);
      const noYears = await section('basic_info', { ...basicInfo, marriedYears: '' });
      expect(noYears.status).toBe(400);
      expect(noYears.body.error.details[0].path).toBe('body.marriedYears');

      const res = await section('basic_info', basicInfo, frontDesk);
      expect(res.status).toBe(200);
      expect(res.body.data.section.data).toMatchObject({
        name: 'Ayesha Khan',
        age: 48,
        bmi: 25.84,
        bmiCategory: 'overweight',
      });
      const patient = await api('get', `/branch/patients/${patientId}`, frontDesk);
      expect(patient.body.data).toMatchObject({ name: 'Ayesha Khan', age: 48, country: 'Pakistan' });

      const withHusband = await section('basic_info', { ...basicInfo, husbandOccupation: 'Banker' });
      expect(withHusband.body.data.section.data.husbandOccupation).toBe('Banker');

      const single = await section('basic_info', {
        ...basicInfo,
        maritalStatus: 'single',
        husbandOccupation: 'Banker',
      });
      expect(single.body.data.section.data).toMatchObject({
        marriedYears: null,
        hasKids: null,
        kidsDetails: null,
        husbandOccupation: null,
      });

      const audit = await AppDataSource.getRepository(AuditLog).findOneBy({
        entity: 'consultation',
        entityId: consultationId,
        action: 'save_section:basic_info',
      });
      expect(audit).not.toBeNull();
    });

    it('applies the medical history rules and shares the topics with the follow up form', async () => {
      const noDate = await section('medical_history', { havingPeriods: 'yes' });
      expect(noDate.status).toBe(400);
      const noneAndSurgery = await section('medical_history', {
        havingPeriods: 'no',
        surgeries: [{ type: 'no_surgery' }, { type: 'c_section' }],
      });
      expect(noneAndSurgery.status).toBe(400);
      const none = await section('medical_history', {
        havingPeriods: 'no',
        surgeries: [{ type: 'no_surgery' }],
      });
      expect(none.status).toBe(200);
      expect(none.body.data.section.data.surgeries).toEqual([
        { type: 'no_surgery', date: null, year: null, years: [] },
      ]);
      const res = await section('medical_history', {
        majorComplaint: 'Hot flushes',
        havingPeriods: 'no',
        lastPeriodDate: '2026-01-01',
        dub: true,
        conditions: ['hypertension', 'hypertension', 'pcos', 'no_cancer'],
        surgeries: [
          { type: 'c_section', date: '2015-05-01', years: [2015, 2018] },
          { type: 'hysterectomy', year: '2019' },
        ],
        hasAllergies: 'no',
        allergies: 'Penicillin',
        familyHistory: [
          { relative: 'mother', conditions: ['breast_cancer', 'osteoporosis'] },
          { relative: 'close_family', who: 'Aunt', conditions: ['other'], other: 'Thyroid cancer' },
        ],
      });
      expect(res.status).toBe(200);
      expect(res.body.data.section.data).toMatchObject({
        majorComplaint: 'Hot flushes',
        lastPeriodDate: null,
        dub: false,
        conditions: ['hypertension', 'pcos', 'no_cancer'],
        surgeries: [
          { type: 'c_section', date: '2015-05-01', year: null, years: [2015, 2018] },
          { type: 'hysterectomy', date: null, year: 2019 },
        ],
        allergies: null,
        hormoneTherapy: null,
        familyHistory: [
          expect.objectContaining({ relative: 'mother', conditions: ['breast_cancer', 'osteoporosis'] }),
          expect.objectContaining({ relative: 'close_family', who: 'Aunt', other: 'Thyroid cancer' }),
        ],
        familyRelatives: ['mother', 'close_family'],
        familyConditions: ['breast_cancer', 'osteoporosis', 'other'],
      });

      const followup = await api(
        'post',
        `/branch/appointments/${followupAppointmentId}/consultation`,
        doctorUser,
      );
      followupConsultationId = followup.body.data.id;
      const earlier = await api(
        'get',
        `/branch/consultations/${followupConsultationId}/previous`,
        doctorUser,
      );
      expect(earlier.status).toBe(200);
      expect(earlier.body.data.sections.medical_history[0]).toMatchObject({
        consultationId,
        data: expect.objectContaining({ majorComplaint: 'Hot flushes', havingPeriods: 'no' }),
      });
      expect(
        (await api('get', `/branch/consultations/${consultationId}/previous`, doctorUser)).body.data.sections
          .medical_history,
      ).toBeUndefined();
      expect(followup.body.data.availableSections).toContain('follow_up');
      const saved = await section(
        'follow_up',
        {
          pgic: 'much_improved',
          majorComplaint: 'Less flushing',
          hormoneTherapySinceLastVisit: 'interrupted',
        },
        doctorUser,
        followupConsultationId,
      );
      expect(saved.status).toBe(400);
      const ok = await section(
        'follow_up',
        {
          pgic: 'much_improved',
          majorComplaint: 'Less flushing',
          improvementCause: 'other',
          improvementCauseOther: 'Diet change',
        },
        doctorUser,
        followupConsultationId,
      );
      expect(ok.status).toBe(200);
      expect(ok.body.data.section.data).toMatchObject({
        improvementCause: 'other',
        improvementCauseOther: 'Diet change',
      });
      const detail = await api('get', `/branch/consultations/${followupConsultationId}`, doctorUser);
      expect(detail.body.data.sections.follow_up.data.majorComplaint).toBe('Less flushing');

      const wrongVisit = await section('follow_up', { pgic: 'no_change' });
      expect(wrongVisit.status).toBe(422);
    });

    it('requires the menopause stage always, and affordability on a follow up visit', async () => {
      const paths = (res: { body: { error: { details: { path: string }[] } } }) =>
        res.body.error.details.map((d) => d.path);
      const noStage = await section('clinical_assessment', { complaints: ['vasomotor'] });
      expect(noStage.status).toBe(400);
      expect(paths(noStage)).toEqual(['body.menopauseStage']);
      expect(
        (await section('clinical_assessment', { menopauseStage: ['menopause'], treatmentPlan: [] })).status,
      ).toBe(200);
      const noDiagnosis = await section('clinical_assessment', { menopauseStage: ['other_diagnoses'] });
      expect(noDiagnosis.status).toBe(400);
      expect(paths(noDiagnosis)).toEqual(['body.diagnoses']);
      expect(
        (await section('clinical_assessment', { menopauseStage: ['other_diagnoses'], diagnoses: ['pcos'] }))
          .status,
      ).toBe(200);

      const followup = (key: string, body: object) => section(key, body, doctorUser, followupConsultationId);
      expect(
        (await followup('clinical_assessment', { menopauseStage: ['menopause'], treatmentPlan: [] })).status,
      ).toBe(200);
      expect(
        (
          await followup('clinical_assessment', {
            menopauseStage: ['menopause'],
            treatmentPlan: ['continue_ert', 'stop_trt'],
          })
        ).status,
      ).toBe(200);

      const noAffordability = await followup('basic_info', basicInfo);
      expect(noAffordability.status).toBe(400);
      expect(paths(noAffordability)).toEqual(['body.affordability']);
      await api('patch', `/branch/consultations/${followupConsultationId}/flags`, doctorUser).send({
        affordability: 'limited_budget',
      });
      expect((await followup('basic_info', basicInfo)).status).toBe(200);
      expect((await section('basic_info', basicInfo)).status).toBe(200);

      const none = await section('clinical_assessment', {
        menopauseStage: ['menopause'],
        complaints: ['no_complaints'],
      });
      expect(none.body.data.section.data.complaints).toEqual(['no_complaints']);
      expect(
        (
          await section('clinical_assessment', {
            menopauseStage: ['menopause'],
            complaints: ['no_complaints', 'gsm'],
          })
        ).status,
      ).toBe(400);
    });

    it('keeps the year of each imaging scan', async () => {
      const res = await section('imaging_results', {
        pelvicScan: { status: 'normal', year: '2024' },
        dexaScan: { status: 'abnormal', year: 2023, abnormalDetails: 'Low bone density' },
        hormonalTrends: ['improved_then_declined', 'target_not_achieved'],
      });
      expect(res.status).toBe(200);
      expect(res.body.data.section.data.hormonalTrends).toEqual([
        'improved_then_declined',
        'target_not_achieved',
      ]);
      expect((await section('imaging_results', { hormonalTrends: ['higher'] })).status).toBe(400);
      expect(res.body.data.section.data.pelvicScan).toMatchObject({ status: 'normal', year: 2024 });
      expect(res.body.data.section.data.dexaScan).toMatchObject({ year: 2023 });
      expect(res.body.data.section.data.mammogram).toMatchObject({ status: null, year: null });
      expect(
        (await section('imaging_results', { pelvicScan: { status: 'normal', year: 1800 } })).status,
      ).toBe(400);
    });

    it('computes MRS scores on the server', async () => {
      const res = await section('mrs_scale', {
        date: '2026-09-01',
        hotFlushes: 4,
        heartDiscomfort: 2,
        sleepProblems: 3,
        depressiveMood: 1,
        sexualProblems: 2,
      });
      expect(res.status).toBe(200);
      expect(res.body.data.section.scores).toEqual({
        somatic: 9,
        psychological: 1,
        urogenital: 2,
        total: 12,
        percentage: 27.27,
        severity: 'moderate',
      });
      expect(res.body.data.section.data.irritability).toBeNull();
      expect((await section('mrs_scale', { date: '2026-09-01', hotFlushes: 5 })).status).toBe(400);
      await section('mrs_scale', { date: '2026-10-01', hotFlushes: 1 }, doctorUser, followupConsultationId);

      const history = await api('get', `/branch/patients/${patientId}/mrs-history`, doctorUser);
      expect(history.body.data.map((h: { scores: { total: number } }) => h.scores.total)).toEqual([12, 1]);
    });

    it('opens the referral only after "Referred to specialist"', async () => {
      const referral = {
        referredTo: 'Dr. Kamal',
        specialty: 'Cardiology',
        dateOfBirth: '1978-02-10',
        date: '2026-09-01',
        referringDoctorName: 'Dr. Shawana',
        referringDoctorPhone: '923001112222',
        referringDoctorAddress: 'Gulberg, Lahore',
        reason: 'Palpitations',
      };
      expect((await section('referral', referral)).status).toBe(422);
      const assessment = await section('clinical_assessment', {
        menopauseStage: ['perimenopause'],
        complaints: ['vasomotor', 'musculoskeletal_disorder'],
        treatmentPlan: ['start_glp1', 'trt_dose_change', 'start_bhrt', 'referred_to_specialist'],
        clinicalStatus: ['fully_adherent', 'stable_after_improvement', 'unchanged_improved', 'stable'],
        diagnoses: ['aub', 'thickened_endometrium', 'other'],
        diagnosesOther: 'Adenomyoma',
        complaintsOther: 'Itching',
        bloodLevels: ['same_increased_results'],
        plan: 'Start estradiol',
      });
      expect(assessment.status).toBe(200);
      expect(assessment.body.data.section.data).toMatchObject({
        treatmentPlan: ['start_glp1', 'trt_dose_change', 'start_bhrt', 'referred_to_specialist'],
        clinicalStatus: ['fully_adherent', 'stable_after_improvement', 'unchanged_improved', 'stable'],
        diagnoses: ['aub', 'thickened_endometrium', 'other'],
        diagnosesOther: 'Adenomyoma',
        complaintsOther: null,
        bloodLevels: ['same_increased_results'],
      });
      expect((await section('clinical_assessment', { bloodLevels: ['higher'] })).status).toBe(400);
      expect(assessment.body.data.section.data.complaints).toEqual(['vasomotor', 'musculoskeletal_disorder']);
      expect(assessment.body.data.section.data.plan).toBe('Start estradiol');
      expect(assessment.body.data.availableSections).toContain('referral');
      expect((await section('referral', { ...referral, reason: '' })).status).toBe(400);
      expect((await section('referral', referral)).status).toBe(200);

      const patient = await api('get', `/branch/patients/${patientId}`, frontDesk);
      expect(patient.body.data.dateOfBirth).toBe('1978-02-10');
      const letter = await api('get', `/branch/consultations/${consultationId}/referral-letter`, frontDesk);
      expect(letter.body.data).toMatchObject({
        referral: { referredTo: 'Dr. Kamal', specialty: 'Cardiology' },
        patient: { name: 'Ayesha Khan', dateOfBirth: '1978-02-10' },
      });
    });

    it('limits doctors to their own consultations and keeps other branches and roles out', async () => {
      const other = await api('post', `/branch/appointments/${otherDoctorAppointmentId}/consultation`, admin);
      expect(other.status).toBe(201);
      expect((await api('get', `/branch/consultations/${other.body.data.id}`, doctorUser)).status).toBe(404);
      expect(
        (await api('post', `/branch/appointments/${otherDoctorAppointmentId}/consultation`, doctorUser))
          .status,
      ).toBe(404);
      const list = await api('get', '/branch/consultations', doctorUser);
      expect(list.body.data.map((c: { id: string }) => c.id).sort()).toEqual(
        [consultationId, followupConsultationId].sort(),
      );
      const byPhone = await api('get', '/branch/consultations?search=03001234567', doctorUser);
      expect(byPhone.body.meta.total).toBe(list.body.meta.total);
      expect((await api('get', '/branch/consultations?search=03119999999', doctorUser)).body.meta.total).toBe(
        0,
      );
      expect((await api('get', `/branch/consultations/${consultationId}`, islamabadAdmin)).status).toBe(404);
      expect((await api('get', '/branch/consultations', pharmacy)).status).toBe(403);
      expect((await api('delete', `/branch/consultations/${consultationId}`, frontDesk)).status).toBe(403);
    });

    it('keeps symptom severity and shows the last visit and prescriptions in the history', async () => {
      const saved = await api(
        'put',
        `/branch/consultations/${consultationId}/sections/additional_symptoms`,
        doctorUser,
      ).send({
        symptoms: ['hair_loss', 'dry_eyes'],
        severity: { hair_loss: 2, dry_eyes: 1 },
      });
      expect(saved.status).toBe(200);
      expect(saved.body.data.section.data.severity).toEqual({ hair_loss: 2, dry_eyes: 1 });
      const tooHigh = await api(
        'put',
        `/branch/consultations/${consultationId}/sections/additional_symptoms`,
        doctorUser,
      ).send({
        symptoms: ['hair_loss'],
        severity: { hair_loss: 5 },
      });
      expect(tooHigh.status).toBe(400);

      const followup = await api(
        'post',
        `/branch/appointments/${followupAppointmentId}/consultation`,
        frontDesk,
      );
      const history = await api('get', `/branch/consultations/${followup.body.data.id}/history`, doctorUser);
      expect(history.status).toBe(200);
      expect(history.body.data.previousSymptoms).toMatchObject({
        date: '2026-09-01',
        symptoms: ['hair_loss', 'dry_eyes'],
        severity: { hair_loss: 2 },
      });
      expect(history.body.data.visits.map((v: { date: string }) => v.date)).toContain('2026-09-01');
      expect(history.body.data.visits.find((v: { date: string }) => v.date === '2026-09-01')).toMatchObject({
        plan: 'Start estradiol',
      });
      const first = await api('get', `/branch/consultations/${consultationId}/history`, doctorUser);
      expect(first.body.data.previousSymptoms).toBeNull();
      expect(first.body.data.visits.find((v: { thisVisit: boolean }) => v.thisVisit)).toMatchObject({
        plan: 'Start estradiol',
      });
    });

    it('shows the educational resources the doctor said yes to in the patient app', async () => {
      const saved = await section('plans', {
        glpDietPlan: 'yes',
        generalDietPlan: 'no',
        liverDetox: 'yes',
        skinCareRoutine: 'no',
        hairCareRoutine: 'no',
      });
      expect(saved.status).toBe(200);
      const overview = await patientAppService.overview(patientId);
      expect(overview.resources).toMatchObject({
        items: [
          {
            key: 'glpDietPlan',
            label: 'GLP diet plan',
            file: { path: '/resources/glp-diet-plan.pdf', type: 'application/pdf' },
          },
          { key: 'liverDetox', label: 'Liver detox', file: { path: '/resources/liver-detox.jpeg' } },
        ],
      });
      const pdf = await request(app).get('/resources/glp-diet-plan.pdf');
      expect(pdf.status).toBe(200);
      expect(pdf.headers['content-type']).toContain('application/pdf');
    });

    it('marks a consultation completed and completes its appointment with it', async () => {
      const setStatus = (status: string) =>
        api('post', `/branch/consultations/${consultationId}/status`, doctorUser).send({ status });
      const res = await setStatus('completed');
      expect(res.body.data.status).toBe('completed');
      expect(res.body.data.appointment.status).toBe('completed');
      const reopened = await setStatus('open');
      expect(reopened.body.data.appointment.status).toBe('booked');
      expect((await setStatus('completed')).body.data.appointment.status).toBe('completed');
    });

    it('sets a visit category and shows it in the super admin patient activity', async () => {
      for (const category of ['bitter', 'overseas']) {
        const flagged = await api(
          'post',
          `/branch/consultations/${consultationId}/category`,
          doctorUser,
        ).send({
          category,
        });
        expect(flagged.status).toBe(200);
        expect(flagged.body.data.category).toBe(category);
      }
      const set = await api('post', `/branch/consultations/${consultationId}/category`, doctorUser).send({
        category: 'medical_professional',
      });
      expect(set.status).toBe(200);
      expect(set.body.data.category).toBe('medical_professional');
      expect(
        (
          await api('post', `/branch/consultations/${consultationId}/category`, doctorUser).send({
            category: 'serious',
          })
        ).status,
      ).toBe(400);

      const search = await api('get', '/admin/patient-activity?search=Ayesha', superAdmin);
      expect(search.status).toBe(200);
      expect(search.body.data.some((p: { id: string }) => p.id === patientId)).toBe(true);

      const activity = await api('get', `/admin/patient-activity/${patientId}`, superAdmin);
      expect(activity.status).toBe(200);
      expect(
        activity.body.data.appointments.some(
          (a: { id: string; category: string | null }) =>
            a.id === newAppointmentId && a.category === 'medical_professional',
        ),
      ).toBe(true);
      expect(activity.body.data.summary.categoryCounts.medical_professional).toBeGreaterThanOrEqual(1);
      const [paid] = await AppDataSource.query(
        `SELECT COALESCE(SUM(amount), 0)::numeric(12,2)::text AS received FROM appointment_payments
          WHERE appointment_id = $1 AND deleted_at IS NULL`,
        [newAppointmentId],
      );
      expect(
        activity.body.data.appointments.find((a: { id: string }) => a.id === newAppointmentId),
      ).toMatchObject({ branchId: lahoreId, received: paid.received });

      await AppDataSource.query(`UPDATE consultations SET category = 'serious' WHERE id = $1`, [
        consultationId,
      ]);
      const older = await api('get', `/admin/patient-activity/${patientId}?category=serious`, superAdmin);
      expect(older.body.data.appointments.map((a: { category: string | null }) => a.category)).toEqual([
        'serious',
      ]);
      expect(older.body.data.summary.categoryCounts.serious).toBe(1);
      const detail = await api('get', `/branch/consultations/${consultationId}`, doctorUser);
      expect(detail.body.data.category).toBe('serious');

      const filtered = await api('get', `/admin/patient-activity/${patientId}?category=vip`, superAdmin);
      expect(
        filtered.body.data.appointments.every((a: { category: string | null }) => a.category === 'vip'),
      ).toBe(true);

      expect((await api('get', `/admin/patient-activity/${patientId}`, admin)).status).toBe(403);

      const ids = (body: { data: { appointments: { id: string }[] } }) =>
        body.data.appointments.map((a) => a.id);
      const branchView = await api('get', `/branch/patient-activity/${patientId}`, frontDesk);
      expect(branchView.status).toBe(200);
      expect(ids(branchView.body)).toEqual(
        expect.arrayContaining([newAppointmentId, otherDoctorAppointmentId]),
      );
      const doctorView = await api('get', `/branch/patient-activity/${patientId}`, doctorUser);
      expect(doctorView.status).toBe(200);
      expect(ids(doctorView.body)).toContain(newAppointmentId);
      expect(ids(doctorView.body)).not.toContain(otherDoctorAppointmentId);
      const otherBranch = await api('get', `/branch/patient-activity/${patientId}`, islamabadAdmin);
      expect(otherBranch.status).toBe(200);
      expect(otherBranch.body.data.appointments).toEqual([]);
      expect(otherBranch.body.data.summary.appointments).toBe(0);
      expect((await api('get', `/branch/patient-activity/${patientId}`, pharmacy)).status).toBe(403);

      const cleared = await api('post', `/branch/consultations/${consultationId}/category`, doctorUser).send({
        category: null,
      });
      expect(cleared.body.data.category).toBeNull();
    });

    it('sets patient flags: loyal, affordability and financial assistance', async () => {
      const flags = (body: object) =>
        api('patch', `/branch/consultations/${consultationId}/flags`, doctorUser).send(body);
      const start = await api('get', `/branch/consultations/${consultationId}`, doctorUser);
      expect(start.body.data.flags).toEqual({
        loyalPatient: false,
        affordability: null,
        unaffordableItem: null,
        financialAssistance: null,
      });
      expect((await flags({})).status).toBe(400);
      expect((await flags({ unaffordableItem: 'skincare' })).status).toBe(400);
      expect((await flags({ financialAssistance: 'off_75' })).status).toBe(400);

      const set = await flags({
        loyalPatient: true,
        affordability: 'unable_to_afford',
        unaffordableItem: 'skincare',
        financialAssistance: 'off_25',
      });
      expect(set.status).toBe(200);
      expect(set.body.data.flags).toEqual({
        loyalPatient: true,
        affordability: 'unable_to_afford',
        unaffordableItem: 'skincare',
        financialAssistance: 'off_25',
      });
      expect((await flags({ unaffordableItem: 'medication' })).body.data.flags.unaffordableItem).toBe(
        'medication',
      );
      const limited = await flags({ affordability: 'limited_budget' });
      expect(limited.body.data.flags).toMatchObject({
        loyalPatient: true,
        affordability: 'limited_budget',
        unaffordableItem: null,
        financialAssistance: 'off_25',
      });
      const cleared = await flags({ loyalPatient: false, affordability: null, financialAssistance: null });
      expect(cleared.body.data.flags).toEqual({
        loyalPatient: false,
        affordability: null,
        unaffordableItem: null,
        financialAssistance: null,
      });
      const [audit] = (await AppDataSource.query(
        `SELECT COUNT(*)::int AS count FROM audit_logs WHERE entity = 'consultation' AND action = 'flags' AND entity_id = $1`,
        [consultationId],
      )) as { count: number }[];
      expect(audit!.count).toBe(4);
    });
  });

  describe('blood work, BHRT and medical records', () => {
    it('stores one row per blood test and returns chart series', async () => {
      const add = await api('post', `/branch/patients/${patientId}/blood-work`, frontDesk).send({
        consultationId,
        results: [
          { test: 'fsh', value: '45.5', testDate: '2026-08-20' },
          { test: 'estradiol', value: '20', testDate: '2026-08-20', unit: 'pmol/L' },
          { test: 'fsh', value: '30', testDate: '2026-09-25' },
        ],
      });
      expect(add.status).toBe(201);
      expect(add.body.data[0]).toMatchObject({ test: 'fsh', value: '45.500', unit: 'mIU/mL' });
      expect(add.body.data[1].unit).toBe('pmol/L');

      const list = await api('get', `/branch/patients/${patientId}/blood-work`, doctorUser);
      expect(list.body.data.dates).toEqual(['2026-08-20', '2026-09-25']);
      expect(list.body.data.tests[0]).toMatchObject({
        test: 'fsh',
        points: [{ value: '45.500' }, { value: '30.000' }],
      });

      const again = await api('post', `/branch/patients/${patientId}/blood-work`, frontDesk).send({
        results: [{ test: 'fsh', value: '50', testDate: '2026-08-20' }],
      });
      expect(again.body.data[0].id).toBe(add.body.data[0].id);
      const replaced = await api('get', `/branch/patients/${patientId}/blood-work`, doctorUser);
      expect(replaced.body.data.tests[0].points).toEqual([
        expect.objectContaining({ date: '2026-08-20', value: '50.000' }),
        expect.objectContaining({ date: '2026-09-25', value: '30.000' }),
      ]);

      const limit = await api('post', `/branch/patients/${patientId}/blood-work`, frontDesk).send({
        results: [{ test: 'estradiol', value: '24', qualifier: '<', testDate: '2026-09-25' }],
      });
      expect(limit.body.data[0]).toMatchObject({
        value: '24.000',
        qualifier: '<',
        us: '24',
        usUnit: 'pg/mL',
        international: '88.1',
        internationalUnit: 'pmol/L',
      });
      const corrected = await api(
        'patch',
        `/branch/patients/${patientId}/blood-work/${limit.body.data[0].id}`,
        frontDesk,
      ).send({ value: '30' });
      expect(corrected.body.data).toMatchObject({ value: '30.000', qualifier: null });

      const id = add.body.data[2].id;
      const fixed = await api('patch', `/branch/patients/${patientId}/blood-work/${id}`, frontDesk).send({
        value: '31',
      });
      expect(fixed.body.data.value).toBe('31.000');
      expect(
        (
          await api('patch', `/branch/patients/${patientId}/blood-work/${id}`, islamabadAdmin).send({
            value: '1',
          })
        ).status,
      ).toBe(404);
      expect((await api('delete', `/branch/patients/${patientId}/blood-work/${id}`, frontDesk)).status).toBe(
        204,
      );
      const other = await api('get', `/branch/patients/${patientId}/blood-work`, islamabadAdmin);
      const fshPoint = async (who: { id: string }) =>
        (await api('get', `/branch/patients/${patientId}/blood-work`, who)).body.data.tests.find(
          (t: { test: string }) => t.test === 'fsh',
        ).points[0];
      expect(other.body.data.results.length).toBeGreaterThan(0);
      const foreign = await fshPoint(islamabadAdmin);
      expect(foreign).toMatchObject({ value: '50.000', ownBranch: false, branch: { code: 'LHR' } });
      expect(await fshPoint(frontDesk)).toMatchObject({ value: '50.000', ownBranch: true });
      expect(
        (await api('delete', `/branch/patients/${patientId}/blood-work/${foreign.id}`, islamabadAdmin))
          .status,
      ).toBe(404);

      const own = await api('post', `/branch/patients/${patientId}/blood-work`, islamabadAdmin).send({
        results: [{ test: 'fsh', value: '60', testDate: '2026-08-20' }],
      });
      expect(await fshPoint(islamabadAdmin)).toMatchObject({ value: '60.000', ownBranch: true });
      expect(await fshPoint(frontDesk)).toMatchObject({ value: '50.000', ownBranch: true });
      await api('delete', `/branch/patients/${patientId}/blood-work/${own.body.data[0].id}`, islamabadAdmin);
    });

    it('builds the posSoft patient history report row by row', async () => {
      const report = await api('get', `/branch/consultations/report?patientId=${patientId}`, frontDesk);
      expect(report.status).toBe(200);
      const row = (report.body.data as { id: string }[]).find((r) => r.id === consultationId) as unknown as {
        report: Record<string, unknown>;
      };
      expect(row.report).toMatchObject({
        mrs: expect.objectContaining({ hotFlushes: 4, heartDiscomfort: 2, irritability: null }),
        mrsScores: expect.objectContaining({ somatic: 9, total: 12 }),
        fsh: expect.stringContaining('mIU/mL'),
        estradiol: expect.stringContaining('20'),
        totalTestosterone: null,
      });
    });

    it("logs BHRT and keeps the patient's status on the newest entry", async () => {
      const on = await api('post', `/branch/patients/${patientId}/bhrt`, doctorUser).send({
        status: 'on',
        date: '2026-09-01',
        note: '<p>Started</p>',
        appointmentId: newAppointmentId,
      });
      expect(on.status).toBe(201);
      expect((await api('get', `/branch/patients/${patientId}`, frontDesk)).body.data.bhrtStatus).toBe('on');
      const filtered = await api('get', '/branch/appointments?bhrtStatus=on', frontDesk);
      expect(filtered.body.meta.total).toBe(3);

      await api('post', `/branch/patients/${patientId}/bhrt`, doctorUser).send({
        status: 'other',
        date: '2026-09-20',
      });
      expect((await api('get', `/branch/patients/${patientId}`, frontDesk)).body.data.bhrtStatus).toBe(
        'none',
      );
      await api('post', `/branch/patients/${patientId}/bhrt`, doctorUser).send({
        status: 'off',
        date: '2026-01-01',
      });
      expect((await api('get', `/branch/patients/${patientId}`, frontDesk)).body.data.bhrtStatus).toBe(
        'none',
      );

      const log = await api('get', `/branch/patients/${patientId}/bhrt`, frontDesk);
      expect(log.body.data.map((e: { status: string }) => e.status)).toEqual(['other', 'on', 'off']);
    });

    it('manages medical records and imaging files', async () => {
      const created = await request(app)
        .post(`/api/v1/branch/patients/${patientId}/medical-records`)
        .set(bearer(frontDesk))
        .field('data', JSON.stringify({ type: 'imaging', date: '2026-09-02', note: 'Ultrasound' }))
        .attach('files', Buffer.from('%PDF-1.4'), { filename: 'scan.pdf', contentType: 'application/pdf' });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({ type: 'imaging', note: 'Ultrasound' });
      const recordId = created.body.data.id;

      const added = await request(app)
        .post(`/api/v1/branch/patients/${patientId}/medical-records/${recordId}/files`)
        .set(bearer(frontDesk))
        .attach('files', Buffer.from('png'), { filename: 'b.png', contentType: 'image/png' });
      expect(added.body.data.files).toHaveLength(2);
      const fileId = added.body.data.files[0].id;
      expect(
        (await api('get', `/branch/patients/${patientId}/medical-records/files/${fileId}/url`, frontDesk))
          .status,
      ).toBe(200);
      expect(
        (
          await api(
            'delete',
            `/branch/patients/${patientId}/medical-records/${recordId}/files/${fileId}`,
            frontDesk,
          )
        ).status,
      ).toBe(204);

      const imaging = await api(
        'get',
        `/branch/patients/${patientId}/medical-records?type=imaging`,
        frontDesk,
      );
      expect(imaging.body.data).toHaveLength(1);
      expect(imaging.body.data[0].files).toHaveLength(1);
      expect(imaging.body.data[0]).toMatchObject({ ownBranch: true, branch: { code: 'LHR' } });

      const elsewhere = await api('get', `/branch/patients/${patientId}/medical-records`, islamabadAdmin);
      const seen = elsewhere.body.data.find((r: { id: string }) => r.id === recordId);
      expect(seen).toMatchObject({ ownBranch: false, branch: { code: 'LHR' } });
      const url = `/branch/patients/${patientId}/medical-records`;
      const seenFile = seen.files[0].id;
      expect((await api('get', `${url}/files/${seenFile}/url`, islamabadAdmin)).status).toBe(200);
      expect((await api('patch', `${url}/${recordId}`, islamabadAdmin).send({ note: 'x' })).status).toBe(404);
      expect((await api('delete', `${url}/${recordId}`, islamabadAdmin)).status).toBe(404);
      expect((await api('delete', `${url}/${recordId}/files/${seenFile}`, islamabadAdmin)).status).toBe(404);

      const updated = await api(
        'patch',
        `/branch/patients/${patientId}/medical-records/${recordId}`,
        frontDesk,
      ).send({
        type: 'medical_record',
      });
      expect(updated.body.data.type).toBe('medical_record');
      expect(
        (await api('delete', `/branch/patients/${patientId}/medical-records/${recordId}`, frontDesk)).status,
      ).toBe(204);
      expect(
        (await api('get', `/branch/patients/${patientId}/medical-records`, islamabadAdmin)).body.data,
      ).toEqual([]);
    });

    it('reads saved record files with AI and keeps uploaded reports with the summary', async () => {
      const saved = {
        provider: env.AI_PROVIDER,
        gemini: env.GEMINI_API_KEY,
        fallback: env.GEMINI_FALLBACK_MODEL,
      };
      env.AI_PROVIDER = 'gemini';
      env.GEMINI_API_KEY = 'test-key';
      env.GEMINI_FALLBACK_MODEL = env.GEMINI_MODEL;
      const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          testDate: '2026-09-15',
                          results: [{ test: 'fsh', value: '40', unit: 'mIU/mL', document: 1 }],
                          summary: {
                            patient: [],
                            abnormal: [],
                            normal: [{ category: 'Hormones', tests: 'FSH' }],
                            overview: 'Normal.',
                            reviewPoints: [],
                            unreadable: [],
                          },
                          documents: [],
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
      );
      try {
        const record = await request(app)
          .post(`/api/v1/branch/patients/${patientId}/medical-records`)
          .set(bearer(frontDesk))
          .field('data', JSON.stringify({ type: 'medical_record', date: '2026-09-15' }))
          .attach('files', Buffer.from('%PDF-1.4 fsh'), {
            filename: 'fsh.pdf',
            contentType: 'application/pdf',
          });
        const fileId = record.body.data.files[0].id;

        const read = await request(app)
          .post(`/api/v1/branch/patients/${patientId}/blood-work/read-report`)
          .set(bearer(frontDesk))
          .field('recordFileIds', fileId)
          .attach('files', Buffer.from('jpg'), { filename: 'photo.jpg', contentType: 'image/jpeg' });
        expect(read.status).toBe(200);
        expect(read.body.data.results).toEqual([
          { test: 'fsh', value: '40', unit: 'mIU/mL', qualifier: null, testDate: '2026-09-15' },
        ]);
        expect(read.body.data.summary.fileName).toBe('fsh.pdf, photo.jpg');
        const summary = read.body.data.summary;
        expect(summary.files).toEqual([
          {
            index: 0,
            name: 'fsh.pdf',
            contentType: 'application/pdf',
            sizeBytes: 12,
            recordFileId: fileId,
            stored: false,
          },
          {
            index: 1,
            name: 'photo.jpg',
            contentType: 'image/jpeg',
            sizeBytes: 3,
            recordFileId: null,
            stored: true,
          },
        ]);
        const link = await request(app)
          .get(`/api/v1/branch/patients/${patientId}/report-summaries/${summary.id}/files/1/url`)
          .set(bearer(frontDesk));
        expect(link.status).toBe(200);
        expect(link.body.data.url).toContain('/lab-reports/');
        expect(
          (
            await request(app)
              .get(`/api/v1/branch/patients/${patientId}/report-summaries/${summary.id}/files/0/url`)
              .set(bearer(frontDesk))
          ).status,
        ).toBe(404);
        const records = await api('get', `/branch/patients/${patientId}/medical-records`, frontDesk);
        expect(records.body.data).toHaveLength(1);
        const sent = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
        const parts = sent.contents[0].parts;
        expect(parts[0].text).toBe('Document 1: fsh.pdf');
        expect(parts[1].inline_data).toEqual({
          mime_type: 'application/pdf',
          data: Buffer.from('%PDF-1.4 fsh').toString('base64'),
        });

        const savedOnly = await request(app)
          .post(`/api/v1/branch/patients/${patientId}/blood-work/read-report`)
          .set(bearer(frontDesk))
          .send({ recordFileIds: [fileId] });
        expect(savedOnly.status).toBe(200);
        expect(savedOnly.body.data.summary.files).toHaveLength(1);

        const otherBranch = await request(app)
          .post(`/api/v1/branch/patients/${patientId}/blood-work/read-report`)
          .set(bearer(islamabadAdmin))
          .send({ recordFileIds: [fileId] });
        expect(otherBranch.status).toBe(404);

        const nothing = await request(app)
          .post(`/api/v1/branch/patients/${patientId}/blood-work/read-report`)
          .set(bearer(frontDesk))
          .send({});
        expect(nothing.status).toBe(400);
      } finally {
        env.AI_PROVIDER = saved.provider;
        env.GEMINI_API_KEY = saved.gemini;
        env.GEMINI_FALLBACK_MODEL = saved.fallback;
        fetchMock.mockRestore();
      }
    });

    it('builds the patient timeline for a branch, and for every branch for super admin', async () => {
      const timeline = await api('get', `/branch/patients/${patientId}/timeline`, frontDesk);
      expect(timeline.status).toBe(200);
      expect(timeline.body.data.scope).toBe('branch');
      expect(timeline.body.data.consultations.length).toBe(3);
      expect(timeline.body.data.prescriptions).toEqual([]);
      expect(timeline.body.data.bhrt).toHaveLength(3);
      expect(timeline.body.data.consultations[0].sections).toBeDefined();

      const doctorView = await api('get', `/branch/patients/${patientId}/timeline`, doctorUser);
      expect(doctorView.body.data.consultations).toHaveLength(2);

      await api('post', `/branch/patients/${patientId}/bhrt?branchId=${islamabadId}`, superAdmin).send({
        status: 'recommended',
      });
      const isb = await api('get', `/branch/patients/${patientId}/timeline`, islamabadAdmin);
      expect(isb.body.data.consultations).toEqual([]);
      expect(isb.body.data.bhrt).toHaveLength(1);
      const all = await api('get', `/branch/patients/${patientId}/timeline`, superAdmin);
      expect(all.body.data.scope).toBe('all_branches');
      expect(all.body.data.bhrt).toHaveLength(4);
    });
  });
});

describe('consultation races and delete', () => {
  let admin: { id: string };
  let doctorUser: { id: string };
  let patientId: string;
  let doctorId: string;

  const api = (method: 'get' | 'post' | 'put' | 'delete', path: string, who: { id: string }) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));
  const book = async (date: string) =>
    (
      await api('post', '/branch/appointments', admin).send({
        patientId,
        doctorId,
        date,
        timeFrom: '11:00',
        timeTo: '11:30',
        mode: 'physical',
        visitType: 'new',
      })
    ).body.data.id as string;

  beforeAll(async () => {
    const branchId = (await createBranch({ code: 'FSD' })).id;
    admin = await createStaff(fake, { role: 'branch_admin', branchId });
    doctorUser = await createStaff(fake, { role: 'doctor', branchId });
    doctorId = (await api('post', '/branch/doctors', admin).send({ staffId: doctorUser.id })).body.data.id;
    patientId = (
      await api('post', '/branch/patients', admin).send({
        name: 'Race Patient',
        phone: '923331112233',
        city: 'Faisalabad',
      })
    ).body.data.id;
  });

  it('opens one consultation when two people open the visit at the same time', async () => {
    const appointmentId = await book('2026-11-02');
    const opened = await Promise.all([
      api('post', `/branch/appointments/${appointmentId}/consultation`, admin),
      api('post', `/branch/appointments/${appointmentId}/consultation`, doctorUser),
      api('post', `/branch/appointments/${appointmentId}/consultation`, admin),
    ]);
    expect(opened.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(opened.map((r) => r.body.data.id)).size).toBe(1);
  });

  it('saves a first section sent twice at the same time without a conflict', async () => {
    const appointmentId = await book('2026-11-03');
    const id = (await api('post', `/branch/appointments/${appointmentId}/consultation`, doctorUser)).body.data
      .id;
    const body = { symptoms: ['hair_loss'], severity: { hair_loss: 1 } };
    const saved = await Promise.all(
      [1, 2, 3].map(() =>
        api('put', `/branch/consultations/${id}/sections/additional_symptoms`, doctorUser).send(body),
      ),
    );
    expect(saved.map((r) => r.status)).toEqual([200, 200, 200]);
  });

  it('keeps a consultation that has a prescription, and deletes an empty one', async () => {
    const withRx = (
      await api('post', `/branch/appointments/${await book('2026-11-04')}/consultation`, doctorUser)
    ).body.data.id;
    const rx = await api('post', '/branch/prescriptions', doctorUser).send({
      consultationId: withRx,
      date: '2026-11-04',
      diagnosis: 'Perimenopause',
      followupDate: '2026-12-04',
      planTreatment: '<p>Start BHRT</p>',
      items: [{ name: 'Vitamin D', category: 'skin_care', dose: '1 daily' }],
    });
    expect(rx.status).toBe(201);
    const blocked = await api('delete', `/branch/consultations/${withRx}`, admin);
    expect(blocked.status).toBe(409);
    expect((await api('get', `/branch/consultations/${withRx}`, admin)).status).toBe(200);

    const empty = (
      await api('post', `/branch/appointments/${await book('2026-11-05')}/consultation`, doctorUser)
    ).body.data.id;
    expect((await api('delete', `/branch/consultations/${empty}`, admin)).status).toBe(204);
  });
});
