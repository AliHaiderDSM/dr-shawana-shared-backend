import { branchFolder } from '../../lib/branch-folder';
import { Decimal, toMoney } from '../../database/transformers';
import {
  appointmentRefundsService,
  refundedOf,
  refundsFor,
  toRefundDto,
} from './appointment-refunds.service';
import { AppDataSource } from '../../database/data-source';
import { type EntityManager } from 'typeorm';
import { branchScopedRepository } from '../../database/branch-scoped.repository';
import { withTransaction } from '../../database/transaction';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { uploadMany, withUploads, type UploadedFile } from '../../lib/file-uploads';
import { withoutInternals } from '../../lib/http';
import { applyListQuery, escapeLike, pageMeta } from '../../lib/pagination';
import { BUCKETS, createSignedUrl } from '../../lib/storage';
import { auditService } from '../audit/audit.service';
import { accountSheetsRepository } from '../accounts/accounts.repository';
import { medicalRecordsService, uploadMedicalFiles } from '../clinical-records/clinical-records.service';
import { discountRequestsService } from '../discount-requests/discount-requests.service';
import { doctorsService, type Viewer } from '../doctors/doctors.service';
import { MedicalRecordFile } from '../medical-records/medical-record-file.entity';
import { MedicalRecord } from '../medical-records/medical-record.entity';
import { patientsService } from '../patients/patients.service';
import { AppointmentAttachment } from './appointment-attachment.entity';
import { appointments, appointmentsWithParties, getAppointmentRecord } from './appointment-access';
import {
  appointmentPaymentsService,
  assertProofIndexes,
  insertPayments,
  paymentsFor,
  paymentTotals,
  toPaymentDto,
  uploadProofs,
} from './appointment-payments.service';
import { Appointment } from './appointment.entity';
import { Branch } from '../branches/branch.entity';
import { type AppointmentPayment } from './appointment-payment.entity';
import {
  type AppointmentListQuery,
  type AppointmentStatusInput,
  type AppointmentSummaryQuery,
  type CalendarQuery,
  type CreateAppointmentInput,
  type UpdateAppointmentInput,
} from './appointments.schemas';
import { phoneLike } from '../patients/phone';

export interface AppointmentFiles {
  medicalRecordFiles?: Express.Multer.File[];
  paymentProofs?: Express.Multer.File[];
}

const attachments = branchScopedRepository(AppointmentAttachment, 'att');
const medicalRecords = branchScopedRepository(MedicalRecord, 'mr');
const medicalFiles = branchScopedRepository(MedicalRecordFile, 'mrf');

const toFileDto = (f: AppointmentAttachment | MedicalRecordFile) => ({
  id: f.id,
  originalName: f.originalName,
  contentType: f.contentType,
  sizeBytes: f.sizeBytes,
  createdAt: f.createdAt,
});

function balanceOf(
  fee: Decimal | string | null | undefined,
  discount: Decimal | string | null | undefined,
  paid: AppointmentPayment[],
) {
  const gross = new Decimal(fee ?? 0);
  const discountAmount = Decimal.min(new Decimal(discount ?? 0), gross);
  const total = gross.minus(discountAmount);
  const received = paid.reduce((sum, p) => sum.plus(p.amount), new Decimal(0));
  const remaining = Decimal.max(total.minus(received), 0);
  const status = received.isZero()
    ? total.isZero()
      ? 'paid'
      : 'unpaid'
    : remaining.isZero()
      ? 'paid'
      : 'partial';
  return {
    fee: toMoney(gross),
    discountAmount: toMoney(discountAmount),
    netFee: toMoney(total),
    remainingAmount: toMoney(remaining),
    paymentStatus: status as 'paid' | 'partial' | 'unpaid',
  };
}

const ENTRY_NAME_SQL = `COALESCE(NULLIF(trim((SELECT sp.first_name || ' ' || sp.last_name FROM staff_profiles sp WHERE sp.id = a.created_by)), ''), a.entered_by_name)`;
const SAME_PERSON: Record<string, string> = {
  'amna rafiq': 'amna rafique',
  ayesha: 'ayesha malik',
};
const RAW_ENTRY_KEY_SQL = `trim(regexp_replace(lower(${ENTRY_NAME_SQL}), '[^a-z0-9]+', ' ', 'g'))`;
const ENTRY_KEY_SQL = `CASE ${RAW_ENTRY_KEY_SQL} ${Object.entries(SAME_PERSON)
  .map(([alias, key]) => `WHEN '${alias}' THEN '${key}'`)
  .join(' ')} ELSE ${RAW_ENTRY_KEY_SQL} END`;
const rawEntryKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const entryKey = (name: string) => SAME_PERSON[rawEntryKey(name)] ?? rawEntryKey(name);

interface EntryName {
  name: string;
  staff: boolean;
  count: number;
}

const entryRank = (entry: EntryName) => [
  entry.staff ? 1 : 0,
  rawEntryKey(entry.name) === entryKey(entry.name) ? 1 : 0,
  entry.count,
];

function outranks(candidate: EntryName, current: EntryName | undefined) {
  if (!current) return true;
  const [a, b] = [entryRank(candidate), entryRank(current)];
  const at = a.findIndex((value, i) => value !== b[i]);
  return at !== -1 && a[at]! > b[at]!;
}

function toAppointmentDto(a: Appointment, paid: AppointmentPayment[] = []) {
  const { patient, doctor, payments: _payments, ...rest } = withoutInternals(a);
  return {
    ...rest,
    patient: patient
      ? {
          id: patient.id,
          patientNo: patient.patientNo,
          name: patient.name,
          phone: patient.phone,
          city: patient.city,
          bhrtStatus: patient.bhrtStatus,
        }
      : null,
    doctor: doctor ? { id: doctor.id, name: doctor.displayName } : null,
    ...paymentTotals(paid),
    ...balanceOf(a.fee, a.discountAmount, paid),
    discountPercent: new Decimal(a.discountPercent ?? 0).toFixed(2),
  };
}

