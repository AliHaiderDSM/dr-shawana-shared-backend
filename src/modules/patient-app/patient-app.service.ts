import { patientAuth } from './patient-auth';
import { AppDataSource } from '../../database/data-source';
import { repo } from '../../database/transaction';
import { AppError } from '../../lib/errors';
import { sendExpoPush } from '../../lib/push';
import { BUCKETS, createSignedUrl } from '../../lib/storage';
import { today } from '../../lib/validation';
import { medicalRecordsService } from '../clinical-records/clinical-records.service';
import { companyService } from '../company/company.service';
import { MedicalRecordFile } from '../medical-records/medical-record-file.entity';
import { Patient } from '../patients/patient.entity';
import { Prescription } from '../prescriptions/prescription.entity';
import { auditService } from '../audit/audit.service';
import { educationalResourcesService } from '../educational-resources/educational-resources.service';
import { patientRequestsService } from './patient-requests.service';
import { targetVisit } from './patient-intake.service';
import { planHowToUse } from '../treatment-plans/treatment-plans.service';
import { postPatientNotice } from '../chat/chat.service';

interface AppointmentRow {
  id: string;
  appointmentNo: number;
  repeatNo: number | null;
  date: string;
  timeFrom: string;
  timeTo: string;
  mode: string;
  visitType: string;
  status: string;
  doctorName: string | null;
  doctorDetails: string | null;
  branchName: string;
  branchCity: string;
  branchAddress: string | null;
  branchPhone: string | null;
  consultationId: string | null;
}

const APPOINTMENT_SELECT = `
  SELECT a.id, a.appointment_no AS "appointmentNo", a.repeat_no AS "repeatNo", a.date::text AS date, a.time_from::text AS "timeFrom",
         a.time_to::text AS "timeTo", a.mode, a.visit_type AS "visitType", a.status,
         d.display_name AS "doctorName", d.details AS "doctorDetails",
         b.name AS "branchName", b.city AS "branchCity", b.address AS "branchAddress", b.phone AS "branchPhone",
         c.id AS "consultationId"
    FROM appointments a
    JOIN branches b ON b.id = a.branch_id
    LEFT JOIN doctors d ON d.id = a.doctor_id
    LEFT JOIN consultations c ON c.appointment_id = a.id AND c.deleted_at IS NULL
   WHERE a.deleted_at IS NULL AND a.patient_id = $1`;

function isUpcoming(row: { date: string; status: string }) {
  return row.status === 'booked' && row.date >= today();
}

function toAppointment(row: AppointmentRow) {
  return {
    id: row.id,
    appointmentNo: row.appointmentNo,
    repeatNo: row.repeatNo,
    date: row.date,
    timeFrom: row.timeFrom.slice(0, 5),
    timeTo: row.timeTo.slice(0, 5),
    mode: row.mode,
    visitType: row.visitType,
    status: row.status,
    upcoming: isUpcoming(row),
    doctor: row.doctorName ? { name: row.doctorName, details: row.doctorDetails } : null,
    branch: {
      name: row.branchName,
      city: row.branchCity,
      address: row.branchAddress,
      phone: row.branchPhone,
    },
  };
}

async function appointmentRows(patientId: string) {
  return (await AppDataSource.query(`${APPOINTMENT_SELECT} ORDER BY a.date DESC, a.time_from DESC`, [
    patientId,
  ])) as AppointmentRow[];
}

async function prescriptionRows(patientId: string) {
  return repo(Prescription)
    .createQueryBuilder('rx')
    .leftJoinAndSelect('rx.doctor', 'doctor')
    .leftJoinAndSelect('rx.items', 'items')
    .where('rx.patientId = :patientId', { patientId })
    .orderBy('rx.date', 'DESC')
    .addOrderBy('rx.createdAt', 'DESC')
    .getMany();
}

async function appointmentIdsByConsultation(consultationIds: string[]) {
  if (consultationIds.length === 0) return new Map<string, string>();
  const rows = (await AppDataSource.query(
    `SELECT id, appointment_id AS "appointmentId" FROM consultations WHERE id = ANY($1::uuid[])`,
    [consultationIds],
  )) as { id: string; appointmentId: string }[];
  return new Map(rows.map((r) => [r.id, r.appointmentId]));
}

