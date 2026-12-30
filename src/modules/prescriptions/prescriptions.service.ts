import { randomUUID } from 'node:crypto';
import { type EntityManager } from 'typeorm';
import { AppDataSource } from '../../database/data-source';
import { branchScopedRepository } from '../../database/branch-scoped.repository';
import { repo, withTransaction } from '../../database/transaction';
import { Branch } from '../branches/branch.entity';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { escapeLike, pageMeta, paginate } from '../../lib/pagination';
import { BUCKETS, createSignedUrl } from '../../lib/storage';
import { today } from '../../lib/validation';
import { auditService } from '../audit/audit.service';
import { companyService } from '../company/company.service';
import {
  Consultation,
  type Affordability,
  type FinancialAssistance,
  type StoredConsultationCategory,
  type UnaffordableItem,
} from '../consultations/consultation.entity';
import { Doctor } from '../doctors/doctor.entity';
import { type Viewer } from '../doctors/doctors.service';
import { patientsService } from '../patients/patients.service';
import { CATALOG_SEED } from './catalog-seed';
import {
  PRESCRIPTION_CATEGORIES,
  PrescriptionCatalogItem,
  type PrescriptionCategory,
} from './prescription-catalog-item.entity';
import { StaffProfile } from '../staff/staff-profile.entity';
import { PrescriptionItem } from './prescription-item.entity';
import { Prescription, type FollowupChangeSource, type PrescriptionNotes } from './prescription.entity';
import {
  type CatalogQuery,
  type CreateCatalogItemInput,
  CLINICAL_FILTER_KEYS,
  type CreatePrescriptionInput,
  type FollowUpListQuery,
  type PrescriptionItemInput,
  type PrescriptionListQuery,
  type UpdateCatalogItemInput,
  type UpdatePrescriptionInput,
} from './prescriptions.schemas';
import { phoneLike } from '../patients/phone';
import { appStatusSql, type AppAccess } from '../patient-app/app-access';
import { region } from '../../config/region';

const catalog = branchScopedRepository(PrescriptionCatalogItem, 'cat');
const prescriptions = branchScopedRepository(Prescription, 'rx');
const items = branchScopedRepository(PrescriptionItem, 'item');

const NOTE_BY_CATEGORY: Partial<Record<PrescriptionCategory, keyof PrescriptionNotes>> = {
  lab: 'blood',
  imaging: 'imaging',
  supplement: 'supplements',
  skin_care: 'skinCare',
  hair_care: 'hairCare',
};

const toCatalogDto = (c: PrescriptionCatalogItem) => ({
  id: c.id,
  code: c.code,
  category: c.category,
  groupName: c.groupName,
  name: c.name,
  defaultDose: c.defaultDose,
  defaultInstructions: c.defaultInstructions,
  productId: c.productId,
  sortOrder: c.sortOrder,
  isActive: c.isActive,
});

const toItemDto = (i: PrescriptionItem) => ({
  id: i.id,
  catalogItemId: i.catalogItemId,
  category: i.category,
  groupName: i.groupName,
  name: i.name,
  dose: i.dose,
  instructions: i.instructions,
  optional: i.optional,
  sortOrder: i.sortOrder,
});

type LoadedPrescription = Prescription & { followupChanger?: StaffProfile | null };

const staffName = (staff: StaffProfile | null | undefined) =>
  staff ? `${staff.firstName} ${staff.lastName}`.trim() || null : null;

function followupChange(rx: LoadedPrescription) {
  if (!rx.followupChangedVia || !rx.followupChangedAt) return null;
  return {
    via: rx.followupChangedVia,
    at: new Date(rx.followupChangedAt).toISOString(),
    by: staffName(rx.followupChanger),
  };
}

const FOLLOWUP_CHANGER = [
  'rx.followupChanger',
  StaffProfile,
  'followupChanger',
  'followupChanger.id = rx.followup_changed_by',
] as const;

function toPrescriptionDto(rx: LoadedPrescription) {
  return {
    id: rx.id,
    prescriptionNo: rx.prescriptionNo,
    branchId: rx.branchId,
    patientId: rx.patientId,
    patient: rx.patient
      ? { id: rx.patient.id, patientNo: rx.patient.patientNo, name: rx.patient.name, phone: rx.patient.phone }
      : null,
    doctorId: rx.doctorId,
    doctor: rx.doctor ? { id: rx.doctor.id, name: rx.doctor.displayName } : null,
    consultationId: rx.consultationId,
    date: rx.date,
    diagnosis: rx.diagnosis,
    notes: rx.notes,
    planTreatment: rx.planTreatment,
    followupDate: rx.followupDate,
    followupChange: followupChange(rx),
    templateVersion: rx.templateVersion,
    items: [...(rx.items ?? [])].sort((a, b) => a.sortOrder - b.sortOrder).map(toItemDto),
    createdBy: rx.createdBy,
    createdAt: rx.createdAt,
    updatedAt: rx.updatedAt,
  };
}