function autoDiscountOf(fee: Decimal | string, received: Decimal) {
  const gross = new Decimal(fee);
  if (received.lte(0) || gross.lte(0)) return { amount: new Decimal(0), percent: new Decimal(0) };
  const amount = toMoney(Decimal.max(gross.minus(received), 0));
  return { amount, percent: amount.times(100).div(gross).toDecimalPlaces(2) };
}

async function applyDiscount(
  em: EntityManager,
  actor: Actor,
  appointment: Appointment,
  input: { autoDiscount?: boolean; discountRequestId?: string },
) {
  const gross = new Decimal(appointment.fee ?? 0);
  const previous = new Decimal(appointment.discountAmount ?? 0);
  if (input.autoDiscount === undefined) {
    const kept = Decimal.min(new Decimal(appointment.discountAmount ?? 0), gross);
    appointment.discountAmount = toMoney(kept);
    appointment.discountPercent = gross.gt(0) ? kept.times(100).div(gross).toFixed(2) : '0.00';
  } else if (input.autoDiscount) {
    const rows = (await em.query(
      'SELECT COALESCE(SUM(amount), 0)::text AS received FROM appointment_payments WHERE appointment_id = $1 AND deleted_at IS NULL',
      [appointment.id],
    )) as { received: string }[];
    const discount = autoDiscountOf(gross, new Decimal(rows[0]?.received ?? 0));
    appointment.discountAmount = discount.amount;
    appointment.discountPercent = discount.percent.toFixed(2);
  } else {
    appointment.discountAmount = toMoney(0);
    appointment.discountPercent = '0.00';
  }
  await em.query('UPDATE appointments SET discount_amount = $2, discount_percent = $3 WHERE id = $1', [
    appointment.id,
    appointment.discountAmount.toFixed(2),
    appointment.discountPercent,
  ]);
  if (new Decimal(appointment.discountAmount).gt(0) && new Decimal(appointment.discountAmount).lte(previous))
    return;
  await discountRequestsService.consumeAppointment(em, actor, appointment.branchId, appointment.id, {
    discountAmount: new Decimal(appointment.discountAmount),
    discountPercent: appointment.discountPercent,
    discountRequestId: input.discountRequestId,
  });
}

async function loadDetail(viewer: Viewer, id: string, manager?: EntityManager) {
  const record = await appointmentsWithParties(viewer, manager).andWhere('a.id = :id', { id }).getOne();
  if (!record) throw AppError.notFound('Appointment');
  const paid = (await paymentsFor(viewer.branchId, [id], manager)).get(id) ?? [];
  const returned = (await refundsFor(viewer.branchId, [id], manager)).get(id) ?? [];
  const files = await attachments
    .query(viewer.branchId, manager)
    .andWhere('att.appointmentId = :id', { id })
    .orderBy('att.createdAt', 'ASC')
    .getMany();
  const records = await medicalRecords
    .query(viewer.branchId, manager)
    .leftJoinAndSelect('mr.files', 'file')
    .andWhere('mr.appointmentId = :id', { id })
    .orderBy('mr.createdAt', 'ASC')
    .getMany();
  const branch = await (manager ?? AppDataSource.manager)
    .getRepository(Branch)
    .findOneBy({ id: record.branchId });
  return {
    ...toAppointmentDto(record, paid),
    branch: branch
      ? {
          id: branch.id,
          name: branch.name,
          code: branch.code,
          city: branch.city,
          address: branch.address,
          phone: branch.phone,
        }
      : null,
    payments: paid.map(toPaymentDto),
    refunds: returned.map(toRefundDto),
    refundedAmount: refundedOf(returned),
    attachments: files.map(toFileDto),
    medicalRecords: records.map((r) => ({
      id: r.id,
      date: r.date,
      note: r.note,
      files: (r.files ?? []).map(toFileDto),
    })),
  };
}

async function assertNoOverlap(
  manager: EntityManager,
  branchId: string,
  slot: { doctorId: string; date: string; timeFrom: string; timeTo: string },
  excludeId?: string,
) {
  const qb = appointments
    .query(branchId, manager)
    .andWhere('a.doctorId = :doctorId', { doctorId: slot.doctorId })
    .andWhere('a.date = :date', { date: slot.date })
    .andWhere("a.status <> 'cancelled'")
    .andWhere('a.timeFrom < :timeTo', { timeTo: slot.timeTo })
    .andWhere('a.timeTo > :timeFrom', { timeFrom: slot.timeFrom })
    .orderBy('a.timeFrom', 'ASC');
  if (excludeId) qb.andWhere('a.id <> :excludeId', { excludeId });
  const clashes = await qb.getMany();
  if (clashes.length > 0) {
    throw AppError.conflict('This time is already booked for the doctor', {
      conflicts: clashes.map((c) => ({
        appointmentId: c.id,
        appointmentNo: c.appointmentNo,
        timeFrom: c.timeFrom,
        timeTo: c.timeTo,
        status: c.status,
      })),
    });
  }
}

