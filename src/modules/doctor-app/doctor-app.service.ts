import { AppDataSource } from '../../database/data-source';
import { planHowToUse } from '../treatment-plans/treatment-plans.service';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { sendExpoPush } from '../../lib/push';
import { DOCTOR_UNREAD_TOTAL, postPlanMessage, VISIBLE_TO_DOCTOR } from '../chat/chat.service';
import { BUCKETS, createSignedUrl } from '../../lib/storage';
import { today } from '../../lib/validation';
import { authService } from '../auth/auth.service';
import {
  BLOOD_TEST_UNIT_PAIRS,
  BLOOD_TEST_UNITS,
  bloodValueInBothUnits,
} from '../clinical-records/blood-test-units';
import { BLOOD_TESTS } from '../clinical-records/blood-work-result.entity';
import { medicalRecordsService } from '../clinical-records/clinical-records.service';
import { consultationsService } from '../consultations/consultations.service';
import { visitingPost } from '../doctors/doctor-visits';
import { doctorsService } from '../doctors/doctors.service';
import { appointmentTagsService } from '../appointment-tags/appointment-tags.service';
import { patientIntakeService } from '../patient-app/patient-intake.service';
import { prescriptionsService } from '../prescriptions/prescriptions.service';
import { auditService } from '../audit/audit.service';
import {
  PLAN_CATEGORIES,
  planKindOf,
  TreatmentPlan,
  type TreatmentPlanItem,
} from '../treatment-plans/treatment-plan.entity';
import { repo, withTransaction } from '../../database/transaction';
import { phoneLike } from '../patients/phone';

interface DoctorRow {
  id: string;
  name: string;
  details: string | null;
  branchId: string;
  branchName: string;
}

export const EDUCATIONAL_RESOURCE_KEYS = [
  'glpDietPlan',
  'generalDietPlan',
  'liverDetox',
  'skinCareRoutine',
  'hairCareRoutine',
  'pcos',
] as const;

export type EducationalResourceInput = Partial<
  Record<(typeof EDUCATIONAL_RESOURCE_KEYS)[number], 'yes' | 'no' | null>
>;

async function doctorOf(staffId: string) {
  const [row] = (await AppDataSource.query(
    `SELECT d.id, d.display_name AS name, d.details, d.branch_id AS "branchId", b.name AS "branchName"
       FROM doctors d JOIN branches b ON b.id = d.branch_id
      WHERE d.staff_id = $1 AND d.deleted_at IS NULL`,
    [staffId],
  )) as DoctorRow[];
  if (!row) throw AppError.forbidden('No doctor profile is linked to your account');
  return row;
}

async function doctorAtWork(staffId: string) {
  const doctor = await doctorOf(staffId);
  const post = await visitingPost(staffId);
  return { ...doctor, branchId: post?.branchId ?? doctor.branchId };
}

export interface TreatmentPlanInput {
  plan: string | null;
  catalogItemIds: string[];
}

function planText(plan: string | null, items: TreatmentPlanItem[]) {
  const text = plan?.trim() ?? '';
  const written = Boolean(text.replace(/<[^>]*>/g, '').trim());
  if (!written && items.length === 0) {
    throw AppError.badRequest('Write the plan of treatment or tick a medicine, blood test or imaging');
  }
  return written ? text : null;
}

async function planItems(branchId: string, ids: string[]): Promise<TreatmentPlanItem[]> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return [];
  const rows = (await AppDataSource.query(
    `SELECT id, category::text AS category, group_name AS "groupName", name, default_dose AS dose
       FROM prescription_items_catalog
      WHERE branch_id = $1 AND id = ANY($2::uuid[]) AND deleted_at IS NULL AND is_active
        AND category::text = ANY($3::text[])`,
    [branchId, unique, [...PLAN_CATEGORIES]],
  )) as { id: string; category: string; groupName: string; name: string; dose: string | null }[];
  if (rows.length !== unique.length) {
    throw AppError.badRequest('A medicine, blood test or imaging is not offered in this branch');
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  return unique.map((id) => {
    const row = byId.get(id)!;
    return {
      catalogItemId: row.id,
      kind: planKindOf(row.category),
      category: row.category,
      groupName: row.groupName,
      name: row.name,
      dose: row.dose,
    };
  });
}

type PlanPart = 'plan' | 'medicines' | 'blood_work' | 'imaging';

const idsOf = (items: TreatmentPlanItem[], kind: TreatmentPlanItem['kind']) =>
  items
    .filter((i) => i.kind === kind)
    .map((i) => i.catalogItemId)
    .sort()
    .join(',');

function changedParts(
  before: { plan: string | null; items: TreatmentPlanItem[] } | null,
  after: { plan: string | null; items: TreatmentPlanItem[] },
): PlanPart[] {
  const parts: PlanPart[] = [];
  if ((before?.plan ?? null) !== after.plan && (before?.plan || after.plan)) parts.push('plan');
  if (idsOf(before?.items ?? [], 'medicine') !== idsOf(after.items, 'medicine')) parts.push('medicines');
  if (idsOf(before?.items ?? [], 'blood_work') !== idsOf(after.items, 'blood_work')) parts.push('blood_work');
  if (idsOf(before?.items ?? [], 'imaging') !== idsOf(after.items, 'imaging')) parts.push('imaging');
  return parts;
}

const ADDED: Record<PlanPart, string> = {
  plan: 'Added a new plan of treatment for you.',
  medicines: 'Added medicines to your plan.',
  blood_work: 'Added blood tests to your plan.',
  imaging: 'Added imaging to your plan.',
};

const UPDATED: Record<PlanPart, string> = {
  plan: 'Updated your plan of treatment.',
  medicines: 'Updated your medicines.',
  blood_work: 'Updated your blood tests.',
  imaging: 'Updated your imaging.',
};