function scoped(viewer: Viewer, manager?: EntityManager) {
  const qb = prescriptions
    .query(viewer.branchId, manager)
    .leftJoinAndSelect('rx.patient', 'patient')
    .leftJoinAndSelect('rx.doctor', 'doctor')
    .leftJoinAndMapOne(...FOLLOWUP_CHANGER);
  if (viewer.doctorId) qb.andWhere('rx.doctorId = :viewerDoctorId', { viewerDoctorId: viewer.doctorId });
  return qb;
}

async function getPrescription(viewer: Viewer, id: string, manager?: EntityManager) {
  const rx = await scoped(viewer, manager)
    .leftJoinAndSelect('rx.items', 'item', 'item.deletedAt IS NULL')
    .andWhere('rx.id = :id', { id })
    .getOne();
  if (!rx) throw AppError.notFound('Prescription');
  return rx;
}

async function getPrescriptionById(id: string) {
  const rx = await AppDataSource.getRepository(Prescription)
    .createQueryBuilder('rx')
    .leftJoinAndSelect('rx.patient', 'patient')
    .leftJoinAndSelect('rx.doctor', 'doctor')
    .leftJoinAndSelect('rx.items', 'item', 'item.deletedAt IS NULL')
    .leftJoinAndMapOne(...FOLLOWUP_CHANGER)
    .where('rx.id = :id', { id })
    .andWhere('rx.deleted_at IS NULL')
    .getOne();
  if (!rx) throw AppError.notFound('Prescription');
  return rx;
}

async function patientVisitedBranch(patientId: string, branchId: string) {
  const rows = (await AppDataSource.query(
    `SELECT 1 FROM appointments WHERE patient_id = $1 AND branch_id = $2 AND deleted_at IS NULL LIMIT 1`,
    [patientId, branchId],
  )) as unknown[];
  return rows.length > 0;
}

async function getCatalogItem(branchId: string, id: string, manager?: EntityManager) {
  const item = await catalog.findById(branchId, id, manager);
  if (!item) throw AppError.notFound('Catalog item');
  return item;
}

type SavedItem = Pick<PrescriptionItemInput, 'catalogItemId' | 'dose' | 'instructions'>;

function catalogLockedItems(inputs: PrescriptionItemInput[], saved: SavedItem[]): PrescriptionItemInput[] {
  const savedOf = new Map(saved.filter((i) => i.catalogItemId).map((i) => [i.catalogItemId, i]));
  return inputs.map((input) => {
    if (!input.catalogItemId) return input;
    const kept = savedOf.get(input.catalogItemId);
    return {
      catalogItemId: input.catalogItemId,
      optional: input.optional,
      ...(kept ? { dose: kept.dose ?? null, instructions: kept.instructions ?? null } : {}),
    };
  });
}

async function resolveItems(branchId: string, inputs: PrescriptionItemInput[], manager: EntityManager) {
  const ids = inputs.map((i) => i.catalogItemId).filter((id): id is string => Boolean(id));
  const found = await catalog.findByIds(branchId, ids, manager);
  const byId = new Map(found.map((c) => [c.id, c]));
  return inputs.map((input, index) => {
    const source = input.catalogItemId ? byId.get(input.catalogItemId) : undefined;
    if (input.catalogItemId && !source) {
      throw AppError.badRequest(`Item ${index + 1}: the catalog item was not found in this branch`);
    }
    if (source && !source.isActive)
      throw AppError.badRequest(`Item ${index + 1}: "${source.name}" is no longer offered`);
    return {
      catalogItemId: source?.id ?? null,
      category: (input.category ?? source?.category) as PrescriptionCategory,
      groupName: input.groupName ?? source?.groupName ?? 'Other',
      name: input.name ?? (source?.name as string),
      dose: input.dose !== undefined ? input.dose : (source?.defaultDose ?? null),
      instructions:
        input.instructions !== undefined ? input.instructions : (source?.defaultInstructions ?? null),
      optional: input.optional ?? false,
      sortOrder: source?.sortOrder ?? 100000 + index,
    };
  });
}

async function insertItems(
  manager: EntityManager,
  actor: Actor,
  branchId: string,
  prescriptionId: string,
  inputs: PrescriptionItemInput[],
) {
  for (const item of await resolveItems(branchId, inputs, manager)) {
    await items.create(branchId, actor.userId, { ...item, prescriptionId }, manager);
  }
}

async function resolveParties(viewer: Viewer, input: CreatePrescriptionInput, manager: EntityManager) {
  let patientId = input.patientId;
  let doctorId = input.doctorId ?? viewer.doctorId ?? undefined;
  let visitDate: string | null = null;
  if (input.consultationId) {
    const consultation = await repo(Consultation, manager).findOne({
      where: { id: input.consultationId, branchId: viewer.branchId },
    });
    if (!consultation) throw AppError.badRequest('The consultation was not found in this branch');
    if (patientId && patientId !== consultation.patientId) {
      throw AppError.badRequest('The consultation belongs to another patient');
    }
    patientId = consultation.patientId;
    doctorId = input.doctorId ?? consultation.doctorId;
    const [visit] = (await manager.query(
      `SELECT to_char(date, 'YYYY-MM-DD') AS date FROM appointments WHERE id = $1`,
      [consultation.appointmentId],
    )) as { date: string }[];
    visitDate = visit?.date ?? null;
  }
  if (!doctorId) throw AppError.badRequest('Select the doctor');
  if (viewer.doctorId && doctorId !== viewer.doctorId) {
    throw AppError.forbidden('Doctors can only write their own prescriptions');
  }
  const doctor = await repo(Doctor, manager).findOne({ where: { id: doctorId, branchId: viewer.branchId } });
  if (!doctor) throw AppError.badRequest('The doctor was not found in this branch');
  await patientsService.require(patientId as string, manager);
  return { patientId: patientId as string, doctorId, visitDate };
}

