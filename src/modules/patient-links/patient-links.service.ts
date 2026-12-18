import { AppDataSource } from '../../database/data-source';
import { repo } from '../../database/transaction';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { createSignedToken, readSignedToken } from '../../lib/signed-token';
import { BUCKETS, createSignedUrl } from '../../lib/storage';
import { getAppointmentRecord } from '../appointments/appointment-access';
import { Appointment } from '../appointments/appointment.entity';
import { medicalRecordsService, patientRecordsTimeline } from '../clinical-records/clinical-records.service';
import { type MedicalRecordType } from '../medical-records/medical-record.entity';
import { type SectionKey } from '../consultations/consultation-section.entity';
import { consultationsService } from '../consultations/consultations.service';
import { companyService } from '../company/company.service';
import { type Viewer } from '../doctors/doctors.service';
import { MedicalRecordFile } from '../medical-records/medical-record-file.entity';
import { Patient } from '../patients/patient.entity';
import { prescriptionsService } from '../prescriptions/prescriptions.service';

const LINK_TTL_SECONDS = 30 * 24 * 60 * 60;

const invalidLink = () => new AppError(404, 'NOT_FOUND', 'This link is invalid or has expired');

export const PUBLIC_SECTIONS = ['basic_info', 'medical_history', 'additional_symptoms'] as const;
export type PublicSectionKey = (typeof PUBLIC_SECTIONS)[number];
export const LINK_SECTIONS = [...PUBLIC_SECTIONS, 'follow_up'] as const;
export type LinkSectionKey = (typeof LINK_SECTIONS)[number];
export const FOLLOW_UP_LINK_SECTIONS: readonly LinkSectionKey[] = ['basic_info', 'follow_up'];

export const linkSectionsFor = (visitType: string | null | undefined): readonly LinkSectionKey[] =>
  visitType === 'followup' ? FOLLOW_UP_LINK_SECTIONS : PUBLIC_SECTIONS;

export const PUBLIC_SYMPTOMS = [
  'difficulty_concentrating',
  'brain_fog',
  'word_finding_difficulty',
  'reduced_multitasking',
  'mood_swings',
  'irritability',
  'lack_of_tolerance',
  'feeling_anxious',
  'panic_attacks',
  'feeling_tense',
  'crying_spells',
  'feeling_depressed',
  'flat_mood',
  'low_motivation',
  'low_self_worth',
  'feeling_hopeless',
  'feeling_bad_about_yourself',
  'not_feeling_yourself',
  'loss_of_interest',
  'self_harm_thoughts',
  'unhealthy_food_behaviour',
  'addictive_behaviour',
  'fatigue',
  'difficulty_sleeping',
  'low_libido',
  'headaches',
  'migraines',
  'tinnitus',
  'pins_and_needles',
  'hot_flushes',
  'night_sweats',
  'crawling_sensation',
  'dizziness_vertigo',
  'internal_tremors',
  'restless_legs',
  'dry_skin',
  'skin_itching',
  'dry_hair',
  'hair_loss',
  'skin_issues',
  'nail_changes',
  'weight_gain',
  'weight_loss',
  'belly_fat',
  'bloating',
  'constipation',
  'gas',
  'abdominal_pain',
  'heartburn',
  'diarrhea',
  'heavier_periods',
  'lighter_periods',
  'longer_periods',
  'shorter_periods',
  'longer_cycle',
  'shorter_cycle',
  'irregular_periods',
  'vaginal_dryness',
  'vaginal_itching',
  'painful_sex',
  'frequent_urination',
  'stress_incontinence',
  'nocturia',
  'recurrent_utis',
  'painful_urination',
  'joint_pains',
  'muscle_pains',
  'joint_stiffness',
  'frozen_shoulder',
  'foot_pain',
  'breast_pain',
  'palpitations',
  'difficulty_breathing',
  'chest_pain',
  'hay_fever',
  'food_intolerances',
  'reduced_alcohol_tolerance',
  'dry_eyes',
  'dry_mouth',
  'burning_mouth',
  'increased_smell',
  'worsening_mental_condition',
  'worsening_physical_condition',
  'impact_work',
  'marital_conflicts',
  'impact_family',
  'impact_social',
  'impact_activity',
] as const;

const asObject = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const asList = (value: unknown) => (Array.isArray(value) ? (value as string[]) : []);