function toPrescriptionSummary(rx: Prescription, appointmentId: string | null) {
  return {
    id: rx.id,
    prescriptionNo: rx.prescriptionNo,
    date: rx.date,
    doctor: rx.doctor?.displayName ?? null,
    diagnosis: rx.diagnosis,
    followupDate: rx.followupDate,
    itemCount: rx.items?.length ?? 0,
    appointmentId,
  };
}

function toPrescriptionDetail(rx: Prescription, appointmentId: string | null) {
  return {
    ...toPrescriptionSummary(rx, appointmentId),
    planTreatment: rx.planTreatment,
    notes: rx.notes,
    items: [...(rx.items ?? [])]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((i) => ({
        id: i.id,
        category: i.category,
        groupName: i.groupName,
        name: i.name,
        dose: i.dose,
        instructions: i.instructions,
        optional: i.optional,
      })),
  };
}

async function uploadDoctor(patientId: string, appointmentId: string | null) {
  const [row] = (await AppDataSource.query(
    `SELECT a.doctor_id AS "doctorId"
       FROM appointments a
       JOIN doctors d ON d.id = a.doctor_id AND d.deleted_at IS NULL
      WHERE a.patient_id = $1 AND a.deleted_at IS NULL
      ORDER BY (a.id = $2::uuid) DESC NULLS LAST, (a.status = 'cancelled'), a.date DESC, a.time_from DESC
      LIMIT 1`,
    [patientId, appointmentId],
  )) as { doctorId: string }[];
  return row?.doctorId ?? null;
}

async function notifyDoctorOfUpload(patientId: string, doctorId: string, type: 'medical_record' | 'imaging') {
  const [who] = (await AppDataSource.query(`SELECT name FROM patients WHERE id = $1`, [patientId])) as {
    name: string;
  }[];
  const tokens = (await AppDataSource.query(
    `SELECT DISTINCT t.token
       FROM staff_push_tokens t
       JOIN doctors d ON d.staff_id = t.staff_id AND d.deleted_at IS NULL
       JOIN staff_profiles sp ON sp.id = t.staff_id AND sp.status = 'active' AND sp.deleted_at IS NULL
      WHERE d.id = $1`,
    [doctorId],
  )) as { token: string }[];
  if (tokens.length === 0) return;
  const gone = await sendExpoPush(
    tokens.map((t) => t.token),
    {
      title: who?.name ?? 'Patient',
      body: type === 'imaging' ? 'Uploaded new imaging/scans.' : 'Uploaded new medical records.',
      data: { type: 'doctor_patient_record', patientId },
    },
  );
  if (gone.length)
    await AppDataSource.query(`DELETE FROM staff_push_tokens WHERE token = ANY($1::text[])`, [gone]);
}

async function documents(patientId: string) {
  const records = await medicalRecordsService.timeline(null, patientId);
  return records.map((r) => ({
    id: r.id,
    type: r.type,
    date: r.date,
    title: r.note,
    appointmentId: r.appointmentId,
    uploadedByPatient: r.uploadedByPatient,
    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
    files: r.files.map((f) => ({
      id: f.id,
      name: f.originalName,
      contentType: f.contentType,
      sizeBytes: f.sizeBytes,
    })),
  }));
}