export const catalogService = {
  async seedBranch(branchId: string, manager?: EntityManager) {
    const repository = repo(PrescriptionCatalogItem, manager);
    const existing = new Set(
      (await repository.find({ where: { branchId }, withDeleted: true, select: { code: true } })).map(
        (c) => c.code,
      ),
    );
    const missing = CATALOG_SEED.map((item, index) => ({ ...item, sortOrder: (index + 1) * 10 })).filter(
      (item) => !existing.has(item.code),
    );
    if (missing.length > 0) await repository.insert(missing.map((item) => ({ ...item, branchId })));
    return missing.length;
  },

  async list(branchId: string, query: CatalogQuery) {
    const qb = catalog.query(branchId);
    if (!query.includeInactive) qb.andWhere('cat.isActive = true');
    if (query.category) qb.andWhere('cat.category = :category', { category: query.category });
    const rows = await qb.orderBy('cat.sortOrder', 'ASC').addOrderBy('cat.name', 'ASC').getMany();
    return rows.map(toCatalogDto);
  },

  async create(actor: Actor, branchId: string, input: CreateCatalogItemInput) {
    const max = await catalog
      .query(branchId)
      .select('COALESCE(MAX(cat.sortOrder), 0)', 'max')
      .getRawOne<{ max: number }>();
    const item = await catalog.create(branchId, actor.userId, {
      ...input,
      code: `custom-${randomUUID()}`,
      sortOrder: input.sortOrder ?? Number(max?.max ?? 0) + 10,
      isActive: input.isActive ?? true,
    });
    return toCatalogDto(item);
  },

  async update(actor: Actor, branchId: string, id: string, input: UpdateCatalogItemInput) {
    const item = await getCatalogItem(branchId, id);
    Object.assign(item, input, { updatedBy: actor.userId });
    return toCatalogDto(await catalog.save(item));
  },

  async remove(actor: Actor, branchId: string, id: string) {
    const item = await getCatalogItem(branchId, id);
    await catalog.softDelete(item, actor.userId);
  },
};

async function buildPrintResponse(rx: Prescription) {
  const patient = await patientsService.require(rx.patientId);
  const doctor = rx.doctor;
  const company = await companyService.get().catch(() => null);
  const signatureUrl = doctor?.signaturePath
    ? ((await createSignedUrl(BUCKETS.doctorSignatures, doctor.signaturePath).catch(() => null))?.url ?? null)
    : null;
  const dto = toPrescriptionDto(rx);
  const sections = PRESCRIPTION_CATEGORIES.map((category) => {
    const inCategory = dto.items.filter((i) => i.category === category);
    const groups = [...new Set(inCategory.map((i) => i.groupName))].map((groupName) => ({
      groupName,
      items: inCategory.filter((i) => i.groupName === groupName),
    }));
    const noteKey = NOTE_BY_CATEGORY[category];
    return { category, note: noteKey ? (rx.notes[noteKey] ?? null) : null, groups };
  }).filter((s) => s.groups.length > 0 || s.note);
  const { items: _items, ...prescription } = dto;
  return {
    company: company ? { name: company.name, phone: company.phone, logoPath: company.logoPath } : null,
    doctor: {
      name: doctor?.displayName ?? '',
      phone: doctor?.phone ?? null,
      details: doctor?.details ?? null,
      signatureUrl,
    },
    patient: {
      patientNo: patient.patientNo,
      name: patient.name,
      phone: patient.phone,
      age: patient.age,
      city: patient.city,
      country: patient.country,
    },
    prescription,
    sections,
  };
}

function assertFollowupAfter(date: string, followupDate: string | null | undefined) {
  if (followupDate && followupDate < date) {
    throw AppError.badRequest('The follow up date cannot be before the prescription date', {
      followupDate: 'The follow up date cannot be before the prescription date',
    });
  }
}

const latestBasicInfo = (field: 'occupation' | 'husbandOccupation') => `
  SELECT trim(cs.data->>'${field}') AS occupation
    FROM consultation_sections cs
    JOIN consultations c ON c.id = cs.consultation_id AND c.deleted_at IS NULL
   WHERE c.patient_id = l.patient_id AND c.branch_id = l.branch_id AND cs.deleted_at IS NULL
     AND cs.section_key = 'basic_info' AND COALESCE(trim(cs.data->>'${field}'), '') <> ''
   ORDER BY c.created_at DESC
   LIMIT 1`;

interface FollowUpViewer {
  branchId: string | null;
  doctorId: string | null;
}