export function mergeIntake(key: LinkSectionKey, saved: Record<string, unknown>, body: unknown) {
  const next = asObject(body);
  if (key !== 'additional_symptoms') return { ...saved, ...next };
  const publicKeys = PUBLIC_SYMPTOMS as readonly string[];
  const symptoms = [
    ...new Set([
      ...asList(saved.symptoms).filter((s) => !publicKeys.includes(s)),
      ...asList(next.symptoms).filter((s) => publicKeys.includes(s)),
    ]),
  ];
  const savedSeverity = asObject(saved.severity);
  const nextSeverity = asObject(next.severity);
  const severity = Object.fromEntries(
    symptoms
      .map((s) => [s, publicKeys.includes(s) && s in nextSeverity ? nextSeverity[s] : savedSeverity[s]] as const)
      .filter(([, level]) => typeof level === 'number'),
  );
  return { ...saved, symptoms, severity };
}

const RESOURCE_KEYS = [
  'glpDietPlan',
  'generalDietPlan',
  'liverDetox',
  'skinCareRoutine',
  'hairCareRoutine',
  'pcos',
] as const;

function patientOf(token: string) {
  const payload = readSignedToken<{
    kind?: unknown;
    patientId?: unknown;
    appointmentId?: unknown;
    issuedBy?: unknown;
  }>(token);
  if (!payload || payload.kind !== 'patient-history' || typeof payload.patientId !== 'string')
    throw invalidLink();
  return {
    patientId: payload.patientId,
    appointmentId: typeof payload.appointmentId === 'string' ? payload.appointmentId : null,
    issuedBy: typeof payload.issuedBy === 'string' ? payload.issuedBy : null,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

const formClosed = () =>
  new AppError(
    409,
    'CONFLICT',
    'This link can only show the history. Ask the clinic for a new link to fill the form.',
  );

async function formContext(token: string, ip: string | null) {
  const link = patientOf(token);
  if (!link.appointmentId || !link.issuedBy) throw formClosed();
  const appointment = await repo(Appointment).findOne({ where: { id: link.appointmentId } });
  if (!appointment || appointment.patientId !== link.patientId) throw invalidLink();
  const [staff] = (await AppDataSource.query(
    `SELECT id, role, branch_id AS "branchId" FROM staff_profiles WHERE id = $1 AND deleted_at IS NULL`,
    [link.issuedBy],
  )) as { id: string; role: Actor['role']; branchId: string | null }[];
  if (!staff) throw formClosed();
  const actor: Actor = {
    userId: staff.id,
    role: staff.role,
    branchId: staff.branchId,
    isSuperAdmin: staff.role === 'super_admin',
    ip,
  };
  const viewer = { branchId: appointment.branchId, doctorId: null };
  return { link, appointment, actor, viewer };
}

async function publicForm(appointmentId: string | null) {
  if (!appointmentId) return { form: null, resources: [] as string[] };
  const appointment = await repo(Appointment).findOne({
    where: { id: appointmentId },
    relations: { patient: true },
  });
  if (!appointment) return { form: null, resources: [] as string[] };
  const viewer = { branchId: appointment.branchId, doctorId: null };
  const consultation = await consultationsService.forAppointment(viewer, appointmentId).catch(() => null);
  const plans = (consultation?.sections.plans?.data ?? {}) as Record<string, unknown>;
  const sectionKeys = linkSectionsFor(appointment.visitType);
  return {
    form: {
      visitType: appointment.visitType,
      sectionKeys,
      appointmentNo: appointment.appointmentNo,
      repeatNo: appointment.repeatNo,
      date: appointment.date,
      defaults: {
        name: appointment.patient?.name ?? null,
        age: appointment.patient?.age ?? null,
        city: appointment.patient?.city ?? null,
        country: appointment.patient?.country ?? null,
      },
      sections: Object.fromEntries(
        sectionKeys.map((key) => [key, consultation?.sections[key]?.data ?? null]),
      ) as Partial<Record<LinkSectionKey, Record<string, unknown> | null>>,
    },
    resources: RESOURCE_KEYS.filter((key) => plans[key] === 'yes'),
  };
}

export const patientLinksService = {
  async create(viewer: Viewer, appointmentId: string, issuedBy: string) {
    const appointment = await getAppointmentRecord(viewer, appointmentId);
    const { token, expiresAt } = createSignedToken(
      { kind: 'patient-history', patientId: appointment.patientId, appointmentId: appointment.id, issuedBy },
      LINK_TTL_SECONDS,
    );
    return { token, expiresAt: expiresAt.toISOString() };
  },

  async history(token: string) {
    const { patientId, appointmentId, expiresAt } = patientOf(token);
    const patient = await repo(Patient).findOne({ where: { id: patientId } });
    if (!patient) throw invalidLink();
    const [company, visits, prescriptions, records, medicalRecords, extra] = await Promise.all([
      companyService.get(),
      repo(Appointment).find({
        where: { patientId },
        relations: { doctor: true },
        order: { date: 'DESC', timeFrom: 'DESC' },
      }),
      prescriptionsService.timeline(null, patientId, null),
      patientRecordsTimeline(null, patientId),
      medicalRecordsService.timeline(null, patientId),
      publicForm(appointmentId),
    ]);
    return {
      ...extra,
      phone: patient.phone,
      clinic: company ? { name: company.name, phone: company.phone, address: company.address } : null,
      patient: { patientNo: patient.patientNo, name: patient.name, city: patient.city },
      expiresAt,
      appointments: visits.map((a) => ({
        appointmentNo: a.appointmentNo,
        repeatNo: a.repeatNo,
        date: a.date,
        timeFrom: a.timeFrom,
        timeTo: a.timeTo,
        doctor: a.doctor?.displayName ?? null,
        mode: a.mode,
        status: a.status,
      })),
      prescriptions: prescriptions.map((p) => ({
        id: p.id,
        prescriptionNo: p.prescriptionNo,
        date: p.date,
        doctor: p.doctor?.name ?? null,
        diagnosis: p.diagnosis,
        planTreatment: p.planTreatment,
        followupDate: p.followupDate,
        items: p.items.map((i) => ({
          category: i.category,
          name: i.name,
          dose: i.dose,
          instructions: i.instructions,
        })),
      })),
      bloodWork: records.bloodWork.map((b) => ({
        test: b.test,
        value: `${b.qualifier ?? ''}${String(b.value)}`,
        unit: b.unit,
        testDate: b.testDate,
      })),
      bhrt: records.bhrt.map((h) => ({ date: h.date, status: h.status, note: h.note })),
      medicalRecords: medicalRecords.map((r) => ({
        id: r.id,
        type: r.type,
        date: r.date,
        note: r.note,
        files: r.files.map((f) => ({ id: f.id, originalName: f.originalName, contentType: f.contentType })),
      })),
    };
  },

  async saveSection(token: string, key: LinkSectionKey, body: unknown, ip: string | null) {
    const { appointment, actor, viewer } = await formContext(token, ip);
    if (!linkSectionsFor(appointment.visitType).includes(key))
      throw AppError.badRequest(
        appointment.visitType === 'followup'
          ? 'This follow up visit uses the follow up form'
          : 'The follow up form is only for follow up visits',
      );
    const opened = await consultationsService.open(actor, viewer, appointment.id);
    const current = await consultationsService.forAppointment(viewer, appointment.id).catch(() => null);
    const saved = asObject(current?.sections[key]?.data);
    const result = await consultationsService.saveSection(
      actor,
      viewer,
      opened.consultation.id,
      key as SectionKey,
      mergeIntake(key, saved, body),
    );
    return { key, data: result.section?.data ?? null };
  },

  async addRecord(
    token: string,
    input: { type: MedicalRecordType; note?: string | null },
    files: Express.Multer.File[],
    ip: string | null,
  ) {
    const { link, appointment, actor } = await formContext(token, ip);
    if (files.length === 0) throw AppError.badRequest('Choose at least one file');
    const record = await medicalRecordsService.create(
      actor,
      appointment.branchId,
      link.patientId,
      {
        type: input.type,
        note: input.note ?? null,
        appointmentId: appointment.id,
      } as never,
      files,
    );
    return { id: record.id };
  },

  async fileUrl(token: string, fileId: string) {
    const { patientId } = patientOf(token);
    const file = await repo(MedicalRecordFile)
      .createQueryBuilder('f')
      .innerJoinAndSelect('f.medicalRecord', 'mr')
      .where('f.id = :fileId', { fileId })
      .andWhere('mr.patientId = :patientId', { patientId })
      .getOne();
    if (!file) throw AppError.notFound('File');
    return createSignedUrl(BUCKETS.medicalRecords, file.filePath);
  },
};