export const patientAppService = {
  async me(patientId: string) {
    const patient = await repo(Patient).findOne({ where: { id: patientId } });
    if (!patient) throw AppError.unauthorized();
    const company = await companyService.get();
    return {
      id: patient.id,
      name: patient.name,
      phone: patient.phone,
      age: patient.age,
      dateOfBirth: patient.dateOfBirth,
      city: patient.city,
      country: patient.country,
      hasPassword: await patientAuth.hasPassword(patient.id),
      weightKg: patient.weightKg === null ? null : Number(patient.weightKg),
      heightCm: patient.heightCm === null ? null : Number(patient.heightCm),
      clinic: company ? { name: company.name, phone: company.phone, address: company.address } : null,
    };
  },

  async updateMe(
    patientId: string,
    input: {
      name?: string;
      city?: string;
      country?: string | null;
      age?: number | null;
      dateOfBirth?: string | null;
      weightKg?: number | null;
      heightCm?: number | null;
    },
  ) {
    const patients = repo(Patient);
    const patient = await patients.findOne({ where: { id: patientId } });
    if (!patient) throw AppError.unauthorized();
    const before = {
      name: patient.name,
      city: patient.city,
      country: patient.country,
      age: patient.age,
      dateOfBirth: patient.dateOfBirth,
      weightKg: patient.weightKg,
      heightCm: patient.heightCm,
    };
    const changes = Object.fromEntries(
      Object.entries(input)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [
          k,
          typeof v === 'number' && (k === 'weightKg' || k === 'heightCm') ? v.toFixed(1) : v,
        ]),
    );
    await patients.update({ id: patientId }, { ...changes, appUpdatedAt: new Date() });
    await auditService.record({
      actor: null,
      branchId: patient.createdInBranchId,
      action: 'update_from_app',
      entity: 'patient',
      entityId: patientId,
      before,
      after: changes,
    });
    return this.me(patientId);
  },

  async overview(patientId: string) {
    const [me, appointments, prescriptions, requests, resources] = await Promise.all([
      this.me(patientId),
      appointmentRows(patientId),
      prescriptionRows(patientId),
      patientRequestsService.listForPatient(patientId),
      educationalResourcesService.forPatient(patientId),
    ]);
    const upcoming = appointments
      .filter(isUpcoming)
      .sort((a, b) => `${a.date} ${a.timeFrom}`.localeCompare(`${b.date} ${b.timeFrom}`));
    const past = appointments.filter((a) => !isUpcoming(a));
    const latest = prescriptions[0];
    const links = await appointmentIdsByConsultation(latest?.consultationId ? [latest.consultationId] : []);
    return {
      patient: { name: me.name },
      nextAppointment: upcoming[0] ? toAppointment(upcoming[0]) : null,
      upcomingCount: upcoming.length,
      latestPrescription: latest
        ? toPrescriptionSummary(
            latest,
            latest.consultationId ? (links.get(latest.consultationId) ?? null) : null,
          )
        : null,
      recentVisits: past.slice(0, 3).map(toAppointment),
      openRequests: requests.filter((r) => ['submitted', 'in_review', 'in_progress'].includes(r.status))
        .length,
      counts: {
        appointments: appointments.length,
        prescriptions: prescriptions.length,
      },
      resources,
    };
  },

  async appointments(patientId: string) {
    return (await appointmentRows(patientId)).map(toAppointment);
  },

  async appointment(patientId: string, id: string) {
    const [row] = (await AppDataSource.query(`${APPOINTMENT_SELECT} AND a.id = $2`, [
      patientId,
      id,
    ])) as AppointmentRow[];
    if (!row) throw AppError.notFound('Appointment');
    const rx = row.consultationId
      ? await repo(Prescription).find({
          where: { patientId, consultationId: row.consultationId },
          relations: { doctor: true, items: true },
          order: { date: 'DESC' },
        })
      : [];
    const docs = (await documents(patientId)).filter((d) => d.appointmentId === id);
    return {
      ...toAppointment(row),
      prescriptions: rx.map((p) => toPrescriptionSummary(p, id)),
      documents: docs,
    };
  },

  async prescriptions(patientId: string) {
    const rows = await prescriptionRows(patientId);
    const links = await appointmentIdsByConsultation(
      rows.map((r) => r.consultationId).filter((v): v is string => Boolean(v)),
    );
    return rows.map((rx) =>
      toPrescriptionSummary(rx, rx.consultationId ? (links.get(rx.consultationId) ?? null) : null),
    );
  },

  async treatmentPlans(patientId: string) {
    const rows = (await AppDataSource.query(
      `SELECT t.id, t.date::text AS date, t.plan, t.items, d.display_name AS doctor, b.name AS branch,
              t.created_at AS "createdAt", t.updated_at AS "updatedAt"
         FROM treatment_plans t
         LEFT JOIN doctors d ON d.id = t.doctor_id
         LEFT JOIN branches b ON b.id = t.branch_id
        WHERE t.patient_id = $1 AND t.deleted_at IS NULL
        ORDER BY t.date DESC, t.created_at DESC`,
      [patientId],
    )) as {
      id: string;
      date: string;
      plan: string | null;
      items: {
        catalogItemId: string;
        kind: string;
        category: string;
        name: string;
        dose: string | null;
        groupName: string;
      }[];
      doctor: string | null;
      branch: string | null;
      createdAt: Date;
      updatedAt: Date;
    }[];
    const howToUse = await planHowToUse(rows.flatMap((r) => r.items));
    return rows.map((r) => ({
      id: r.id,
      date: r.date,
      plan: r.plan,
      doctor: r.doctor,
      branch: r.branch,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
      medicines: r.items
        .filter((i) => i.kind === 'medicine')
        .map((i) => ({
          name: i.name,
          dose: i.dose,
          groupName: i.groupName,
          category: i.category,
          instructions: howToUse.get(i.catalogItemId) ?? null,
        })),
      bloodWork: r.items
        .filter((i) => i.kind === 'blood_work')
        .map((i) => ({ name: i.name, groupName: i.groupName })),
      imaging: r.items
        .filter((i) => i.kind === 'imaging')
        .map((i) => ({ name: i.name, groupName: i.groupName })),
    }));
  },

  async prescription(patientId: string, id: string) {
    const rx = await repo(Prescription).findOne({
      where: { id, patientId },
      relations: { doctor: true, items: true },
    });
    if (!rx) throw AppError.notFound('Prescription');
    const links = await appointmentIdsByConsultation(rx.consultationId ? [rx.consultationId] : []);
    return toPrescriptionDetail(rx, rx.consultationId ? (links.get(rx.consultationId) ?? null) : null);
  },

  async history(patientId: string) {
    const [appointments, prescriptions, docs] = await Promise.all([
      appointmentRows(patientId),
      prescriptionRows(patientId),
      documents(patientId),
    ]);
    const links = await appointmentIdsByConsultation(
      prescriptions.map((r) => r.consultationId).filter((v): v is string => Boolean(v)),
    );
    return appointments
      .filter((a) => !isUpcoming(a))
      .map((a) => ({
        ...toAppointment(a),
        prescriptions: prescriptions
          .filter((rx) => rx.consultationId && links.get(rx.consultationId) === a.id)
          .map((rx) => ({ id: rx.id, prescriptionNo: rx.prescriptionNo, diagnosis: rx.diagnosis })),
        documentCount: docs
          .filter((d) => d.appointmentId === a.id)
          .reduce((sum, d) => sum + d.files.length, 0),
      }));
  },

  documents,

  async uploadDocuments(
    patientId: string,
    title: string | null,
    files: Express.Multer.File[],
    type: 'medical_record' | 'imaging' = 'medical_record',
  ) {
    if (files.length === 0) throw AppError.badRequest('Choose at least one file');
    const visit = await targetVisit(patientId);
    const branchId = visit?.branchId ?? (await patientRequestsService.homeBranchOf(patientId));
    const record = await medicalRecordsService.createFromPatient(
      branchId,
      patientId,
      title,
      files,
      type,
      visit?.id ?? null,
    );
    const doctorId = await uploadDoctor(patientId, visit?.id ?? null);
    if (doctorId) {
      await notifyDoctorOfUpload(patientId, doctorId, type).catch(() => undefined);
      await postPatientNotice(
        patientId,
        doctorId,
        type === 'imaging' ? 'Uploaded new imaging/scans.' : 'Uploaded new medical records.',
      ).catch(() => undefined);
    }
    return (await documents(patientId)).find((d) => d.id === record.id) ?? null;
  },

  async removeDocument(patientId: string, id: string) {
    await medicalRecordsService.removeFromPatient(patientId, id);
  },

  async removeDocumentFile(patientId: string, fileId: string) {
    await medicalRecordsService.removeFileFromPatient(patientId, fileId);
  },

  async documentUrl(patientId: string, fileId: string) {
    const file = await repo(MedicalRecordFile)
      .createQueryBuilder('f')
      .innerJoinAndSelect('f.medicalRecord', 'mr')
      .where('f.id = :fileId', { fileId })
      .andWhere('mr.patientId = :patientId', { patientId })
      .getOne();
    if (!file) throw AppError.notFound('Document');
    return createSignedUrl(BUCKETS.medicalRecords, file.filePath, 120);
  },
};