const FOLLOW_UP_SORT: Record<string, string> = {
  followupDate: 'l.followup_date ASC NULLS LAST, p.name ASC',
  '-followupDate': 'l.followup_date DESC NULLS LAST, p.name ASC',
  date: 'COALESCE(lv.date, l.date) ASC, p.name ASC',
  '-date': 'COALESCE(lv.date, l.date) DESC, p.name ASC',
  lastMessageAt: 'lm.at ASC NULLS LAST, p.name ASC',
  '-lastMessageAt': 'lm.at DESC NULLS LAST, p.name ASC',
};

const LATEST_FLAGS = `
  SELECT c.loyal_patient, c.affordability, c.unaffordable_item, c.financial_assistance, c.category
    FROM consultations c
   WHERE c.patient_id = l.patient_id AND c.branch_id = l.branch_id AND c.deleted_at IS NULL
   ORDER BY c.created_at DESC
   LIMIT 1`;

function flagFilter(flag: string, add: (value: unknown) => string) {
  if (flag === 'loyal_patient') return 'COALESCE(fl.loyal_patient, false)';
  if (flag === 'financial_assistance') return 'fl.financial_assistance IS NOT NULL';
  const [kind, value] = flag.split(':');
  const column = {
    financial_assistance: 'financial_assistance',
    affordability: 'affordability',
    unaffordable: 'unaffordable_item',
    category: 'category',
  }[kind as 'financial_assistance' | 'affordability' | 'unaffordable' | 'category'];
  return `fl.${column} = ${add(value)}`;
}

const LATEST_CLINICAL_REMARKS = `
  SELECT cs.data
    FROM consultation_sections cs
    JOIN consultations c ON c.id = cs.consultation_id AND c.deleted_at IS NULL
   WHERE c.patient_id = l.patient_id AND c.branch_id = l.branch_id AND cs.deleted_at IS NULL
     AND cs.section_key = 'clinical_assessment'
   ORDER BY c.created_at DESC
   LIMIT 1`;

const LAB_RESULTS_UPLOADED = `
  EXISTS (SELECT 1
            FROM (SELECT cs.data, c.created_at
                    FROM consultation_sections cs
                    JOIN consultations c ON c.id = cs.consultation_id AND c.deleted_at IS NULL
                   WHERE c.patient_id = l.patient_id AND c.branch_id = l.branch_id AND cs.deleted_at IS NULL
                     AND cs.section_key = 'clinical_assessment'
                   ORDER BY c.created_at DESC
                   LIMIT 1) lab
            JOIN medical_records mr ON mr.patient_id = l.patient_id AND mr.deleted_at IS NULL
                                   AND mr.type = 'medical_record' AND mr.created_at >= lab.created_at
           WHERE lab.data->'treatmentPlan' @> '["labs_ordered"]'::jsonb)`;

const CLINICAL_FILTER_FIELDS: Record<(typeof CLINICAL_FILTER_KEYS)[number], string> = {
  menopauseStage: 'menopauseStage',
  menopauseType: 'menopauseType',
  diagnosis: 'diagnoses',
  complaint: 'complaints',
  adherence: 'clinicalStatus',
  progress: 'clinicalStatus',
  treatment: 'treatmentPlan',
};

const LAST_PATIENT_MESSAGE = `
  SELECT MAX(m.created_at) AS at
    FROM chat_conversations cc
    JOIN chat_messages m ON m.conversation_id = cc.id
   WHERE cc.patient_id = l.patient_id AND m.sender = 'patient' AND m.kind IS DISTINCT FROM 'record_upload'`;