function planMessage(created: boolean, parts: PlanPart[]) {
  const [only] = parts;
  if (parts.length === 1 && only) return (created ? ADDED : UPDATED)[only];
  return created ? ADDED.plan : UPDATED.plan;
}

type PlanState = { plan: string | null; items: TreatmentPlanItem[] };

const namesOf = (items: TreatmentPlanItem[], kind: TreatmentPlanItem['kind']) =>
  items.filter((i) => i.kind === kind).map((i) => i.name);

const plainText = (html: string | null) =>
  (html ?? '')
    .replace(/<\/(p|li|h\d)>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

const shorten = (text: string, max = 160) =>
  text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;

function itemLines(label: string, before: string[], after: string[], created: boolean) {
  if (created) return after.length ? [`${label}: ${after.join(', ')}`] : [];
  const added = after.filter((name) => !before.includes(name));
  const removed = before.filter((name) => !after.includes(name));
  return [
    ...(added.length ? [`${label} added: ${added.join(', ')}`] : []),
    ...(removed.length ? [`${label} removed: ${removed.join(', ')}`] : []),
  ];
}

function planDetails(before: PlanState | null, after: PlanState, parts: PlanPart[]) {
  const created = before === null;
  const lines: string[] = [];
  if (parts.includes('plan')) {
    const text = shorten(plainText(after.plan));
    lines.push(text ? `Plan of treatment: ${text}` : 'Plan of treatment removed');
  }
  if (parts.includes('medicines')) {
    lines.push(
      ...itemLines(
        'Medicines',
        namesOf(before?.items ?? [], 'medicine'),
        namesOf(after.items, 'medicine'),
        created,
      ),
    );
  }
  if (parts.includes('blood_work')) {
    lines.push(
      ...itemLines(
        'Blood tests',
        namesOf(before?.items ?? [], 'blood_work'),
        namesOf(after.items, 'blood_work'),
        created,
      ),
    );
  }
  if (parts.includes('imaging')) {
    lines.push(
      ...itemLines(
        'Imaging',
        namesOf(before?.items ?? [], 'imaging'),
        namesOf(after.items, 'imaging'),
        created,
      ),
    );
  }
  return lines;
}

async function notifyPlan(
  patientId: string,
  doctor: { id: string; name: string },
  staffId: string,
  planId: string,
  body: string,
  details: string[],
) {
  await postPlanMessage(patientId, doctor.id, staffId, planId, [body, ...details].join('\n'));
  const doctorName = doctor.name;
  const tokens = (await AppDataSource.query(`SELECT token FROM patient_push_tokens WHERE patient_id = $1`, [
    patientId,
  ])) as { token: string }[];
  const gone = await sendExpoPush(
    tokens.map((t) => t.token),
    { title: doctorName, body, data: { type: 'treatment_plan', planId } },
  );
  if (gone.length) {
    await AppDataSource.query(`DELETE FROM patient_push_tokens WHERE token = ANY($1::text[])`, [gone]);
  }
}

async function assertOwnPatient(doctorId: string, patientId: string) {
  const [row] = (await AppDataSource.query(
    `SELECT 1 FROM patients p
      WHERE p.id = $2 AND p.deleted_at IS NULL
        AND (EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id = p.id AND a.doctor_id = $1 AND a.deleted_at IS NULL)
          OR EXISTS (SELECT 1 FROM chat_conversations c WHERE c.patient_id = p.id AND c.doctor_id = $1))`,
    [doctorId, patientId],
  )) as unknown[];
  if (!row) throw AppError.notFound('Patient');
}

export interface DoctorProfileInput {
  displayName?: string;
  details?: string | null;
  phone?: string | null;
  firstName?: string;
  lastName?: string;
}

interface BloodRow {
  test: string;
  date: string;
  value: string;
  unit: string;
  qualifier: string | null;
}

function bloodWork(rows: BloodRow[]) {
  const dates = [...new Set(rows.map((r) => r.date))].sort();
  const tests = BLOOD_TESTS.filter((test) => rows.some((r) => r.test === test)).map((test) => {
    const mine = rows.filter((r) => r.test === test);
    return {
      test,
      unit: mine[mine.length - 1]?.unit ?? BLOOD_TEST_UNITS[test],
      usUnit: BLOOD_TEST_UNIT_PAIRS[test].us,
      internationalUnit: BLOOD_TEST_UNIT_PAIRS[test].international,
      points: [
        ...new Map(
          mine.map(
            (r) =>
              [
                r.date,
                {
                  date: r.date,
                  value: Number(r.value),
                  unit: r.unit,
                  qualifier: r.qualifier,
                  ...bloodValueInBothUnits(test, r.value, r.unit),
                },
              ] as const,
          ),
        ).values(),
      ],
    };
  });
  return { dates, tests };
}

const APPOINTMENT_PAGE = 30;
const MONTH_LIMIT = 500;

const iso = (value: Date | string | null) =>
  value === null ? null : value instanceof Date ? value.toISOString() : String(value);

export const doctorAppService = {
  async home(staffId: string) {
    const doctor = await doctorOf(staffId);
    const on = today();
    const [counts] = (await AppDataSource.query(
      `SELECT
         (SELECT COUNT(DISTINCT patient_id)::int FROM appointments WHERE doctor_id = $1 AND deleted_at IS NULL) AS patients,
         (SELECT COUNT(*)::int FROM appointments WHERE doctor_id = $1 AND deleted_at IS NULL) AS appointments,
         (SELECT COUNT(*)::int FROM appointments WHERE doctor_id = $1 AND deleted_at IS NULL AND date = $2::date
            AND status <> 'cancelled') AS today,
         (SELECT COUNT(*)::int FROM appointments WHERE doctor_id = $1 AND deleted_at IS NULL AND date = $2::date
            AND status = 'completed') AS "completedToday",
         (SELECT COUNT(*)::int FROM appointments WHERE doctor_id = $1 AND deleted_at IS NULL AND date > $2::date
            AND status = 'booked') AS upcoming,
         (SELECT ${DOCTOR_UNREAD_TOTAL} FROM chat_conversations c WHERE c.doctor_id = $1) AS unread`,
      [doctor.id, on],
    )) as {
      patients: number;
      appointments: number;
      today: number;
      completedToday: number;
      upcoming: number;
      unread: number;
    }[];
    const schedule = (await AppDataSource.query(
      `SELECT a.id, a.appointment_no AS "appointmentNo", a.repeat_no AS "repeatNo", a.date::text AS date, a.time_from::text AS "timeFrom",
              a.time_to::text AS "timeTo", a.status, a.visit_type AS "visitType", a.mode,
              p.id AS "patientId", p.name AS "patientName", p.phone AS "patientPhone", b.name AS "branchName"
         FROM appointments a
         JOIN patients p ON p.id = a.patient_id AND p.deleted_at IS NULL
         JOIN branches b ON b.id = a.branch_id
        WHERE a.doctor_id = $1 AND a.deleted_at IS NULL AND a.date = $2::date AND a.status <> 'cancelled'
        ORDER BY a.time_from
        LIMIT 100`,
      [doctor.id, on],
    )) as {
      id: string;
      appointmentNo: number;
      repeatNo: number | null;
      date: string;
      timeFrom: string;
      timeTo: string;
      status: string;
      visitType: string;
      mode: string;
      patientId: string;
      patientName: string;
      patientPhone: string;
      branchName: string;
    }[];
    const chats = (await AppDataSource.query(
      `SELECT c.id, p.id AS "patientId", p.name AS "patientName", c.last_message_preview AS "lastMessage",
              COALESCE(c.last_message_sender = 'doctor', false) AS "lastMessageMine",
              c.last_message_at AS "lastMessageAt", c.doctor_unread AS unread
         FROM chat_conversations c JOIN patients p ON p.id = c.patient_id AND p.deleted_at IS NULL
        WHERE c.doctor_id = $1 AND c.last_message_at IS NOT NULL AND ${VISIBLE_TO_DOCTOR}
          AND c.doctor_archived_at IS NULL
        ORDER BY c.doctor_pinned_at DESC NULLS LAST, c.last_message_at DESC
        LIMIT 5`,
      [doctor.id],
    )) as {
      id: string;
      patientId: string;
      patientName: string;
      lastMessage: string | null;
      lastMessageMine: boolean;
      lastMessageAt: Date;
      unread: number;
    }[];
    return {
      doctor: { id: doctor.id, name: doctor.name, details: doctor.details, branch: doctor.branchName },
      counts: counts!,
      schedule: schedule.map((a) => ({
        id: a.id,
        appointmentNo: a.appointmentNo,
        repeatNo: a.repeatNo,
        date: a.date,
        timeFrom: a.timeFrom.slice(0, 5),
        timeTo: a.timeTo.slice(0, 5),
        status: a.status,
        visitType: a.visitType,
        mode: a.mode,
        branch: a.branchName,
        patient: { id: a.patientId, name: a.patientName, phone: a.patientPhone },
      })),
      chats: chats.map((c) => ({
        conversationId: c.id,
        patient: { id: c.patientId, name: c.patientName },
        lastMessage: c.lastMessage,
        lastMessageMine: c.lastMessageMine,
        lastMessageAt: iso(c.lastMessageAt),
        unread: Number(c.unread),
      })),
    };
  },

  async appointments(staffId: string, when: 'upcoming' | 'past', page: number, month?: string) {
    const doctor = await doctorOf(staffId);
    const size = month ? MONTH_LIMIT : APPOINTMENT_PAGE;
    const upcoming = when === 'upcoming';
    const range = month
      ? "a.date >= $2::date AND a.date < ($2::date + INTERVAL '1 month')"
      : upcoming
        ? 'a.date >= $2::date'
        : 'a.date < $2::date';
    const order = month || upcoming ? 'ASC' : 'DESC';
    const rows = (await AppDataSource.query(
      `SELECT a.id, a.appointment_no AS "appointmentNo", a.repeat_no AS "repeatNo", a.date::text AS date, a.time_from::text AS "timeFrom",
              a.time_to::text AS "timeTo", a.status, a.visit_type AS "visitType", a.mode, a.issues,
              p.id AS "patientId", p.name AS "patientName", p.phone AS "patientPhone", b.name AS "branchName"
         FROM appointments a
         JOIN patients p ON p.id = a.patient_id AND p.deleted_at IS NULL
         JOIN branches b ON b.id = a.branch_id
        WHERE a.doctor_id = $1 AND a.deleted_at IS NULL
          AND ${range}
        ORDER BY a.date ${order}, a.time_from ${order}
        LIMIT $3 OFFSET $4`,
      [doctor.id, month ? `${month}-01` : today(), size + 1, month ? 0 : (page - 1) * size],
    )) as {
      id: string;
      appointmentNo: number;
      repeatNo: number | null;
      date: string;
      timeFrom: string;
      timeTo: string;
      status: string;
      visitType: string;
      mode: string;
      issues: string | null;
      patientId: string;
      patientName: string;
      patientPhone: string;
      branchName: string;
    }[];
    return {
      items: rows.slice(0, size).map((a) => ({
        id: a.id,
        appointmentNo: a.appointmentNo,
        repeatNo: a.repeatNo,
        date: a.date,
        timeFrom: a.timeFrom.slice(0, 5),
        timeTo: a.timeTo.slice(0, 5),
        status: a.status,
        visitType: a.visitType,
        mode: a.mode,
        issues: a.issues,
        branch: a.branchName,
        patient: { id: a.patientId, name: a.patientName, phone: a.patientPhone },
      })),
      page,
      hasMore: rows.length > size,
    };
  },

  async patients(staffId: string, search?: string, patientNo?: number) {
    const doctor = await doctorOf(staffId);
    const term = search?.trim();
    const params: unknown[] = [doctor.id, today(), doctor.branchId, staffId];
    let filter = '';
    if (term) {
      params.push(`%${term.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
      params.push(phoneLike(term));
      filter += `AND (p.name ILIKE $${params.length - 1} OR p.phone ILIKE $${params.length - 1} OR p.phone_normalized LIKE $${params.length}) `;
    }
    if (patientNo) {
      params.push(patientNo);
      filter += `AND p.patient_no = $${params.length} `;
    }
    const rows = (await AppDataSource.query(
      `SELECT p.id, p.patient_no AS "patientNo", p.name, p.phone, p.city, p.age,
              MAX(a.date) FILTER (WHERE a.date <= $2::date AND a.status <> 'cancelled')::text AS "lastVisit",
              MIN(a.date) FILTER (WHERE a.date >= $2::date AND a.status = 'booked')::text AS "nextVisit",
              COUNT(a.id) FILTER (WHERE a.status <> 'cancelled')::int AS visits,
              c.id AS "conversationId", COALESCE(c.doctor_unread, 0)::int AS unread,
              c.doctor_pinned_at AS "pinnedAt", COALESCE(c.doctor_archived_at IS NOT NULL, false) AS archived,
              COALESCE(c.doctor_marked_unread AND c.doctor_unread = 0, false) AS "markedUnread",
              CASE WHEN ${VISIBLE_TO_DOCTOR} THEN c.last_message_preview END AS "lastMessage",
              COALESCE(${VISIBLE_TO_DOCTOR} AND c.last_message_sender = 'doctor', false) AS "lastMessageMine",
              CASE WHEN ${VISIBLE_TO_DOCTOR} THEN c.last_message_at END AS "lastMessageAt",
              COALESCE(
                (SELECT array_agg(t.color ORDER BY t.name)
                   FROM appointment_tag_links l
                   JOIN appointment_tags t ON t.id = l.tag_id
                  WHERE l.patient_id = p.id AND t.branch_id = $3 AND t.created_by = $4 AND t.deleted_at IS NULL),
                '{}'
              ) AS "tagColors",
              COALESCE(
                (SELECT json_agg(json_build_object('name', t.name, 'color', t.color) ORDER BY t.name)
                   FROM appointment_tag_links l
                   JOIN appointment_tags t ON t.id = l.tag_id
                  WHERE l.patient_id = p.id AND t.branch_id = $3 AND t.created_by = $4 AND t.deleted_at IS NULL),
                '[]'
              ) AS tags
         FROM patients p
         LEFT JOIN appointments a ON a.patient_id = p.id AND a.doctor_id = $1 AND a.deleted_at IS NULL
         LEFT JOIN chat_conversations c ON c.patient_id = p.id AND c.doctor_id = $1
        WHERE p.deleted_at IS NULL AND (a.id IS NOT NULL OR c.id IS NOT NULL) ${filter}
        GROUP BY p.id, c.id
        ORDER BY COALESCE(c.doctor_unread, 0) > 0 DESC,
                 CASE WHEN ${VISIBLE_TO_DOCTOR} THEN c.last_message_at END DESC NULLS LAST,
                 MAX(a.date) DESC NULLS LAST
        LIMIT 300`,
      params,
    )) as {
      id: string;
      patientNo: number;
      name: string;
      phone: string;
      city: string;
      age: number | null;
      lastVisit: string | null;
      nextVisit: string | null;
      visits: number;
      conversationId: string | null;
      unread: number;
      pinnedAt: Date | null;
      archived: boolean;
      markedUnread: boolean;
      lastMessage: string | null;
      lastMessageMine: boolean;
      lastMessageAt: Date | null;
      tagColors: string[];
      tags: { name: string; color: string }[];
    }[];
    return rows.map((r) => ({
      ...r,
      pinnedAt: iso(r.pinnedAt),
      lastMessageAt: iso(r.lastMessageAt),
      tagColors: r.tagColors ?? [],
      tags: r.tags ?? [],
    }));
  },

  async openChat(staffId: string, patientId: string) {
    const doctor = await doctorOf(staffId);
    await assertOwnPatient(doctor.id, patientId);
    const [row] = (await AppDataSource.query(
      `INSERT INTO chat_conversations (patient_id, doctor_id) VALUES ($1, $2)
       ON CONFLICT (patient_id, doctor_id) DO UPDATE SET updated_at = chat_conversations.updated_at
       RETURNING id`,
      [patientId, doctor.id],
    )) as { id: string }[];
    return { conversationId: row!.id };
  },

  async patientMedicines(staffId: string, patientId: string) {
    const doctor = await doctorOf(staffId);
    await assertOwnPatient(doctor.id, patientId);
    return patientIntakeService.medicines(patientId);
  },

  async patientFile(staffId: string, patientId: string) {
    const doctor = await doctorOf(staffId);
    await assertOwnPatient(doctor.id, patientId);
    const [patient] = (await AppDataSource.query(
      `SELECT id, patient_no AS "patientNo", name, phone, age, date_of_birth::text AS "dateOfBirth", city, country,
              weight_kg::text AS "weightKg", height_cm::text AS "heightCm"
         FROM patients WHERE id = $1`,
      [patientId],
    )) as Record<string, unknown>[];
    const [appointments, prescriptions, items, remarks, records, conversation, blood, plans, eduRows] =
      await Promise.all([
        AppDataSource.query(
          `SELECT a.id, a.appointment_no AS "appointmentNo", a.repeat_no AS "repeatNo", a.date::text AS date, a.time_from::text AS "timeFrom",
                a.time_to::text AS "timeTo", a.status, a.visit_type AS "visitType", a.mode, a.issues, a.remark,
                d.display_name AS doctor, b.name AS branch, (a.doctor_id = $2) AS mine
           FROM appointments a
           JOIN branches b ON b.id = a.branch_id
           LEFT JOIN doctors d ON d.id = a.doctor_id
          WHERE a.patient_id = $1 AND a.deleted_at IS NULL
          ORDER BY a.date DESC, a.time_from DESC`,
          [patientId, doctor.id],
        ) as Promise<Record<string, unknown>[]>,
        AppDataSource.query(
          `SELECT p.id, p.prescription_no AS "prescriptionNo", p.date::text AS date, p.diagnosis,
                p.followup_date::text AS "followupDate", p.plan_treatment AS "planTreatment",
                p.followup_changed_at AS "followupChangedAt", p.followup_changed_via AS "followupChangedVia",
                NULLIF(TRIM(CONCAT(fc.first_name, ' ', fc.last_name)), '') AS "followupChangedBy",
                p.notes AS notes,
                p.consultation_id AS "consultationId", d.display_name AS doctor, b.name AS branch,
                (p.doctor_id = $2) AS editable
           FROM prescriptions p
           LEFT JOIN doctors d ON d.id = p.doctor_id
           LEFT JOIN branches b ON b.id = p.branch_id
           LEFT JOIN staff_profiles fc ON fc.id = p.followup_changed_by
          WHERE p.patient_id = $1 AND p.deleted_at IS NULL
          ORDER BY p.date DESC, p.prescription_no DESC`,
          [patientId, doctor.id],
        ) as Promise<{ id: string } & Record<string, unknown>[]>,
        AppDataSource.query(
          `SELECT i.prescription_id AS "prescriptionId", i.category, i.group_name AS "groupName", i.name, i.dose, i.instructions
           FROM prescription_items i JOIN prescriptions p ON p.id = i.prescription_id
          WHERE p.patient_id = $1 AND p.deleted_at IS NULL AND i.deleted_at IS NULL
          ORDER BY i.sort_order`,
          [patientId],
        ) as Promise<{ prescriptionId: string } & Record<string, unknown>[]>,
        AppDataSource.query(
          `SELECT c.id AS "consultationId", a.date::text AS date, a.appointment_no AS "appointmentNo", a.repeat_no AS "repeatNo",
                d.display_name AS doctor, b.name AS branch, NULLIF(TRIM(cs.data->>'plan'), '') AS remarks,
                cs.updated_at AS "updatedAt", (c.doctor_id = $2) AS editable
           FROM consultations c
           JOIN appointments a ON a.id = c.appointment_id
           LEFT JOIN doctors d ON d.id = c.doctor_id
           LEFT JOIN branches b ON b.id = c.branch_id
           LEFT JOIN consultation_sections cs ON cs.consultation_id = c.id
                 AND cs.section_key = 'clinical_assessment' AND cs.deleted_at IS NULL
          WHERE c.patient_id = $1 AND c.deleted_at IS NULL
            AND (c.doctor_id = $2 OR NULLIF(TRIM(cs.data->>'plan'), '') IS NOT NULL)
          ORDER BY a.date DESC, a.time_from DESC`,
          [patientId, doctor.id],
        ) as Promise<Record<string, unknown>[]>,
        medicalRecordsService.timeline(null, patientId),
        AppDataSource.query(`SELECT id FROM chat_conversations WHERE patient_id = $1 AND doctor_id = $2`, [
          patientId,
          doctor.id,
        ]) as Promise<{ id: string }[]>,
        AppDataSource.query(
          `SELECT test, test_date::text AS date, value::text AS value, unit, qualifier FROM blood_work_results
          WHERE patient_id = $1 AND deleted_at IS NULL
          ORDER BY test_date, created_at`,
          [patientId],
        ) as Promise<BloodRow[]>,
        AppDataSource.query(
          `SELECT t.id, t.date::text AS date, t.plan, t.items, t.created_at AS "createdAt",
                d.display_name AS doctor, b.name AS branch, (t.doctor_id = $2) AS editable
           FROM treatment_plans t
           LEFT JOIN doctors d ON d.id = t.doctor_id
           LEFT JOIN branches b ON b.id = t.branch_id
          WHERE t.patient_id = $1 AND t.deleted_at IS NULL
          ORDER BY t.date DESC, t.created_at DESC`,
          [patientId, doctor.id],
        ) as Promise<Record<string, unknown>[]>,
        AppDataSource.query(
          `SELECT c.id AS "consultationId", a.date::text AS date, a.appointment_no AS "appointmentNo",
                a.repeat_no AS "repeatNo", cs.data AS data
           FROM consultations c
           JOIN appointments a ON a.id = c.appointment_id
           LEFT JOIN consultation_sections cs ON cs.consultation_id = c.id
                 AND cs.section_key = 'plans' AND cs.deleted_at IS NULL
          WHERE c.patient_id = $1 AND c.doctor_id = $2 AND c.deleted_at IS NULL
          ORDER BY a.date DESC, a.time_from DESC
          LIMIT 1`,
          [patientId, doctor.id],
        ) as Promise<
          { consultationId: string; data: Record<string, unknown> | null }[] & Record<string, unknown>[]
        >,
      ]);
    const planHowTo = await planHowToUse(plans.flatMap((t) => t.items as TreatmentPlanItem[]));
    const branchIds = [...new Set(records.map((r) => r.branchId))];
    const branchNames = new Map(
      (
        (await AppDataSource.query(`SELECT id, name FROM branches WHERE id = ANY($1::uuid[])`, [
          branchIds,
        ])) as { id: string; name: string }[]
      ).map((b) => [b.id, b.name]),
    );
    const creatorIds = [
      ...new Set(records.map((r) => r.createdBy).filter((id): id is string => Boolean(id))),
    ];
    const creators = new Map(
      (creatorIds.length
        ? ((await AppDataSource.query(
            `SELECT id, TRIM(CONCAT(first_name, ' ', last_name)) AS name, role FROM staff_profiles WHERE id = ANY($1::uuid[])`,
            [creatorIds],
          )) as { id: string; name: string; role: string }[])
        : []
      ).map((s) => [s.id, s] as const),
    );
    const uploadedBy = (r: (typeof records)[number]) => {
      if (r.uploadedByPatient) return { by: 'patient' as const, name: null };
      const creator = r.createdBy ? creators.get(r.createdBy) : undefined;
      if (creator?.role === 'doctor') return { by: 'doctor' as const, name: creator.name || null };
      return { by: 'clinic' as const, name: creator?.name || null };
    };
    return {
      patient,
      conversationId: conversation[0]?.id ?? null,
      appointments: appointments.map((a) => ({
        ...a,
        timeFrom: String(a.timeFrom).slice(0, 5),
        timeTo: String(a.timeTo).slice(0, 5),
        mine: a.mine === true,
      })),
      prescriptions: (prescriptions as unknown as Record<string, unknown>[]).map(
        ({ followupChangedAt, followupChangedVia, followupChangedBy, ...p }) => ({
          ...p,
          followupChange:
            followupChangedVia && followupChangedAt
              ? { via: followupChangedVia, at: iso(followupChangedAt as Date), by: followupChangedBy ?? null }
              : null,
          editable: p.editable === true,
          items: (items as unknown as Record<string, unknown>[])
            .filter((i) => i.prescriptionId === p.id)
            .map(({ prescriptionId: _id, ...i }) => i),
        }),
      ),
      plans: plans.map((t) => ({
        ...t,
        items: (t.items as TreatmentPlanItem[]).map((i) => ({
          ...i,
          instructions: planHowTo.get(i.catalogItemId) ?? null,
        })),
        createdAt: iso(t.createdAt as Date | null),
        editable: t.editable === true,
      })),
      remarks: remarks.map((r) => ({
        ...r,
        updatedAt: iso(r.updatedAt as Date | null),
        editable: r.editable === true,
      })),
      records: records.map((r) => ({
        id: r.id,
        type: r.type,
        date: r.date,
        note: r.note,
        uploadedByPatient: r.uploadedByPatient,
        uploadedBy: uploadedBy(r),
        branch: branchNames.get(r.branchId) ?? null,
        createdAt: iso(r.createdAt),
        files: r.files.map((f) => ({ id: f.id, name: f.originalName, contentType: f.contentType })),
      })),
      bloodWork: bloodWork(blood),
      educationalResources: eduRows[0]
        ? {
            consultationId: eduRows[0].consultationId,
            date: eduRows[0].date as string,
            appointmentNo: eduRows[0].appointmentNo as number,
            repeatNo: eduRows[0].repeatNo as number | null,
            values: Object.fromEntries(
              EDUCATIONAL_RESOURCE_KEYS.map((key) => [key, (eduRows[0]?.data?.[key] as string) ?? null]),
            ),
          }
        : null,
    };
  },

  async profile(staffId: string) {
    const doctor = await doctorOf(staffId);
    const [row] = (await AppDataSource.query(
      `SELECT d.phone, s.first_name AS "firstName", s.last_name AS "lastName", s.email, s.username,
              s.phone AS "loginPhone"
         FROM doctors d JOIN staff_profiles s ON s.id = d.staff_id
        WHERE d.id = $1`,
      [doctor.id],
    )) as {
      phone: string | null;
      firstName: string;
      lastName: string;
      email: string;
      username: string;
      loginPhone: string | null;
    }[];
    return {
      id: doctor.id,
      displayName: doctor.name,
      details: doctor.details,
      branch: doctor.branchName,
      phone: row?.loginPhone ?? row?.phone ?? null,
      firstName: row?.firstName ?? '',
      lastName: row?.lastName ?? '',
      email: row?.email ?? '',
      username: row?.username ?? '',
    };
  },

  async updateProfile(actor: Actor, staffId: string, input: DoctorProfileInput) {
    const doctor = await doctorOf(staffId);
    const { displayName, details, phone, firstName, lastName } = input;
    const forDoctor = Object.fromEntries(
      Object.entries({ displayName, details, phone }).filter(([, v]) => v !== undefined),
    );
    const forStaff = Object.fromEntries(
      Object.entries({ firstName, lastName, phone }).filter(([, v]) => v !== undefined),
    );
    if (Object.keys(forDoctor).length)
      await doctorsService.update(actor, doctor.branchId, doctor.id, forDoctor);
    if (Object.keys(forStaff).length) await authService.updateOwnProfile(actor, forStaff);
    return this.profile(staffId);
  },

  async fileUrl(staffId: string, patientId: string, fileId: string) {
    const doctor = await doctorOf(staffId);
    await assertOwnPatient(doctor.id, patientId);
    const [file] = (await AppDataSource.query(
      `SELECT f.file_path AS path FROM medical_record_files f
         JOIN medical_records r ON r.id = f.medical_record_id AND r.deleted_at IS NULL
        WHERE f.id = $1 AND r.patient_id = $2 AND f.deleted_at IS NULL`,
      [fileId, patientId],
    )) as { path: string }[];
    if (!file) throw AppError.notFound('File');
    return createSignedUrl(BUCKETS.medicalRecords, file.path, 600);
  },

  async saveRemarks(actor: Actor, staffId: string, consultationId: string, remarks: string | null) {
    const doctor = await doctorOf(staffId);
    const [consultation] = (await AppDataSource.query(
      `SELECT c.branch_id AS "branchId", cs.data FROM consultations c
         LEFT JOIN consultation_sections cs ON cs.consultation_id = c.id
               AND cs.section_key = 'clinical_assessment' AND cs.deleted_at IS NULL
        WHERE c.id = $1 AND c.doctor_id = $2 AND c.deleted_at IS NULL`,
      [consultationId, doctor.id],
    )) as { branchId: string; data: Record<string, unknown> | null }[];
    if (!consultation) throw AppError.notFound('Consultation');
    await consultationsService.saveSection(
      actor,
      { branchId: consultation.branchId, doctorId: doctor.id },
      consultationId,
      'clinical_assessment',
      { ...(consultation.data ?? {}), plan: remarks },
    );
    return { consultationId, remarks };
  },

  async saveEducationalResources(
    actor: Actor,
    staffId: string,
    consultationId: string,
    values: EducationalResourceInput,
  ) {
    const doctor = await doctorOf(staffId);
    const [consultation] = (await AppDataSource.query(
      `SELECT c.branch_id AS "branchId", cs.data FROM consultations c
         LEFT JOIN consultation_sections cs ON cs.consultation_id = c.id
               AND cs.section_key = 'plans' AND cs.deleted_at IS NULL
        WHERE c.id = $1 AND c.doctor_id = $2 AND c.deleted_at IS NULL`,
      [consultationId, doctor.id],
    )) as { branchId: string; data: Record<string, unknown> | null }[];
    if (!consultation) throw AppError.notFound('Consultation');
    const merged = { ...(consultation.data ?? {}) };
    for (const key of EDUCATIONAL_RESOURCE_KEYS) {
      if (key in values) merged[key] = values[key] ?? null;
    }
    await consultationsService.saveSection(
      actor,
      { branchId: consultation.branchId, doctorId: doctor.id },
      consultationId,
      'plans',
      merged,
    );
    return {
      consultationId,
      values: Object.fromEntries(
        EDUCATIONAL_RESOURCE_KEYS.map((key) => [key, (merged[key] as string) ?? null]),
      ),
    };
  },

  async savePlan(actor: Actor, staffId: string, prescriptionId: string, planTreatment: string | null) {
    const doctor = await doctorOf(staffId);
    const [prescription] = (await AppDataSource.query(
      `SELECT branch_id AS "branchId" FROM prescriptions
        WHERE id = $1 AND doctor_id = $2 AND deleted_at IS NULL`,
      [prescriptionId, doctor.id],
    )) as { branchId: string }[];
    if (!prescription) throw AppError.notFound('Prescription');
    const plan = planTreatment?.trim() ? planTreatment.trim() : null;
    await prescriptionsService.update(
      actor,
      { branchId: prescription.branchId, doctorId: doctor.id },
      prescriptionId,
      { planTreatment: plan },
    );
    return { prescriptionId, planTreatment: plan };
  },

  async saveFollowUp(actor: Actor, staffId: string, prescriptionId: string, followupDate: string) {
    const doctor = await doctorOf(staffId);
    const [prescription] = (await AppDataSource.query(
      `SELECT branch_id AS "branchId" FROM prescriptions
        WHERE id = $1 AND doctor_id = $2 AND deleted_at IS NULL`,
      [prescriptionId, doctor.id],
    )) as { branchId: string }[];
    if (!prescription) throw AppError.notFound('Prescription');
    const saved = await prescriptionsService.update(
      actor,
      { branchId: prescription.branchId, doctorId: doctor.id },
      prescriptionId,
      { followupDate },
      'app',
    );
    return { prescriptionId, followupDate: saved.followupDate, followupChange: saved.followupChange };
  },

  async planOptions(staffId: string) {
    const doctor = await doctorAtWork(staffId);
    const rows = (await AppDataSource.query(
      `SELECT id, category, group_name AS "groupName", name, default_dose AS dose
         FROM prescription_items_catalog
        WHERE branch_id = $1 AND deleted_at IS NULL AND is_active
          AND category::text = ANY($2::text[])
        ORDER BY category, sort_order, name`,
      [doctor.branchId, [...PLAN_CATEGORIES]],
    )) as { id: string; category: string; groupName: string; name: string; dose: string | null }[];
    const of = (kind: string) => rows.filter((r) => planKindOf(r.category) === kind);
    return { medicines: of('medicine'), bloodWork: of('blood_work'), imaging: of('imaging') };
  },

  async addPlan(actor: Actor, staffId: string, patientId: string, input: TreatmentPlanInput) {
    const doctor = await doctorAtWork(staffId);
    await assertOwnPatient(doctor.id, patientId);
    const result = await withTransaction(async (em) => {
      const items = await planItems(doctor.branchId, input.catalogItemIds);
      const plans = repo(TreatmentPlan, em);
      const saved = await plans.save(
        plans.create({
          branchId: doctor.branchId,
          patientId,
          doctorId: doctor.id,
          date: today(),
          plan: planText(input.plan, items),
          items,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        }),
      );
      await auditService.record(
        {
          actor,
          branchId: doctor.branchId,
          action: 'create',
          entity: 'treatment_plan',
          entityId: saved.id,
          after: { patientId, plan: saved.plan, items: saved.items.map((i) => i.name) },
        },
        em,
      );
      return { id: saved.id, date: saved.date, plan: saved.plan, items: saved.items };
    });
    const parts = changedParts(null, result);
    await notifyPlan(
      patientId,
      doctor,
      staffId,
      result.id,
      planMessage(true, parts),
      planDetails(null, result, parts),
    );
    return result;
  },

  async updatePlan(actor: Actor, staffId: string, planId: string, input: TreatmentPlanInput) {
    const doctor = await doctorOf(staffId);
    let previous: { plan: string | null; items: TreatmentPlanItem[] } | null = null;
    const result = await withTransaction(async (em) => {
      const plans = repo(TreatmentPlan, em);
      const existing = await plans.findOneBy({ id: planId, doctorId: doctor.id });
      if (!existing) throw AppError.notFound('Plan of treatment');
      previous = { plan: existing.plan, items: existing.items };
      const before = { plan: existing.plan, items: existing.items.map((i) => i.name) };
      const items = await planItems(existing.branchId, input.catalogItemIds);
      existing.plan = planText(input.plan, items);
      existing.items = items;
      existing.updatedBy = actor.userId;
      await plans.save(existing);
      await auditService.record(
        {
          actor,
          branchId: existing.branchId,
          action: 'update',
          entity: 'treatment_plan',
          entityId: existing.id,
          before,
          after: { plan: existing.plan, items: items.map((i) => i.name) },
        },
        em,
      );
      return {
        id: existing.id,
        date: existing.date,
        plan: existing.plan,
        items,
        patientId: existing.patientId,
      };
    });
    const parts = changedParts(previous, result);
    if (parts.length)
      await notifyPlan(
        result.patientId,
        doctor,
        staffId,
        result.id,
        planMessage(false, parts),
        planDetails(previous, result, parts),
      );
    const { patientId: _patientId, ...saved } = result;
    return saved;
  },

  async savePushToken(staffId: string, token: string, platform: string | null) {
    await doctorOf(staffId);
    await AppDataSource.query(
      `INSERT INTO staff_push_tokens (staff_id, token, platform) VALUES ($1, $2, $3)
       ON CONFLICT (token) DO UPDATE SET staff_id = EXCLUDED.staff_id, platform = EXCLUDED.platform, updated_at = now()`,
      [staffId, token, platform],
    );
  },

  async removePushToken(staffId: string, token: string) {
    await AppDataSource.query(`DELETE FROM staff_push_tokens WHERE staff_id = $1 AND token = $2`, [
      staffId,
      token,
    ]);
  },

  async tags(staffId: string) {
    const doctor = await doctorOf(staffId);
    const rows = (await AppDataSource.query(
      `SELECT t.id, t.name, t.color, COUNT(l.id)::int AS "patientCount"
         FROM appointment_tags t
         LEFT JOIN appointment_tag_links l ON l.tag_id = t.id
        WHERE t.branch_id = $1 AND t.created_by = $2 AND t.deleted_at IS NULL
        GROUP BY t.id
        ORDER BY t.name ASC`,
      [doctor.branchId, staffId],
    )) as { id: string; name: string; color: string; patientCount: number }[];
    return rows.map((r) => ({ ...r, patientCount: Number(r.patientCount) }));
  },

  async tagPatients(staffId: string, tagId: string) {
    const doctor = await doctorOf(staffId);
    const [tag] = (await AppDataSource.query(
      `SELECT id, name, color FROM appointment_tags WHERE id = $1 AND branch_id = $2 AND created_by = $3 AND deleted_at IS NULL`,
      [tagId, doctor.branchId, staffId],
    )) as { id: string; name: string; color: string }[];
    if (!tag) throw AppError.notFound('Tag');
    const patients = (await AppDataSource.query(
      `SELECT p.id, p.patient_no AS "patientNo", p.name, p.phone, p.city, p.age,
              COUNT(a.id)::int AS visits,
              MAX(a.date)::text AS "lastVisit"
         FROM appointment_tag_links l
         JOIN patients p ON p.id = l.patient_id
         LEFT JOIN appointments a ON a.patient_id = p.id AND a.branch_id = $2 AND a.deleted_at IS NULL
        WHERE l.tag_id = $1
        GROUP BY p.id
        ORDER BY p.name ASC`,
      [tagId, doctor.branchId],
    )) as { visits: number }[];
    return {
      id: tag.id,
      name: tag.name,
      color: tag.color,
      patientCount: patients.length,
      patients: patients.map((p) => ({ ...p, visits: Number(p.visits) })),
    };
  },

  async patientTags(staffId: string, patientId: string) {
    const doctor = await doctorOf(staffId);
    await assertOwnPatient(doctor.id, patientId);
    return appointmentTagsService.list(doctor.branchId, staffId, patientId);
  },

  async addPatientTag(
    actor: Actor,
    staffId: string,
    patientId: string,
    input: { tagId?: string; name?: string; color?: string },
  ) {
    const doctor = await doctorOf(staffId);
    await assertOwnPatient(doctor.id, patientId);
    return appointmentTagsService.assign(actor, doctor.branchId, { ...input, patientId });
  },

  async removePatientTag(staffId: string, patientId: string, tagId: string) {
    const doctor = await doctorOf(staffId);
    await assertOwnPatient(doctor.id, patientId);
    await appointmentTagsService.unlink(doctor.branchId, tagId, patientId, staffId);
  },

  async updateTag(actor: Actor, staffId: string, tagId: string, input: { name?: string; color?: string }) {
    const doctor = await doctorOf(staffId);
    return appointmentTagsService.update(actor, doctor.branchId, tagId, input);
  },
};