async function repeatTarget(manager: EntityManager, branchId: string, repeatOfId: string, patientId: string) {
  const picked = await appointments
    .query(branchId, manager)
    .andWhere('a.id = :id', { id: repeatOfId })
    .getOne();
  if (!picked) throw AppError.notFound('Appointment to repeat');
  const rootId = picked.repeatOfId ?? picked.id;
  const [root] = (await manager.query(
    `SELECT id, appointment_no AS "appointmentNo", patient_id AS "patientId", status::text AS status
       FROM appointments WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
    [rootId],
  )) as { id: string; appointmentNo: number; patientId: string; status: string }[];
  if (!root) throw AppError.notFound('Appointment to repeat');
  if (root.patientId !== patientId)
    throw AppError.badRequest('A repeat visit must be for the same patient as the first appointment');
  if (root.status !== 'completed')
    throw AppError.badRequest('Only a completed appointment can get a repeat visit');
  const [counter] = (await manager.query(
    `SELECT COALESCE(MAX(repeat_no), 0) + 1 AS next FROM appointments WHERE repeat_of_id = $1`,
    [root.id],
  )) as { next: number }[];
  return {
    repeatOfId: root.id,
    appointmentNo: Number(root.appointmentNo),
    repeatNo: Number(counter?.next ?? 1),
  };
}

function assertOwnDoctor(viewer: Viewer, doctorId: string) {
  if (viewer.doctorId && viewer.doctorId !== doctorId) {
    throw AppError.forbidden('Doctors can only book their own appointments');
  }
}

async function assertTargetBranch(manager: EntityManager, branchId: string) {
  const [row] = (await manager.query(
    `SELECT id FROM branches WHERE id = $1 AND kind::text = 'branch' AND status::text = 'active' AND deleted_at IS NULL`,
    [branchId],
  )) as { id: string }[];
  if (!row) throw AppError.badRequest('The selected branch was not found or is not active');
}

async function assertSheetInBranch(
  manager: EntityManager,
  branchId: string,
  sheetId: string,
  method: 'cash' | 'online',
) {
  const sheet = await accountSheetsRepository.findById(branchId, sheetId, manager);
  if (!sheet || sheet.branchId !== branchId)
    throw AppError.badRequest('The selected account was not found in the new branch');
  if (method === 'cash' && sheet.type !== 'cash')
    throw AppError.badRequest('A cash payment goes to a cash account. Choose a cash account.');
  if (method === 'online' && sheet.type !== 'bank')
    throw AppError.badRequest('An online payment goes to a bank account. Choose a bank account.');
}

async function moveToBranch(
  manager: EntityManager,
  actor: Actor,
  appointment: Appointment,
  targetBranchId: string,
  paymentAccounts: { paymentId: string; accountSheetId: string }[] = [],
  refundAccounts: { refundId: string; accountSheetId: string }[] = [],
) {
  const paid = (await paymentsFor(appointment.branchId, [appointment.id], manager)).get(appointment.id) ?? [];
  const returned =
    (await refundsFor(appointment.branchId, [appointment.id], manager)).get(appointment.id) ?? [];
  const payMap = new Map(paymentAccounts.map((p) => [p.paymentId, p.accountSheetId]));
  const refMap = new Map(refundAccounts.map((r) => [r.refundId, r.accountSheetId]));

  for (const payment of paid) {
    const sheetId = payMap.get(payment.id);
    if (!sheetId)
      throw AppError.badRequest('Choose a new-branch account for every payment before moving the branch');
    await assertSheetInBranch(manager, targetBranchId, sheetId, payment.method);
    await manager.query(
      `UPDATE appointment_payments SET branch_id = $1, account_sheet_id = $2, updated_by = $3, updated_at = now() WHERE id = $4`,
      [targetBranchId, sheetId, actor.userId, payment.id],
    );
  }
  for (const refund of returned) {
    const sheetId = refMap.get(refund.id);
    if (!sheetId)
      throw AppError.badRequest('Choose a new-branch account for every refund before moving the branch');
    await assertSheetInBranch(manager, targetBranchId, sheetId, refund.method);
    await manager.query(
      `UPDATE appointment_refunds SET branch_id = $1, account_sheet_id = $2, updated_by = $3, updated_at = now() WHERE id = $4`,
      [targetBranchId, sheetId, actor.userId, refund.id],
    );
  }
  await manager.query(
    `UPDATE medical_records SET branch_id = $1, updated_by = $2, updated_at = now() WHERE appointment_id = $3 AND deleted_at IS NULL`,
    [targetBranchId, actor.userId, appointment.id],
  );
  await manager.query(
    `UPDATE medical_record_files SET branch_id = $1, updated_by = $2, updated_at = now()
      WHERE deleted_at IS NULL AND medical_record_id IN (SELECT id FROM medical_records WHERE appointment_id = $3)`,
    [targetBranchId, actor.userId, appointment.id],
  );
  await manager.query(
    `UPDATE appointment_attachments SET branch_id = $1, updated_by = $2, updated_at = now() WHERE appointment_id = $3 AND deleted_at IS NULL`,
    [targetBranchId, actor.userId, appointment.id],
  );
  await manager.query(
    `UPDATE consultation_sections SET branch_id = $1, updated_by = $2, updated_at = now()
      WHERE deleted_at IS NULL AND consultation_id IN (SELECT id FROM consultations WHERE appointment_id = $3)`,
    [targetBranchId, actor.userId, appointment.id],
  );
  await manager.query(
    `UPDATE prescription_items SET branch_id = $1, updated_by = $2, updated_at = now()
      WHERE deleted_at IS NULL AND prescription_id IN (
        SELECT id FROM prescriptions WHERE consultation_id IN (SELECT id FROM consultations WHERE appointment_id = $3))`,
    [targetBranchId, actor.userId, appointment.id],
  );
  await manager.query(
    `UPDATE prescriptions SET branch_id = $1, updated_by = $2, updated_at = now()
      WHERE deleted_at IS NULL AND consultation_id IN (SELECT id FROM consultations WHERE appointment_id = $3)`,
    [targetBranchId, actor.userId, appointment.id],
  );
  await manager.query(
    `UPDATE consultations SET branch_id = $1, updated_by = $2, updated_at = now()
      WHERE appointment_id = $3 AND deleted_at IS NULL`,
    [targetBranchId, actor.userId, appointment.id],
  );
}

async function saveAttachments(
  manager: EntityManager,
  actor: Actor,
  branchId: string,
  appointmentId: string,
  files: UploadedFile[],
) {
  for (const file of files) {
    await attachments.create(
      branchId,
      actor.userId,
      {
        appointmentId,
        filePath: file.path,
        originalName: file.originalName,
        contentType: file.contentType,
        sizeBytes: file.sizeBytes,
      },
      manager,
    );
  }
}

export const appointmentsService = {
  async list(viewer: Viewer, query: AppointmentListQuery) {
    const qb = appointmentsWithParties(viewer);
    if (query.deleted === 'true') qb.withDeleted().andWhere('a.deletedAt IS NOT NULL');
    if (query.doctorId) qb.andWhere('a.doctorId = :doctorId', { doctorId: query.doctorId });
    if (query.patientId) qb.andWhere('a.patientId = :patientId', { patientId: query.patientId });
    if (query.patientNo) qb.andWhere('patient.patientNo = :patientNo', { patientNo: query.patientNo });
    if (query.status) qb.andWhere('a.status = :status', { status: query.status });
    if (query.mode) qb.andWhere('a.mode = :mode', { mode: query.mode });
    if (query.visitType) qb.andWhere('a.visitType = :visitType', { visitType: query.visitType });
    if (query.createdBy) qb.andWhere('a.createdBy = :createdBy', { createdBy: query.createdBy });
    if (query.enteredBy)
      qb.andWhere(`${ENTRY_KEY_SQL} = :enteredBy`, { enteredBy: entryKey(query.enteredBy) });
    if (query.bhrtStatus) qb.andWhere('patient.bhrtStatus = :bhrt', { bhrt: query.bhrtStatus });
    if (query.from) qb.andWhere('a.date >= :from', { from: query.from });
    if (query.to) qb.andWhere('a.date <= :to', { to: query.to });
    if (query.createdOn)
      qb.andWhere("(a.createdAt AT TIME ZONE 'Asia/Karachi')::date = :createdOn", {
        createdOn: query.createdOn,
      });
    if (query.repeat === 'true') qb.andWhere('a.repeatNo IS NOT NULL');
    if (query.repeat === 'false') qb.andWhere('a.repeatNo IS NULL');
    if (query.search) {
      qb.andWhere(
        `(patient.name ILIKE :term OR patient.phone ILIKE :term OR patient.phoneNormalized LIKE :phone OR CONCAT('APP#', a.appointmentNo, CASE WHEN a.repeatNo IS NULL THEN '' ELSE CONCAT('.', a.repeatNo) END) ILIKE :term)`,
        { term: `%${escapeLike(query.search)}%`, phone: phoneLike(query.search) },
      );
    }
    applyListQuery(
      qb,
      { ...query, search: undefined },
      { sortMap: { date: 'a.date', createdAt: 'a.createdAt', appointmentNo: 'a.appointmentNo' } },
    );
    if (query.sort.endsWith('appointmentNo'))
      qb.addOrderBy(
        'a.repeatNo',
        query.sort.startsWith('-') ? 'DESC' : 'ASC',
        query.sort.startsWith('-') ? 'NULLS LAST' : 'NULLS FIRST',
      );
    if (query.sort.endsWith('date')) qb.addOrderBy('a.timeFrom', query.sort.startsWith('-') ? 'DESC' : 'ASC');
    const [items, total] = await qb.getManyAndCount();
    const meta = pageMeta(query, total);
    const paid = await paymentsFor(
      viewer.branchId,
      items.map((i) => i.id),
    );
    const creatorIds = [...new Set(items.flatMap((i) => (i.createdBy ? [i.createdBy] : [])))];
    const creators: { id: string; name: string }[] = creatorIds.length
      ? await AppDataSource.query(
          `SELECT id, trim(first_name || ' ' || last_name) AS name FROM staff_profiles WHERE id = ANY($1)`,
          [creatorIds],
        )
      : [];
    const creatorName = new Map(creators.map((c) => [c.id, c.name]));
    const deleterIds = [...new Set(items.flatMap((i) => (i.deletedBy ? [i.deletedBy] : [])))];
    const deleters: { id: string; name: string }[] = deleterIds.length
      ? await AppDataSource.query(
          `SELECT id, trim(first_name || ' ' || last_name) AS name FROM staff_profiles WHERE id = ANY($1)`,
          [deleterIds],
        )
      : [];
    const deleterName = new Map(deleters.map((d) => [d.id, d.name]));
    return {
      items: items.map((i) => ({
        ...toAppointmentDto(i, paid.get(i.id)),
        createdByName: (i.createdBy ? creatorName.get(i.createdBy) : undefined) ?? i.enteredByName ?? null,
        deletedAt: i.deletedAt ? new Date(i.deletedAt).toISOString() : null,
        deletedByName: (i.deletedBy ? deleterName.get(i.deletedBy) : undefined) ?? null,
      })),
      meta,
    };
  },

  async listAllBranches(query: AppointmentListQuery) {
    const qb = AppDataSource.getRepository(Appointment)
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.patient', 'patient')
      .leftJoinAndSelect('a.doctor', 'doctor')
      .leftJoinAndMapOne('a.branch', Branch, 'branch', 'branch.id = a.branch_id');
    if (query.deleted === 'true') qb.withDeleted().where('a.deletedAt IS NOT NULL');
    else qb.where('a.deleted_at IS NULL');
    if (query.branchId) qb.andWhere('a.branch_id = :branchId', { branchId: query.branchId });
    if (query.doctorId) qb.andWhere('a.doctorId = :doctorId', { doctorId: query.doctorId });
    if (query.patientId) qb.andWhere('a.patientId = :patientId', { patientId: query.patientId });
    if (query.patientNo) qb.andWhere('patient.patientNo = :patientNo', { patientNo: query.patientNo });
    if (query.status) qb.andWhere('a.status = :status', { status: query.status });
    if (query.mode) qb.andWhere('a.mode = :mode', { mode: query.mode });
    if (query.visitType) qb.andWhere('a.visitType = :visitType', { visitType: query.visitType });
    if (query.from) qb.andWhere('a.date >= :from', { from: query.from });
    if (query.to) qb.andWhere('a.date <= :to', { to: query.to });
    if (query.search) {
      qb.andWhere(
        `(patient.name ILIKE :term OR patient.phone ILIKE :term OR patient.phoneNormalized LIKE :phone OR CONCAT('APP#', a.appointmentNo, CASE WHEN a.repeatNo IS NULL THEN '' ELSE CONCAT('.', a.repeatNo) END) ILIKE :term)`,
        { term: `%${escapeLike(query.search)}%`, phone: phoneLike(query.search) },
      );
    }
    applyListQuery(
      qb,
      { ...query, search: undefined },
      { sortMap: { date: 'a.date', createdAt: 'a.createdAt', appointmentNo: 'a.appointmentNo' } },
    );
    if (query.sort.endsWith('date')) qb.addOrderBy('a.timeFrom', query.sort.startsWith('-') ? 'DESC' : 'ASC');
    const [items, total] = await qb.getManyAndCount();
    const meta = pageMeta(query, total);
    const creatorIds = [...new Set(items.flatMap((i) => (i.createdBy ? [i.createdBy] : [])))];
    const creators: { id: string; name: string }[] = creatorIds.length
      ? await AppDataSource.query(
          `SELECT id, trim(first_name || ' ' || last_name) AS name FROM staff_profiles WHERE id = ANY($1)`,
          [creatorIds],
        )
      : [];
    const creatorName = new Map(creators.map((c) => [c.id, c.name]));
    const deleterIds = [...new Set(items.flatMap((i) => (i.deletedBy ? [i.deletedBy] : [])))];
    const deleters: { id: string; name: string }[] = deleterIds.length
      ? await AppDataSource.query(
          `SELECT id, trim(first_name || ' ' || last_name) AS name FROM staff_profiles WHERE id = ANY($1)`,
          [deleterIds],
        )
      : [];
    const deleterName = new Map(deleters.map((d) => [d.id, d.name]));
    return {
      items: items.map((a) => {
        const branch = (a as Appointment & { branch?: Branch }).branch;
        return {
          id: a.id,
          appointmentNo: a.appointmentNo,
          repeatNo: a.repeatNo,
          date: a.date,
          timeFrom: a.timeFrom,
          timeTo: a.timeTo,
          status: a.status,
          mode: a.mode,
          visitType: a.visitType,
          fee: toMoney(a.fee),
          discountAmount: toMoney(a.discountAmount ?? 0),
          createdAt: a.createdAt,
          createdByName: (a.createdBy ? creatorName.get(a.createdBy) : undefined) ?? a.enteredByName ?? null,
          deletedAt: a.deletedAt ? new Date(a.deletedAt).toISOString() : null,
          deletedByName: (a.deletedBy ? deleterName.get(a.deletedBy) : undefined) ?? null,
          patient: a.patient
            ? {
                id: a.patient.id,
                patientNo: a.patient.patientNo,
                name: a.patient.name,
                phone: a.patient.phone,
                city: a.patient.city,
              }
            : null,
          doctor: a.doctor ? { id: a.doctor.id, name: a.doctor.displayName } : null,
          branch: branch ? { id: branch.id, code: branch.code, name: branch.name } : null,
        };
      }),
      meta,
    };
  },

  async listOtherBranches(
    query: AppointmentListQuery,
    booker: { userId: string; branchId: string; onlyMine: boolean },
  ) {
    const qb = AppDataSource.getRepository(Appointment)
      .createQueryBuilder('a')
      .leftJoinAndSelect('a.patient', 'patient')
      .leftJoinAndSelect('a.doctor', 'doctor')
      .leftJoinAndMapOne('a.branch', Branch, 'branch', 'branch.id = a.branch_id')
      .where('a.deleted_at IS NULL')
      .andWhere("branch.kind::text = 'branch'")
      .andWhere('a.branch_id <> :ownBranchId', { ownBranchId: booker.branchId });
    if (booker.onlyMine) qb.andWhere('a.createdBy = :bookedBy', { bookedBy: booker.userId });
    if (query.enteredBy)
      qb.andWhere(`${ENTRY_KEY_SQL} = :enteredBy`, { enteredBy: entryKey(query.enteredBy) });
    if (query.branchId) qb.andWhere('a.branch_id = :branchId', { branchId: query.branchId });
    if (query.doctorId) qb.andWhere('a.doctorId = :doctorId', { doctorId: query.doctorId });
    if (query.status) qb.andWhere('a.status = :status', { status: query.status });
    if (query.mode) qb.andWhere('a.mode = :mode', { mode: query.mode });
    if (query.visitType) qb.andWhere('a.visitType = :visitType', { visitType: query.visitType });
    if (query.patientNo) qb.andWhere('patient.patientNo = :patientNo', { patientNo: query.patientNo });
    if (query.bhrtStatus) qb.andWhere('patient.bhrtStatus = :bhrt', { bhrt: query.bhrtStatus });
    if (query.from) qb.andWhere('a.date >= :from', { from: query.from });
    if (query.to) qb.andWhere('a.date <= :to', { to: query.to });
    if (query.createdOn)
      qb.andWhere("(a.createdAt AT TIME ZONE 'Asia/Karachi')::date = :createdOn", {
        createdOn: query.createdOn,
      });
    if (query.repeat === 'true') qb.andWhere('a.repeatNo IS NOT NULL');
    if (query.repeat === 'false') qb.andWhere('a.repeatNo IS NULL');
    if (query.search) {
      qb.andWhere(
        `(patient.name ILIKE :term OR patient.phone ILIKE :term OR patient.phoneNormalized LIKE :phone OR CONCAT('APP#', a.appointmentNo, CASE WHEN a.repeatNo IS NULL THEN '' ELSE CONCAT('.', a.repeatNo) END) ILIKE :term)`,
        { term: `%${escapeLike(query.search)}%`, phone: phoneLike(query.search) },
      );
    }
    applyListQuery(
      qb,
      { ...query, search: undefined },
      { sortMap: { date: 'a.date', createdAt: 'a.createdAt', appointmentNo: 'a.appointmentNo' } },
    );
    if (query.sort.endsWith('date')) qb.addOrderBy('a.timeFrom', query.sort.startsWith('-') ? 'DESC' : 'ASC');
    const [items, total] = await qb.getManyAndCount();
    const paid = new Map<string, AppointmentPayment[]>();
    for (const branchId of new Set(items.map((i) => i.branchId)))
      for (const [id, rows] of await paymentsFor(
        branchId,
        items.filter((i) => i.branchId === branchId).map((i) => i.id),
      ))
        paid.set(id, rows);
    const creatorIds = [...new Set(items.flatMap((i) => (i.createdBy ? [i.createdBy] : [])))];
    const creators: { id: string; name: string }[] = creatorIds.length
      ? await AppDataSource.query(
          `SELECT id, trim(first_name || ' ' || last_name) AS name FROM staff_profiles WHERE id = ANY($1)`,
          [creatorIds],
        )
      : [];
    const creatorName = new Map(creators.map((c) => [c.id, c.name]));
    return {
      items: items.map((i) => {
        const branch = (i as Appointment & { branch?: Branch }).branch;
        return {
          ...toAppointmentDto(i, paid.get(i.id)),
          createdByName: (i.createdBy ? creatorName.get(i.createdBy) : undefined) ?? i.enteredByName ?? null,
          bookedByMe: i.createdBy === booker.userId,
          branch: branch ? { id: branch.id, code: branch.code, name: branch.name } : null,
        };
      }),
      meta: pageMeta(query, total),
    };
  },

  async bookingBranches(ownBranchId: string) {
    return (await AppDataSource.query(
      `SELECT id, code, name FROM branches
        WHERE kind::text = 'branch' AND status::text = 'active' AND deleted_at IS NULL AND id <> $1
        ORDER BY name`,
      [ownBranchId],
    )) as { id: string; code: string; name: string }[];
  },

  async entryNames(branchId: string, otherBranches: boolean) {
    const rows = (await AppDataSource.query(
      `SELECT ${ENTRY_NAME_SQL} AS name, (a.created_by IS NOT NULL) AS staff, COUNT(*)::int AS count
         FROM appointments a JOIN branches b ON b.id = a.branch_id
        WHERE a.deleted_at IS NULL
          AND ${otherBranches ? "a.branch_id <> $1 AND b.kind::text = 'branch'" : 'a.branch_id = $1'}
        GROUP BY 1, 2`,
      [branchId],
    )) as { name: string | null; staff: boolean; count: number }[];
    const best = new Map<string, EntryName>();
    for (const row of rows) {
      if (!row.name) continue;
      const key = entryKey(row.name);
      if (!key) continue;
      const candidate = { name: row.name, staff: row.staff, count: row.count };
      if (outranks(candidate, best.get(key))) best.set(key, candidate);
    }
    return [...best.values()]
      .map((b) => b.name)
      .sort((x, y) => x.localeCompare(y, undefined, { sensitivity: 'base' }));
  },

  async bookingDoctors(ownBranchId: string) {
    return (await AppDataSource.query(
      `SELECT d.id, d.display_name AS name, b.id AS "branchId", b.code AS "branchCode"
         FROM doctors d JOIN branches b ON b.id = d.branch_id
        WHERE b.kind::text = 'branch' AND b.status::text = 'active' AND b.deleted_at IS NULL
          AND d.deleted_at IS NULL AND b.id <> $1
        ORDER BY d.display_name`,
      [ownBranchId],
    )) as { id: string; name: string; branchId: string; branchCode: string }[];
  },

  async allBranchesSummary(query: AppointmentListQuery) {
    const qb = AppDataSource.getRepository(Appointment)
      .createQueryBuilder('a')
      .leftJoin('a.patient', 'patient')
      .select('a.status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .where('a.deleted_at IS NULL')
      .groupBy('a.status');
    if (query.branchId) qb.andWhere('a.branch_id = :branchId', { branchId: query.branchId });
    if (query.doctorId) qb.andWhere('a.doctorId = :doctorId', { doctorId: query.doctorId });
    if (query.status) qb.andWhere('a.status = :status', { status: query.status });
    if (query.mode) qb.andWhere('a.mode = :mode', { mode: query.mode });
    if (query.visitType) qb.andWhere('a.visitType = :visitType', { visitType: query.visitType });
    if (query.from) qb.andWhere('a.date >= :from', { from: query.from });
    if (query.to) qb.andWhere('a.date <= :to', { to: query.to });
    if (query.search) {
      qb.andWhere(
        `(patient.name ILIKE :term OR patient.phone ILIKE :term OR patient.phoneNormalized LIKE :phone OR CONCAT('APP#', a.appointmentNo, CASE WHEN a.repeatNo IS NULL THEN '' ELSE CONCAT('.', a.repeatNo) END) ILIKE :term)`,
        { term: `%${escapeLike(query.search)}%`, phone: phoneLike(query.search) },
      );
    }
    const rows = (await qb.getRawMany()) as { status: string; count: number }[];
    const byStatus = new Map(rows.map((r) => [r.status, r.count]));
    return {
      total: rows.reduce((sum, r) => sum + r.count, 0),
      booked: byStatus.get('booked') ?? 0,
      completed: byStatus.get('completed') ?? 0,
      cancelled: byStatus.get('cancelled') ?? 0,
    };
  },

  async calendar(viewer: Viewer, query: CalendarQuery) {
    const qb = appointmentsWithParties(viewer)
      .andWhere('a.date BETWEEN :from AND :to', { from: query.from, to: query.to })
      .orderBy('a.date', 'ASC')
      .addOrderBy('a.timeFrom', 'ASC');
    if (query.doctorId) qb.andWhere('a.doctorId = :doctorId', { doctorId: query.doctorId });
    if (query.status) qb.andWhere('a.status = :status', { status: query.status });
    const rows = await qb.getMany();
    return rows.map((a) => ({
      id: a.id,
      appointmentNo: a.appointmentNo,
      repeatNo: a.repeatNo,
      date: a.date,
      timeFrom: a.timeFrom,
      timeTo: a.timeTo,
      status: a.status,
      mode: a.mode,
      visitType: a.visitType,
      patient: { id: a.patientId, patientNo: a.patient?.patientNo ?? 0, name: a.patient?.name ?? '' },
      doctor: { id: a.doctorId, name: a.doctor?.displayName ?? '' },
    }));
  },

  async summary(viewer: Viewer, query: AppointmentSummaryQuery) {
    const doctorId = viewer.doctorId ?? query.doctorId ?? null;
    const params: unknown[] = [query.from ?? null, query.to ?? null, viewer.branchId, doctorId];
    const where: string[] = [];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replaceAll('?', () => `$${params.length}`));
    };
    if (query.status) add('a.status = ?', query.status);
    else where.push(`a.status <> 'cancelled'`);
    if (query.mode) add('a.mode = ?', query.mode);
    if (query.visitType) add('a.visit_type = ?', query.visitType);
    if (query.bhrtStatus) add('p.bhrt_status = ?', query.bhrtStatus);
    if (query.enteredBy) add(`${ENTRY_KEY_SQL} = ?`, entryKey(query.enteredBy));
    if (query.repeat === 'true') where.push('a.repeat_no IS NOT NULL');
    if (query.repeat === 'false') where.push('a.repeat_no IS NULL');
    if (query.search) {
      params.push(phoneLike(query.search));
      const phone = `$${params.length}`;
      add(
        `(p.name ILIKE ? OR p.phone ILIKE ? OR p.phone_normalized LIKE ${phone} OR CONCAT('APP#', a.appointment_no, CASE WHEN a.repeat_no IS NULL THEN '' ELSE CONCAT('.', a.repeat_no) END) ILIKE ?)`,
        `%${escapeLike(query.search)}%`,
      );
    }
    const [row] = (await AppDataSource.query(
      `SELECT COUNT(*) FILTER (WHERE a.repeat_no IS NULL)::int AS appointments,
              COUNT(*) FILTER (WHERE a.repeat_no IS NOT NULL)::int AS repeats,
              COUNT(DISTINCT a.patient_id) FILTER (
                WHERE a.repeat_no IS NULL AND NOT EXISTS (
                  SELECT 1 FROM appointments e
                   WHERE e.patient_id = a.patient_id AND e.deleted_at IS NULL AND e.status <> 'cancelled'
                     AND $1::date IS NOT NULL AND e.date < $1::date)
              )::int AS "newPatients"
         FROM appointments a
         JOIN patients p ON p.id = a.patient_id
        WHERE a.deleted_at IS NULL AND a.branch_id = $3
          AND ($1::date IS NULL OR a.date >= $1::date)
          AND ($2::date IS NULL OR a.date <= $2::date)
          AND ($4::uuid IS NULL OR a.doctor_id = $4::uuid)
          ${where.map((w) => `AND ${w}`).join(' ')}`,
      params,
    )) as { appointments: number; repeats: number; newPatients: number }[];
    return row ?? { appointments: 0, repeats: 0, newPatients: 0 };
  },

  get: (viewer: Viewer, id: string) => loadDetail(viewer, id),

  async create(actor: Actor, viewer: Viewer, input: CreateAppointmentInput, files: AppointmentFiles = {}) {
    assertOwnDoctor(viewer, input.doctorId);
    const proofs = files.paymentProofs ?? [];
    const medical = files.medicalRecordFiles ?? [];
    assertProofIndexes(input.payments, proofs.length);
    const branchId = viewer.branchId;

    const proofUploads = await uploadProofs(branchId, proofs);
    const medicalUploads = await withUploads(proofUploads, () => uploadMedicalFiles(branchId, medical));
    const uploaded = [...proofUploads, ...medicalUploads];

    return withUploads(uploaded, () =>
      withTransaction(async (em) => {
        const doctor = await doctorsService.lockBookable(branchId, input.doctorId, em);
        const patient = input.patient
          ? await patientsService.createRecord(actor, branchId, input.patient, em)
          : await patientsService.require(input.patientId as string, em);
        const slot = {
          doctorId: input.doctorId,
          date: input.date,
          timeFrom: input.timeFrom,
          timeTo: input.timeTo,
        };
        await assertNoOverlap(em, branchId, slot);
        const repeat = input.repeatOfId
          ? await repeatTarget(em, branchId, input.repeatOfId, patient.id)
          : null;

        const appointment = await appointments.create(
          branchId,
          actor.userId,
          {
            ...slot,
            patientId: patient.id,
            patientCity: patient.city,
            mode: input.mode,
            visitType: repeat ? 'followup' : input.visitType,
            issues: input.issues ?? null,
            fee: (repeat ? '0' : (input.fee ?? doctor.consultationFee)) as never,
            ...(repeat ?? {}),
            status: 'booked',
            source: 'dashboard',
          },
          em,
        );
        if (input.medicalRecord || medicalUploads.length > 0) {
          await medicalRecordsService.insert(
            em,
            actor,
            branchId,
            patient.id,
            { ...input.medicalRecord, appointmentId: appointment.id },
            medicalUploads,
          );
        }
        await insertPayments(em, actor, branchId, appointment.id, input.payments, proofUploads);
        await applyDiscount(em, actor, appointment, {
          autoDiscount: repeat ? false : input.autoDiscount,
          discountRequestId: input.discountRequestId,
        });

        const detail = await loadDetail(viewer, appointment.id, em);
        await auditService.record(
          {
            actor,
            branchId,
            action: 'create',
            entity: 'appointment',
            entityId: appointment.id,
            after: detail,
          },
          em,
        );
        return detail;
      }),
    );
  },

  async update(actor: Actor, viewer: Viewer, id: string, input: UpdateAppointmentInput) {
    return withTransaction(async (em) => {
      const current = await getAppointmentRecord(viewer, id, em);
      const previousDoctorId = current.doctorId;
      const {
        branchId: targetBranchId,
        paymentAccounts,
        refundAccounts,
        autoDiscount,
        discountRequestId,
        ...fields
      } = input;
      const movingBranch = targetBranchId != null && targetBranchId !== current.branchId;
      const branchId = movingBranch ? targetBranchId : current.branchId;
      const doctorId = fields.doctorId ?? current.doctorId;

      if (movingBranch) {
        if (!fields.doctorId) throw AppError.badRequest('Choose a doctor of the new branch');
        await assertTargetBranch(em, targetBranchId);
      }
      assertOwnDoctor(viewer, doctorId);
      await doctorsService.lockBookable(branchId, doctorId, em);
      const before = await loadDetail(viewer, id, em);

      const slot = {
        doctorId,
        date: fields.date ?? current.date,
        timeFrom: fields.timeFrom ?? current.timeFrom,
        timeTo: fields.timeTo ?? current.timeTo,
      };
      if (slot.timeTo <= slot.timeFrom) throw AppError.badRequest('Time to must be after time from');
      await assertNoOverlap(em, branchId, slot, id);

      if (current.repeatNo !== null) {
        if (fields.patientId && fields.patientId !== current.patientId)
          throw AppError.badRequest('A repeat visit stays with the patient of the first appointment');
        if (fields.fee !== undefined && Number(fields.fee) !== 0)
          throw AppError.badRequest('A repeat visit has no fee');
      }
      if (fields.patientId && fields.patientId !== current.patientId) {
        const patient = await patientsService.require(fields.patientId, em);
        current.patientCity = patient.city;
      }

      if (movingBranch) {
        await moveToBranch(em, actor, current, targetBranchId, paymentAccounts, refundAccounts);
        current.branchId = targetBranchId;
      }

      Object.assign(current, fields, slot, { updatedBy: actor.userId });
      await appointments.save(current, em);
      await applyDiscount(em, actor, current, {
        autoDiscount: current.repeatNo !== null ? false : autoDiscount,
        discountRequestId,
      });

      if (doctorId !== previousDoctorId) {
        await em.query(
          `UPDATE consultations SET doctor_id = $1, updated_by = $2, updated_at = now()
            WHERE appointment_id = $3 AND deleted_at IS NULL`,
          [doctorId, actor.userId, id],
        );
        await em.query(
          `UPDATE prescriptions SET doctor_id = $1, updated_by = $2, updated_at = now()
            WHERE consultation_id IN (SELECT id FROM consultations WHERE appointment_id = $3)
              AND deleted_at IS NULL`,
          [doctorId, actor.userId, id],
        );
      }

      const viewerAfter = movingBranch ? { ...viewer, branchId: targetBranchId } : viewer;
      const after = await loadDetail(viewerAfter, id, em);
      await auditService.record(
        {
          actor,
          branchId: current.branchId,
          action: 'update',
          entity: 'appointment',
          entityId: id,
          before,
          after,
        },
        em,
      );
      return after;
    });
  },

  async branchAccounts(branchId: string) {
    return (await AppDataSource.query(
      `SELECT a.id, a.account_name AS "accountName", a.account_code AS "accountCode", a.type::text AS type, b.name AS "bankName"
         FROM account_sheets a LEFT JOIN banks b ON b.id = a.bank_id
        WHERE a.branch_id = $1 AND a.deleted_at IS NULL
        ORDER BY b.name NULLS FIRST, a.account_name`,
      [branchId],
    )) as { id: string; accountName: string; accountCode: string; type: string; bankName: string | null }[];
  },

  async setStatus(
    actor: Actor,
    viewer: Viewer,
    id: string,
    input: AppointmentStatusInput,
    files: Express.Multer.File[] = [],
  ) {
    await getAppointmentRecord(viewer, id);
    const uploaded = await uploadMany(
      BUCKETS.medicalRecords,
      `${await branchFolder(viewer.branchId)}/appointments/${id}`,
      files,
    );
    return withUploads(uploaded, () =>
      withTransaction(async (em) => {
        const record = await getAppointmentRecord(viewer, id, em);
        if (
          input.status !== 'cancelled' &&
          ((await refundsFor(viewer.branchId, [id], em)).get(id) ?? []).length
        ) {
          throw AppError.conflict(
            'This appointment has refunds. Remove the refunds before booking it again.',
          );
        }
        const before = { status: record.status, remark: record.remark };
        record.status = input.status;
        if (input.remark !== undefined) record.remark = input.remark;
        record.updatedBy = actor.userId;
        await appointments.save(record, em);
        await saveAttachments(em, actor, viewer.branchId, id, uploaded);
        await auditService.record(
          {
            actor,
            branchId: viewer.branchId,
            action: 'status',
            entity: 'appointment',
            entityId: id,
            before,
            after: { status: record.status, remark: record.remark, files: uploaded.length },
          },
          em,
        );
        return loadDetail(viewer, id, em);
      }),
    );
  },

  async remove(actor: Actor, viewer: Viewer, id: string) {
    await withTransaction(async (em) => {
      const before = await loadDetail(viewer, id, em);
      const record = await getAppointmentRecord(viewer, id, em);
      const [repeats] = (await em.query(
        `SELECT COUNT(*)::int AS count FROM appointments WHERE repeat_of_id = $1 AND deleted_at IS NULL`,
        [id],
      )) as { count: number }[];
      if (repeats && repeats.count > 0)
        throw AppError.conflict('Delete the repeat visits of this appointment first');
      await appointmentRefundsService.removeAllFor(actor, viewer.branchId, id, em);
      await appointmentPaymentsService.removeAllFor(actor, viewer.branchId, id, em);
      await appointments.softDelete(record, actor.userId, em);
      await auditService.record(
        { actor, branchId: viewer.branchId, action: 'delete', entity: 'appointment', entityId: id, before },
        em,
      );
    });
  },

  async attachmentUrl(viewer: Viewer, id: string, attachmentId: string) {
    await getAppointmentRecord(viewer, id);
    const file = await attachments.findOneBy(viewer.branchId, { id: attachmentId, appointmentId: id });
    if (!file) throw AppError.notFound('Attachment');
    return createSignedUrl(BUCKETS.medicalRecords, file.filePath);
  },

  async medicalFileUrl(viewer: Viewer, id: string, fileId: string) {
    await getAppointmentRecord(viewer, id);
    const file = await medicalFiles
      .query(viewer.branchId)
      .innerJoin('mrf.medicalRecord', 'mr')
      .andWhere('mrf.id = :fileId', { fileId })
      .andWhere('mr.appointmentId = :id', { id })
      .getOne();
    if (!file) throw AppError.notFound('Medical record file');
    return createSignedUrl(BUCKETS.medicalRecords, file.filePath);
  },

  async removeAttachment(actor: Actor, viewer: Viewer, id: string, attachmentId: string) {
    await withTransaction(async (em) => {
      await getAppointmentRecord(viewer, id, em);
      const file = await attachments.findOneBy(viewer.branchId, { id: attachmentId, appointmentId: id }, em);
      if (!file) throw AppError.notFound('Attachment');
      await attachments.softDelete(file, actor.userId, em);
      await auditService.record(
        {
          actor,
          branchId: viewer.branchId,
          action: 'remove_attachment',
          entity: 'appointment',
          entityId: id,
          before: toFileDto(file),
        },
        em,
      );
    });
  },
};