export const prescriptionsService = {
  async followUps(viewer: FollowUpViewer, query: FollowUpListQuery) {
    const params: unknown[] = [viewer.branchId];
    const add = (value: unknown) => {
      params.push(value);
      return `$${params.length}`;
    };
    const doctorOfList = viewer.doctorId ?? query.doctorId ?? null;
    const doctor = doctorOfList ? add(doctorOfList) : null;
    const own = doctor ? `AND rx.doctor_id = ${doctor}` : '';
    const byAppointment = query.patients === 'all' && Boolean(query.visitFrom || query.visitTo);
    const rangeFrom = byAppointment && query.visitFrom ? add(query.visitFrom) : null;
    const rangeTo = byAppointment && query.visitTo ? add(query.visitTo) : null;
    const inRange = [
      rangeFrom ? `AND a.date >= ${rangeFrom}::date` : '',
      rangeTo ? `AND a.date <= ${rangeTo}::date` : '',
    ].join(' ');
    const prescribed = `
      SELECT DISTINCT ON (rx.patient_id) rx.id, rx.prescription_no, rx.consultation_id, rx.patient_id,
             rx.branch_id, rx.doctor_id, rx.date, rx.followup_date, rx.followup_changed_at,
             rx.followup_changed_by, rx.followup_changed_via
        FROM prescriptions rx
       WHERE ($1::uuid IS NULL OR rx.branch_id = $1::uuid) AND rx.deleted_at IS NULL ${own}
       ORDER BY rx.patient_id, rx.date DESC, rx.created_at DESC`;
    const unprescribed = () => `
      SELECT DISTINCT ON (a.patient_id) NULL::uuid AS id, NULL::integer AS prescription_no,
             NULL::uuid AS consultation_id, a.patient_id, a.branch_id, a.doctor_id, a.date,
             NULL::date AS followup_date, NULL::timestamptz AS followup_changed_at,
             NULL::uuid AS followup_changed_by, NULL::varchar AS followup_changed_via
        FROM appointments a
       WHERE ($1::uuid IS NULL OR a.branch_id = $1::uuid) AND a.deleted_at IS NULL
         ${byAppointment ? inRange : `AND a.status <> 'cancelled' AND a.date <= ${add(today())}::date`}
         ${doctor ? `AND a.doctor_id = ${doctor}` : ''}
         AND NOT EXISTS (SELECT 1 FROM prescriptions rx
                          WHERE rx.patient_id = a.patient_id AND rx.deleted_at IS NULL
                            AND ($1::uuid IS NULL OR rx.branch_id = $1::uuid) ${own})
       ORDER BY a.patient_id, a.date DESC, a.time_from DESC`;
    const latest =
      query.patients === 'prescribed'
        ? prescribed
        : query.patients === 'new'
          ? unprescribed()
          : `(${prescribed}) UNION ALL (${unprescribed()})`;
    const where: string[] = [];
    if (query.followup === 'with_date') where.push('(l.followup_date IS NOT NULL OR l.id IS NULL)');
    if (query.followup === 'no_date') where.push('l.followup_date IS NULL');
    if (query.from) where.push(`l.followup_date >= ${add(query.from)}::date`);
    if (query.to) where.push(`l.followup_date <= ${add(query.to)}::date`);
    if (query.doctorId) where.push(`l.doctor_id = ${add(query.doctorId)}`);
    if (query.state === 'upcoming') where.push(`l.followup_date >= ${add(today())}::date`);
    if (query.state === 'overdue') where.push(`l.followup_date < ${add(today())}::date AND n.id IS NULL`);
    if (query.state === 'not_booked') where.push('n.id IS NULL');
    if (query.state === 'booked') where.push("n.id IS NOT NULL AND n.status <> 'completed'");
    if (query.state === 'done') where.push("n.status = 'completed'");
    if (query.city) where.push(`p.city ILIKE ${add(`%${escapeLike(query.city)}%`)}`);
    if (query.occupation) where.push(`lower(o.occupation) = lower(${add(query.occupation)})`);
    if (query.husbandOccupation) where.push(`lower(h.occupation) = lower(${add(query.husbandOccupation)})`);
    if (byAppointment) where.push('ra.id IS NOT NULL');
    if (query.visitFrom && !byAppointment)
      where.push(`COALESCE(lv.date, l.date) >= ${add(query.visitFrom)}::date`);
    if (query.visitTo && !byAppointment)
      where.push(`COALESCE(lv.date, l.date) <= ${add(query.visitTo)}::date`);
    if (query.lastVisitType) where.push(`lv.visit_type::text = ${add(query.lastVisitType)}`);
    if (query.appointmentFrom) where.push(`n.date >= ${add(query.appointmentFrom)}::date`);
    if (query.appointmentTo) where.push(`n.date <= ${add(query.appointmentTo)}::date`);
    if (query.appointment === 'booked') where.push("n.id IS NOT NULL AND n.status <> 'completed'");
    if (query.appointment === 'not_booked') where.push('n.id IS NULL');
    if (query.appointment === 'visited') where.push("n.status = 'completed'");
    if (query.app) where.push(`${appStatusSql('l.patient_id', 'acc')} = ${add(query.app)}`);
    if (query.flag) where.push(flagFilter(query.flag, add));
    const clinical = CLINICAL_FILTER_KEYS.filter((key) => query[key]);
    for (const key of clinical) {
      const match = `ca.data->'${CLINICAL_FILTER_FIELDS[key]}' @> jsonb_build_array(${add(query[key])}::text)`;
      where.push(
        key === 'menopauseStage' && query[key] === 'other_diagnoses'
          ? `(${match} OR jsonb_array_length(COALESCE(ca.data->'diagnoses', '[]'::jsonb)) > 0)`
          : match,
      );
    }
    if (query.lastMessage === 'today')
      where.push(`lm.at >= (${add(today())}::date::timestamp AT TIME ZONE ${add(region.timeZone)})`);
    if (query.lastMessage === 'week') where.push(`lm.at >= now() - interval '7 days'`);
    if (query.lastMessage === 'month') where.push(`lm.at >= now() - interval '30 days'`);
    if (query.lastMessage === 'older') where.push(`lm.at < now() - interval '30 days'`);
    if (query.lastMessage === 'never') where.push('lm.at IS NULL');
    if (query.search) {
      const term = add(`%${escapeLike(query.search)}%`);
      const phone = add(phoneLike(query.search));
      where.push(
        `(p.name ILIKE ${term} OR p.phone ILIKE ${term} OR p.phone_normalized LIKE ${phone} OR p.patient_no::text = ${add(query.search.replace(/^#/, ''))})`,
      );
    }
    const from = `
      FROM (${latest}) l
      JOIN patients p ON p.id = l.patient_id
      JOIN doctors d ON d.id = l.doctor_id
      JOIN branches b ON b.id = l.branch_id
      LEFT JOIN LATERAL (SELECT a.id, a.date, a.time_from, a.status FROM appointments a
                          WHERE a.patient_id = l.patient_id AND a.branch_id = l.branch_id AND a.deleted_at IS NULL
                            AND a.status <> 'cancelled' AND a.date > l.date
                          ORDER BY a.date, a.time_from LIMIT 1) n ON true
      LEFT JOIN LATERAL (SELECT a.date, a.visit_type FROM appointments a
                          WHERE a.patient_id = l.patient_id AND a.branch_id = l.branch_id AND a.deleted_at IS NULL
                            AND a.status = 'completed' ${doctor ? `AND a.doctor_id = ${doctor}` : ''}
                          ORDER BY a.date DESC, a.time_from DESC LIMIT 1) lv ON true
      ${
        byAppointment
          ? `LEFT JOIN LATERAL (SELECT a.id, a.date, a.time_from, a.status FROM appointments a
                          WHERE a.patient_id = l.patient_id AND ($1::uuid IS NULL OR a.branch_id = $1::uuid)
                            AND a.deleted_at IS NULL ${doctor ? `AND a.doctor_id = ${doctor}` : ''} ${inRange}
                          ORDER BY a.date DESC, a.time_from DESC LIMIT 1) ra ON true`
          : ''
      }
      LEFT JOIN staff_profiles fc ON fc.id = l.followup_changed_by
      LEFT JOIN LATERAL (${latestBasicInfo('occupation')}) o ON true
      LEFT JOIN LATERAL (${latestBasicInfo('husbandOccupation')}) h ON true
      LEFT JOIN patient_accounts acc ON acc.patient_id = l.patient_id
      LEFT JOIN LATERAL (${LAST_PATIENT_MESSAGE}) lm ON true
      LEFT JOIN LATERAL (${LATEST_FLAGS}) fl ON true
      ${clinical.length ? `LEFT JOIN LATERAL (${LATEST_CLINICAL_REMARKS}) ca ON true` : ''}
      WHERE ${where.length ? where.join(' AND ') : 'true'}`;
    const [counted] = (await AppDataSource.query(`SELECT COUNT(*)::int AS count ${from}`, params)) as {
      count: number;
    }[];
    const count = counted?.count ?? 0;
    const limit = add(query.pageSize);
    const offset = add((query.page - 1) * query.pageSize);
    const rows = (await AppDataSource.query(
      `SELECT l.id, l.prescription_no AS "prescriptionNo", l.consultation_id AS "consultationId",
              to_char(l.date, 'YYYY-MM-DD') AS date, to_char(COALESCE(lv.date, l.date), 'YYYY-MM-DD') AS "lastVisit",
              to_char(l.followup_date, 'YYYY-MM-DD') AS "followupDate",
              l.followup_changed_at AS "followupChangedAt", l.followup_changed_via AS "followupChangedVia",
              NULLIF(TRIM(CONCAT(fc.first_name, ' ', fc.last_name)), '') AS "followupChangedBy",
              p.id AS "patientId", p.patient_no AS "patientNo", p.name AS "patientName", p.phone, p.city,
              o.occupation, h.occupation AS "husbandOccupation",
              d.id AS "doctorId", d.display_name AS "doctorName",
              b.id AS "branchId", b.code AS "branchCode", b.name AS "branchName",
              n.id AS "nextId", to_char(n.date, 'YYYY-MM-DD') AS "nextDate", to_char(n.time_from, 'HH24:MI') AS "nextTime",
              n.status::text AS "nextStatus", ${appStatusSql('l.patient_id', 'acc')} AS "appStatus",
              acc.last_login_at AS "lastLoginAt", lm.at AS "lastMessageAt",
              COALESCE(fl.loyal_patient, false) AS "loyalPatient", fl.affordability,
              fl.unaffordable_item AS "unaffordableItem", fl.financial_assistance AS "financialAssistance",
              fl.category::text AS category, ${LAB_RESULTS_UPLOADED} AS "labResultsUploaded",
              ${
                byAppointment
                  ? `ra.id AS "rangeId", to_char(ra.date, 'YYYY-MM-DD') AS "rangeDate",
              to_char(ra.time_from, 'HH24:MI') AS "rangeTime", ra.status::text AS "rangeStatus"`
                  : `NULL AS "rangeId"`
              }
       ${from}
       ORDER BY ${FOLLOW_UP_SORT[query.sort] ?? FOLLOW_UP_SORT.followupDate}
       LIMIT ${limit} OFFSET ${offset}`,
      params,
    )) as Record<string, string | number | Date | null>[];
    return {
      items: rows.map((r) => ({
        prescriptionId: r.id === null ? null : String(r.id),
        prescriptionNo: r.prescriptionNo === null ? null : Number(r.prescriptionNo),
        consultationId: r.consultationId === null ? null : String(r.consultationId),
        date: String(r.date),
        lastVisit: String(r.lastVisit),
        followupDate: r.followupDate === null ? null : String(r.followupDate),
        followupChange:
          r.followupChangedVia && r.followupChangedAt
            ? {
                via: r.followupChangedVia as FollowupChangeSource,
                at: new Date(r.followupChangedAt).toISOString(),
                by: r.followupChangedBy === null ? null : String(r.followupChangedBy),
              }
            : null,
        patient: {
          id: String(r.patientId),
          patientNo: Number(r.patientNo),
          name: String(r.patientName),
          phone: String(r.phone),
          city: r.city === null ? null : String(r.city),
          occupation: r.occupation === null ? null : String(r.occupation),
          husbandOccupation: r.husbandOccupation === null ? null : String(r.husbandOccupation),
          app: {
            status: String(r.appStatus) as AppAccess['status'],
            lastLoginAt: r.lastLoginAt ? new Date(r.lastLoginAt).toISOString() : null,
          },
          flags: {
            loyalPatient: Boolean(r.loyalPatient),
            affordability: (r.affordability ?? null) as Affordability | null,
            unaffordableItem: (r.unaffordableItem ?? null) as UnaffordableItem | null,
            financialAssistance: (r.financialAssistance ?? null) as FinancialAssistance | null,
            category: (r.category ?? null) as StoredConsultationCategory | null,
          },
          lastMessageAt: r.lastMessageAt ? new Date(r.lastMessageAt).toISOString() : null,
        },
        labResultsUploaded: Boolean(r.labResultsUploaded),
        followUpDone: r.nextStatus === 'completed',
        doctor: { id: String(r.doctorId), name: String(r.doctorName) },
        branch: { id: String(r.branchId), code: String(r.branchCode), name: String(r.branchName) },
        rangeAppointment: r.rangeId
          ? {
              id: String(r.rangeId),
              date: String(r.rangeDate),
              timeFrom: String(r.rangeTime),
              status: String(r.rangeStatus),
            }
          : null,
        nextAppointment: r.nextId
          ? {
              id: String(r.nextId),
              date: String(r.nextDate),
              timeFrom: String(r.nextTime),
              status: String(r.nextStatus),
            }
          : null,
      })),
      meta: pageMeta(query, count),
    };
  },

  async list(viewer: Viewer, query: PrescriptionListQuery) {
    const qb = scoped(viewer).leftJoinAndSelect('rx.items', 'item', 'item.deletedAt IS NULL');
    if (query.patientId) qb.andWhere('rx.patientId = :patientId', { patientId: query.patientId });
    if (query.patientNo) qb.andWhere('patient.patientNo = :patientNo', { patientNo: query.patientNo });
    if (query.doctorId) qb.andWhere('rx.doctorId = :doctorId', { doctorId: query.doctorId });
    if (query.consultationId) qb.andWhere('rx.consultationId = :cid', { cid: query.consultationId });
    if (query.templateVersion) qb.andWhere('rx.templateVersion = :tv', { tv: query.templateVersion });
    if (query.from) qb.andWhere('rx.date >= :from', { from: query.from });
    if (query.to) qb.andWhere('rx.date <= :to', { to: query.to });
    if (query.search) {
      qb.andWhere(
        `(CONCAT('PRE#', rx.prescriptionNo) ILIKE :term OR patient.name ILIKE :term OR patient.phone ILIKE :term OR patient.phoneNormalized LIKE :phone)`,
        {
          term: `%${escapeLike(query.search)}%`,
          phone: phoneLike(query.search),
        },
      );
    }
    const { items: rows, meta } = await paginate(
      qb,
      { ...query, search: undefined },
      { sortMap: { date: 'rx.date', createdAt: 'rx.createdAt', prescriptionNo: 'rx.prescriptionNo' } },
    );
    return { items: rows.map(toPrescriptionDto), meta };
  },

  async listAllBranches(query: PrescriptionListQuery) {
    const qb = AppDataSource.getRepository(Prescription)
      .createQueryBuilder('rx')
      .leftJoinAndSelect('rx.patient', 'patient')
      .leftJoinAndSelect('rx.doctor', 'doctor')
      .leftJoinAndSelect('rx.items', 'item', 'item.deletedAt IS NULL')
      .leftJoinAndMapOne('rx.branch', Branch, 'branch', 'branch.id = rx.branch_id')
      .leftJoinAndMapOne(...FOLLOWUP_CHANGER)
      .where('rx.deleted_at IS NULL');
    if (query.branchId) qb.andWhere('rx.branch_id = :branchId', { branchId: query.branchId });
    if (query.patientId) qb.andWhere('rx.patientId = :patientId', { patientId: query.patientId });
    if (query.patientNo) qb.andWhere('patient.patientNo = :patientNo', { patientNo: query.patientNo });
    if (query.doctorId) qb.andWhere('rx.doctorId = :doctorId', { doctorId: query.doctorId });
    if (query.templateVersion) qb.andWhere('rx.templateVersion = :tv', { tv: query.templateVersion });
    if (query.from) qb.andWhere('rx.date >= :from', { from: query.from });
    if (query.to) qb.andWhere('rx.date <= :to', { to: query.to });
    if (query.search) {
      qb.andWhere(
        `(CONCAT('PRE#', rx.prescriptionNo) ILIKE :term OR patient.name ILIKE :term OR patient.phone ILIKE :term OR patient.phoneNormalized LIKE :phone)`,
        { term: `%${escapeLike(query.search)}%`, phone: phoneLike(query.search) },
      );
    }
    const { items: rows, meta } = await paginate(
      qb,
      { ...query, search: undefined },
      { sortMap: { date: 'rx.date', createdAt: 'rx.createdAt', prescriptionNo: 'rx.prescriptionNo' } },
    );
    return {
      items: rows.map((rx) => {
        const branch = (rx as Prescription & { branch?: Branch }).branch;
        return {
          ...toPrescriptionDto(rx),
          branch: branch ? { id: branch.id, code: branch.code, name: branch.name } : null,
        };
      }),
      meta,
    };
  },

  async get(viewer: Viewer, id: string) {
    return toPrescriptionDto(await getPrescription(viewer, id));
  },

  async create(actor: Actor, viewer: Viewer, input: CreatePrescriptionInput) {
    return withTransaction(async (em) => {
      const { patientId, doctorId, visitDate } = await resolveParties(viewer, input, em);
      assertFollowupAfter(input.date ?? visitDate ?? today(), input.followupDate);
      const rx = await prescriptions.create(
        viewer.branchId,
        actor.userId,
        {
          patientId,
          doctorId,
          consultationId: input.consultationId ?? null,
          date: input.date ?? visitDate ?? today(),
          diagnosis: input.diagnosis,
          notes: input.notes,
          planTreatment: input.planTreatment ?? null,
          followupDate: input.followupDate,
          templateVersion: 'current',
        },
        em,
      );
      await insertItems(em, actor, viewer.branchId, rx.id, catalogLockedItems(input.items, []));
      const dto = toPrescriptionDto(await getPrescription(viewer, rx.id, em));
      await auditService.record(
        {
          actor,
          branchId: viewer.branchId,
          action: 'create',
          entity: 'prescription',
          entityId: rx.id,
          after: dto,
        },
        em,
      );
      return dto;
    });
  },

  async update(
    actor: Actor,
    viewer: Viewer,
    id: string,
    input: UpdatePrescriptionInput,
    via: FollowupChangeSource = 'dashboard',
  ) {
    return withTransaction(async (em) => {
      const rx = await getPrescription(viewer, id, em);
      const before = toPrescriptionDto(rx);
      const { items: newItems, ...fields } = input;
      if (fields.date || fields.followupDate) {
        assertFollowupAfter(fields.date ?? rx.date, fields.followupDate ?? rx.followupDate);
      }
      if (newItems) {
        const saved = (rx.items ?? []).map((i) => ({
          catalogItemId: i.catalogItemId ?? undefined,
          dose: i.dose,
          instructions: i.instructions,
        }));
        for (const old of rx.items ?? []) await items.softDelete(old, actor.userId, em);
        await insertItems(em, actor, viewer.branchId, id, catalogLockedItems(newItems, saved));
      }
      const followupMoved = fields.followupDate !== undefined && fields.followupDate !== rx.followupDate;
      Object.assign(rx, fields, { updatedBy: actor.userId });
      if (followupMoved) {
        Object.assign(rx, {
          followupChangedAt: new Date(),
          followupChangedBy: actor.userId,
          followupChangedVia: via,
        });
      }
      delete (rx as LoadedPrescription).followupChanger;
      delete rx.items;
      delete rx.patient;
      delete rx.doctor;
      await prescriptions.save(rx, em);
      const after = toPrescriptionDto(await getPrescription(viewer, id, em));
      await auditService.record(
        {
          actor,
          branchId: viewer.branchId,
          action: 'update',
          entity: 'prescription',
          entityId: id,
          before,
          after,
        },
        em,
      );
      return after;
    });
  },

  async remove(actor: Actor, viewer: Viewer, id: string) {
    await withTransaction(async (em) => {
      const rx = await getPrescription(viewer, id, em);
      const before = toPrescriptionDto(rx);
      for (const item of rx.items ?? []) await items.softDelete(item, actor.userId, em);
      await prescriptions.softDelete(rx, actor.userId, em);
      await auditService.record(
        { actor, branchId: viewer.branchId, action: 'delete', entity: 'prescription', entityId: id, before },
        em,
      );
    });
  },

  async print(branchId: string, id: string) {
    const rx = await getPrescriptionById(id);
    if (rx.branchId !== branchId && !(await patientVisitedBranch(rx.patientId, branchId)))
      throw AppError.notFound('Prescription');
    return buildPrintResponse(rx);
  },

  async printAllBranches(id: string) {
    return buildPrintResponse(await getPrescriptionById(id));
  },

  async timeline(branchId: string | null, patientId: string, doctorId: string | null) {
    const where = {
      patientId,
      ...(branchId ? { branchId } : {}),
      ...(doctorId ? { doctorId } : {}),
    };
    const rows = await repo(Prescription).find({
      where,
      relations: { doctor: true, items: true },
      order: { date: 'DESC' },
    });
    return rows.map(toPrescriptionDto);
  },
};
