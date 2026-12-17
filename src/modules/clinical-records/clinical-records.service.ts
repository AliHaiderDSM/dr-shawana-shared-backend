import { branchFolder } from '../../lib/branch-folder';
import { type EntityManager } from 'typeorm';
import { branchScopedRepository } from '../../database/branch-scoped.repository';
import { repo, withTransaction } from '../../database/transaction';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { uploadMany, withUploads, type UploadedFile } from '../../lib/file-uploads';
import { withoutInternals } from '../../lib/http';
import { BUCKETS, downloadFile } from '../../lib/storage';
import { today } from '../../lib/validation';
import { appointments } from '../appointments/appointment-access';
import { auditService } from '../audit/audit.service';
import { Consultation } from '../consultations/consultation.entity';
import { MedicalRecordFile } from '../medical-records/medical-record-file.entity';
import { MedicalRecord, type MedicalRecordType } from '../medical-records/medical-record.entity';
import { type BhrtStatus, Patient } from '../patients/patient.entity';
import { patientsService } from '../patients/patients.service';
import { BhrtStatusLog, type BhrtLogStatus } from './bhrt-status-log.entity';
import { applyMedicalFileNames } from './medical-file-namer';
import { type SummaryFile } from './lab-report-summary.entity';
import { BLOOD_TEST_UNIT_PAIRS, BLOOD_TEST_UNITS, bloodValueInBothUnits } from './blood-test-units';
import { BLOOD_TESTS, BloodWorkResult } from './blood-work-result.entity';
import {
  type AddBhrtInput,
  type AddBloodWorkInput,
  type CreateMedicalRecordInput,
  type UpdateBloodWorkInput,
  type UpdateMedicalRecordInput,
} from './clinical-records.schemas';

const bloodResults = branchScopedRepository(BloodWorkResult, 'bw');
const bhrtLog = branchScopedRepository(BhrtStatusLog, 'bhrt');
const records = branchScopedRepository(MedicalRecord, 'mr');
const recordFiles = branchScopedRepository(MedicalRecordFile, 'mrf');

const PATIENT_BHRT: Record<BhrtLogStatus, BhrtStatus> = {
  on: 'on',
  off: 'off',
  recommended: 'recommended',
  other: 'none',
};

const toBloodDto = (r: BloodWorkResult) => {
  const { patient: _p, consultation: _c, branch: _b, sourceRecordId: _s, ...rest } = withoutInternals(r);
  const pair = BLOOD_TEST_UNIT_PAIRS[r.test];
  return {
    ...rest,
    qualifier: r.qualifier ?? null,
    ...bloodValueInBothUnits(r.test, r.value, r.unit),
    usUnit: pair.us,
    internationalUnit: pair.international,
  };
};
const toBhrtDto = (r: BhrtStatusLog) => {
  const { patient: _p, appointment: _a, branch: _b, ...rest } = withoutInternals(r);
  return rest;
};
const toFileDto = (f: MedicalRecordFile) => ({
  id: f.id,
  originalName: f.originalName,
  contentType: f.contentType,
  sizeBytes: f.sizeBytes,
  createdAt: f.createdAt,
});
const toRecordDto = (r: MedicalRecord) => ({
  id: r.id,
  patientId: r.patientId,
  appointmentId: r.appointmentId,
  type: r.type,
  date: r.date,
  note: r.note,
  uploadedByPatient: r.uploadedByPatient,
  files: (r.files ?? []).map(toFileDto),
  createdBy: r.createdBy,
  createdAt: r.createdAt,
});

const heldBy = (row: MedicalRecord | BloodWorkResult, branchId: string) => ({
  branch: { id: row.branchId, code: row.branch?.code ?? '', name: row.branch?.name ?? '' },
  ownBranch: row.branchId === branchId,
});

async function assertConsultation(branchId: string, patientId: string, id: string, manager: EntityManager) {
  const found = await repo(Consultation, manager).count({ where: { id, branchId, patientId } });
  if (found === 0)
    throw AppError.badRequest('The consultation was not found for this patient in this branch');
}

async function assertAppointment(branchId: string, patientId: string, id: string, manager: EntityManager) {
  const found = await appointments.count(branchId, { id, patientId }, manager);
  if (found === 0) throw AppError.badRequest('The appointment was not found for this patient in this branch');
}

async function getResult(branchId: string, patientId: string, id: string, manager?: EntityManager) {
  const result = await bloodResults.findOneBy(branchId, { id, patientId }, manager);
  if (!result) throw AppError.notFound('Blood work result');
  return result;
}

function recordQuery(branchId: string, manager?: EntityManager) {
  return records.query(branchId, manager).leftJoinAndSelect('mr.files', 'file');
}

async function getRecord(branchId: string, patientId: string, id: string, manager?: EntityManager) {
  const record = await recordQuery(branchId, manager)
    .andWhere('mr.id = :id', { id })
    .andWhere('mr.patientId = :patientId', { patientId })
    .getOne();
  if (!record) throw AppError.notFound('Medical record');
  return record;
}

async function saveFiles(
  manager: EntityManager,
  actor: Actor,
  branchId: string,
  medicalRecordId: string,
  files: UploadedFile[],
) {
  for (const file of files) {
    await recordFiles.create(
      branchId,
      actor.userId,
      {
        medicalRecordId,
        filePath: file.path,
        originalName: file.originalName,
        contentType: file.contentType,
        sizeBytes: file.sizeBytes,
      },
      manager,
    );
  }
}

const READABLE_RECORD_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

export const uploadMedicalFiles = async (branchId: string, files: Express.Multer.File[]) =>
  uploadMany(BUCKETS.medicalRecords, `${await branchFolder(branchId)}/medical-records`, files);

export const bloodWorkService = {
  async list(branchId: string, patientId: string) {
    await patientsService.require(patientId);
    const found = await repo(BloodWorkResult)
      .createQueryBuilder('bw')
      .leftJoinAndSelect('bw.branch', 'branch')
      .where('bw.patientId = :patientId', { patientId })
      .orderBy('bw.testDate', 'ASC')
      .addOrderBy('bw.createdAt', 'ASC')
      .getMany();
    const rows = [
      ...found.filter((r) => r.branchId !== branchId),
      ...found.filter((r) => r.branchId === branchId),
    ];
    const dates = [...new Set(rows.map((r) => r.testDate))].sort();
    const tests = BLOOD_TESTS.filter((test) => rows.some((r) => r.test === test)).map((test) => ({
      test,
      unit: rows.find((r) => r.test === test)?.unit ?? BLOOD_TEST_UNITS[test],
      usUnit: BLOOD_TEST_UNIT_PAIRS[test].us,
      internationalUnit: BLOOD_TEST_UNIT_PAIRS[test].international,
      points: [
        ...new Map(
          rows
            .filter((r) => r.test === test)
            .map(
              (r) =>
                [
                  r.testDate,
                  {
                    id: r.id,
                    date: r.testDate,
                    value: r.value,
                    unit: r.unit,
                    qualifier: r.qualifier,
                    ...bloodValueInBothUnits(test, r.value, r.unit),
                    ...heldBy(r, branchId),
                  },
                ] as const,
            ),
        ).values(),
      ].sort((a, b) => a.date.localeCompare(b.date)),
    }));
    return { results: found.map(toBloodDto), dates, tests };
  },

  async add(
    actor: Actor | null,
    branchId: string,
    patientId: string,
    input: AddBloodWorkInput,
    sourceRecordId: string | null = null,
  ) {
    return withTransaction(async (em) => {
      await patientsService.require(patientId, em);
      if (input.consultationId) await assertConsultation(branchId, patientId, input.consultationId, em);
      const created: BloodWorkResult[] = [];
      for (const result of input.results) {
        const existing = await bloodResults
          .query(branchId, em)
          .andWhere('bw.patientId = :patientId', { patientId })
          .andWhere('bw.test = :test', { test: result.test })
          .andWhere('bw.testDate = :testDate', { testDate: result.testDate })
          .orderBy('bw.createdAt', 'DESC')
          .getOne();
        if (existing) {
          Object.assign(existing, {
            value: result.value as never,
            unit: result.unit ?? existing.unit,
            qualifier: result.qualifier ?? null,
            updatedBy: actor?.userId ?? null,
            ...(sourceRecordId ? { sourceRecordId } : {}),
          });
          created.push(await bloodResults.save(existing, em));
          continue;
        }
        created.push(
          await bloodResults.create(
            branchId,
            actor?.userId ?? null,
            {
              patientId,
              consultationId: input.consultationId ?? null,
              sourceRecordId,
              test: result.test,
              value: result.value as never,
              unit: result.unit ?? BLOOD_TEST_UNITS[result.test],
              qualifier: result.qualifier ?? null,
              testDate: result.testDate,
            },
            em,
          ),
        );
      }
      const dtos = created.map(toBloodDto);
      await auditService.record(
        {
          actor,
          branchId,
          action: 'create',
          entity: 'blood_work',
          entityId: patientId,
          after: { results: dtos },
        },
        em,
      );
      return dtos;
    });
  },

  async update(actor: Actor, branchId: string, patientId: string, id: string, input: UpdateBloodWorkInput) {
    return withTransaction(async (em) => {
      const result = await getResult(branchId, patientId, id, em);
      const before = toBloodDto(result);
      Object.assign(result, input.value === undefined ? {} : { qualifier: null }, input, {
        updatedBy: actor.userId,
      });
      const after = toBloodDto(await bloodResults.save(result, em));
      await auditService.record(
        { actor, branchId, action: 'update', entity: 'blood_work', entityId: id, before, after },
        em,
      );
      return after;
    });
  },

  async remove(actor: Actor, branchId: string, patientId: string, id: string) {
    await withTransaction(async (em) => {
      const result = await getResult(branchId, patientId, id, em);
      await bloodResults.softDelete(result, actor.userId, em);
      await auditService.record(
        { actor, branchId, action: 'delete', entity: 'blood_work', entityId: id, before: toBloodDto(result) },
        em,
      );
    });
  },
};

export const bhrtService = {
  async list(branchId: string, patientId: string) {
    await patientsService.require(patientId);
    const rows = await bhrtLog
      .query(branchId)
      .andWhere('bhrt.patientId = :patientId', { patientId })
      .orderBy('bhrt.date', 'DESC')
      .addOrderBy('bhrt.createdAt', 'DESC')
      .getMany();
    return rows.map(toBhrtDto);
  },

  async add(actor: Actor, branchId: string, patientId: string, input: AddBhrtInput) {
    return withTransaction(async (em) => {
      const patient = await patientsService.require(patientId, em);
      if (input.appointmentId) await assertAppointment(branchId, patientId, input.appointmentId, em);
      const entry = await bhrtLog.create(
        branchId,
        actor.userId,
        {
          patientId,
          appointmentId: input.appointmentId ?? null,
          date: input.date ?? today(),
          status: input.status,
          note: input.note ?? null,
        },
        em,
      );
      const latest = await repo(BhrtStatusLog, em).findOne({
        where: { patientId },
        order: { date: 'DESC', createdAt: 'DESC' },
      });
      const status = PATIENT_BHRT[latest?.status ?? input.status];
      if (patient.bhrtStatus !== status) {
        await repo(Patient, em).update({ id: patientId }, { bhrtStatus: status, updatedBy: actor.userId });
      }
      const dto = toBhrtDto(entry);
      await auditService.record(
        { actor, branchId, action: 'create', entity: 'bhrt_status', entityId: entry.id, after: dto },
        em,
      );
      return dto;
    });
  },
};

export const medicalRecordsService = {
  async list(branchId: string, patientId: string, type?: MedicalRecordType) {
    await patientsService.require(patientId);
    const qb = repo(MedicalRecord)
      .createQueryBuilder('mr')
      .leftJoinAndSelect('mr.files', 'file')
      .leftJoinAndSelect('mr.branch', 'branch')
      .where('mr.patientId = :patientId', { patientId });
    if (type) qb.andWhere('mr.type = :type', { type });
    const rows = await qb.orderBy('mr.date', 'DESC').addOrderBy('mr.createdAt', 'DESC').getMany();
    return rows.map((r) => ({ ...toRecordDto(r), ...heldBy(r, branchId) }));
  },

  async insert(
    manager: EntityManager,
    actor: Actor,
    branchId: string,
    patientId: string,
    input: Partial<CreateMedicalRecordInput>,
    files: UploadedFile[],
  ) {
    const record = await records.create(
      branchId,
      actor.userId,
      {
        patientId,
        appointmentId: input.appointmentId ?? null,
        type: input.type ?? 'medical_record',
        date: input.date ?? today(),
        note: input.note ?? null,
      },
      manager,
    );
    await saveFiles(manager, actor, branchId, record.id, files);
    return record;
  },

  async create(
    actor: Actor,
    branchId: string,
    patientId: string,
    input: CreateMedicalRecordInput,
    files: Express.Multer.File[],
  ) {
    await patientsService.require(patientId);
    const uploaded = await uploadMedicalFiles(branchId, files);
    await applyMedicalFileNames(files, uploaded);
    return withUploads(uploaded, () =>
      withTransaction(async (em) => {
        if (input.appointmentId) await assertAppointment(branchId, patientId, input.appointmentId, em);
        const record = await this.insert(em, actor, branchId, patientId, input, uploaded);
        const dto = toRecordDto(await getRecord(branchId, patientId, record.id, em));
        await auditService.record(
          { actor, branchId, action: 'create', entity: 'medical_record', entityId: record.id, after: dto },
          em,
        );
        return dto;
      }),
    );
  },

  async createFromPatient(
    branchId: string,
    patientId: string,
    title: string | null,
    files: Express.Multer.File[],
    type: MedicalRecordType = 'medical_record',
    appointmentId: string | null = null,
  ) {
    const uploaded = await uploadMedicalFiles(branchId, files);
    await applyMedicalFileNames(files, uploaded);
    return withUploads(uploaded, () =>
      withTransaction(async (em) => {
        const recordRepo = repo(MedicalRecord, em);
        const record = await recordRepo.save(
          recordRepo.create({
            branchId,
            patientId,
            appointmentId,
            type,
            date: today(),
            note: title,
            uploadedByPatient: true,
            createdBy: null,
          }),
        );
        const fileRepo = repo(MedicalRecordFile, em);
        for (const file of uploaded) {
          await fileRepo.save(
            fileRepo.create({
              branchId,
              medicalRecordId: record.id,
              filePath: file.path,
              originalName: file.originalName,
              contentType: file.contentType,
              sizeBytes: file.sizeBytes,
              createdBy: null,
            }),
          );
        }
        await auditService.record(
          {
            actor: null,
            branchId,
            action: 'create',
            entity: 'medical_record',
            entityId: record.id,
            after: { patientId, type, uploadedByPatient: true, files: uploaded.length },
          },
          em,
        );
        return record;
      }),
    );
  },

  async update(
    actor: Actor,
    branchId: string,
    patientId: string,
    id: string,
    input: UpdateMedicalRecordInput,
  ) {
    return withTransaction(async (em) => {
      const record = await getRecord(branchId, patientId, id, em);
      const before = toRecordDto(record);
      Object.assign(record, input, { updatedBy: actor.userId });
      delete record.files;
      await records.save(record, em);
      const after = toRecordDto(await getRecord(branchId, patientId, id, em));
      await auditService.record(
        { actor, branchId, action: 'update', entity: 'medical_record', entityId: id, before, after },
        em,
      );
      return after;
    });
  },

  async remove(actor: Actor, branchId: string, patientId: string, id: string) {
    await withTransaction(async (em) => {
      const record = await getRecord(branchId, patientId, id, em);
      for (const file of record.files ?? []) await recordFiles.softDelete(file, actor.userId, em);
      await records.softDelete(record, actor.userId, em);
      await em.query(
        `UPDATE blood_work_results SET deleted_at = now(), deleted_by = $2
          WHERE source_record_id = $1 AND deleted_at IS NULL`,
        [id, actor.userId],
      );
      await auditService.record(
        {
          actor,
          branchId,
          action: 'delete',
          entity: 'medical_record',
          entityId: id,
          before: toRecordDto(record),
        },
        em,
      );
    });
  },

  async removeFromPatient(patientId: string, id: string) {
    await withTransaction(async (em) => {
      const [record] = (await em.query(
        `SELECT id, branch_id AS "branchId", uploaded_by_patient AS "uploadedByPatient" FROM medical_records
          WHERE id = $1 AND patient_id = $2 AND deleted_at IS NULL`,
        [id, patientId],
      )) as { id: string; branchId: string; uploadedByPatient: boolean }[];
      if (!record) throw AppError.notFound('Document');
      if (!record.uploadedByPatient) {
        throw AppError.forbidden('Only reports you uploaded can be deleted. Ask the clinic about this one.');
      }
      await em.query(
        `UPDATE medical_record_files SET deleted_at = now() WHERE medical_record_id = $1 AND deleted_at IS NULL`,
        [id],
      );
      await em.query(`UPDATE medical_records SET deleted_at = now() WHERE id = $1`, [id]);
      await em.query(
        `UPDATE blood_work_results SET deleted_at = now() WHERE source_record_id = $1 AND deleted_at IS NULL`,
        [id],
      );
      await auditService.record(
        {
          actor: null,
          branchId: record.branchId,
          action: 'delete_from_app',
          entity: 'medical_record',
          entityId: id,
          before: { patientId },
        },
        em,
      );
    });
  },

  async addFiles(
    actor: Actor,
    branchId: string,
    patientId: string,
    id: string,
    files: Express.Multer.File[],
  ) {
    if (files.length === 0) throw AppError.badRequest('Attach at least one file');
    await getRecord(branchId, patientId, id);
    const uploaded = await uploadMedicalFiles(branchId, files);
    await applyMedicalFileNames(files, uploaded);
    return withUploads(uploaded, () =>
      withTransaction(async (em) => {
        await saveFiles(em, actor, branchId, id, uploaded);
        return toRecordDto(await getRecord(branchId, patientId, id, em));
      }),
    );
  },

  async removeFileFromPatient(patientId: string, fileId: string) {
    await withTransaction(async (em) => {
      const [file] = (await em.query(
        `SELECT f.id, f.original_name AS name, r.id AS "recordId", r.branch_id AS "branchId",
                r.uploaded_by_patient AS "uploadedByPatient"
           FROM medical_record_files f
           JOIN medical_records r ON r.id = f.medical_record_id AND r.deleted_at IS NULL
          WHERE f.id = $1 AND r.patient_id = $2 AND f.deleted_at IS NULL`,
        [fileId, patientId],
      )) as { id: string; name: string; recordId: string; branchId: string; uploadedByPatient: boolean }[];
      if (!file) throw AppError.notFound('Document');
      if (!file.uploadedByPatient) {
        throw AppError.forbidden('Only reports you uploaded can be deleted. Ask the clinic about this one.');
      }
      await em.query(`UPDATE medical_record_files SET deleted_at = now() WHERE id = $1`, [fileId]);
      const [left] = (await em.query(
        `SELECT COUNT(*)::int AS n FROM medical_record_files WHERE medical_record_id = $1 AND deleted_at IS NULL`,
        [file.recordId],
      )) as { n: number }[];
      if (!left?.n) {
        await em.query(`UPDATE medical_records SET deleted_at = now() WHERE id = $1`, [file.recordId]);
        await em.query(
          `UPDATE blood_work_results SET deleted_at = now() WHERE source_record_id = $1 AND deleted_at IS NULL`,
          [file.recordId],
        );
      }
      await auditService.record(
        {
          actor: null,
          branchId: file.branchId,
          action: 'remove_file_from_app',
          entity: 'medical_record',
          entityId: file.recordId,
          before: { patientId, fileId, name: file.name },
        },
        em,
      );
    });
  },

  async removeFile(actor: Actor, branchId: string, patientId: string, id: string, fileId: string) {
    await withTransaction(async (em) => {
      await getRecord(branchId, patientId, id, em);
      const file = await recordFiles.findOneBy(branchId, { id: fileId, medicalRecordId: id }, em);
      if (!file) throw AppError.notFound('Medical record file');
      await recordFiles.softDelete(file, actor.userId, em);
      await auditService.record(
        {
          actor,
          branchId,
          action: 'remove_file',
          entity: 'medical_record',
          entityId: id,
          before: toFileDto(file),
        },
        em,
      );
    });
  },

  async filesForReading(branchId: string, patientId: string, fileIds: string[]) {
    if (fileIds.length === 0) return [];
    const rows = await repo(MedicalRecordFile)
      .createQueryBuilder('f')
      .innerJoin('f.medicalRecord', 'mr')
      .where('f.id IN (:...fileIds)', { fileIds })
      .andWhere('f.branchId = :branchId', { branchId })
      .andWhere('mr.patientId = :patientId', { patientId })
      .getMany();
    const byId = new Map(rows.map((row) => [row.id, row]));
    const read: { file: Express.Multer.File; ref: SummaryFile }[] = [];
    for (const id of fileIds) {
      const row = byId.get(id);
      if (!row) throw AppError.notFound('Medical record file');
      if (!READABLE_RECORD_TYPES.includes(row.contentType)) {
        throw AppError.badRequest(`${row.originalName} is not a PDF or a photo, so it cannot be read`);
      }
      const buffer = await downloadFile(BUCKETS.medicalRecords, row.filePath);
      read.push({
        file: {
          fieldname: 'recordFile',
          originalname: row.originalName,
          encoding: '7bit',
          mimetype: row.contentType,
          size: buffer.length,
          buffer,
        } as Express.Multer.File,
        ref: {
          name: row.originalName,
          contentType: row.contentType,
          sizeBytes: buffer.length,
          recordFileId: row.id,
          path: null,
        },
      });
    }
    return read;
  },

  async storeReadUploads(branchId: string, files: Express.Multer.File[]) {
    const storable = files.filter((file) => READABLE_RECORD_TYPES.includes(file.mimetype));
    const uploaded = await uploadMany(
      BUCKETS.medicalRecords,
      `${await branchFolder(branchId)}/lab-reports`,
      storable,
    );
    const refs: SummaryFile[] = files.map((file) => {
      const stored = uploaded[storable.indexOf(file)];
      return {
        name: file.originalname,
        contentType: file.mimetype,
        sizeBytes: file.size,
        recordFileId: null,
        path: stored?.path ?? null,
      };
    });
    return { uploaded, refs };
  },

  async timeline(branchId: string | null, patientId: string) {
    const qb = repo(MedicalRecord)
      .createQueryBuilder('mr')
      .leftJoinAndSelect('mr.files', 'file')
      .where('mr.patientId = :patientId', { patientId });
    if (branchId) qb.andWhere('mr.branchId = :branchId', { branchId });
    return (await qb.orderBy('mr.date', 'DESC').getMany()).map((r) => ({
      ...toRecordDto(r),
      branchId: r.branchId,
    }));
  },
};

export async function patientRecordsTimeline(branchId: string | null, patientId: string) {
  const where = branchId ? { patientId, branchId } : { patientId };
  const [blood, bhrt] = await Promise.all([
    repo(BloodWorkResult).find({ where, order: { testDate: 'DESC' } }),
    repo(BhrtStatusLog).find({ where, order: { date: 'DESC', createdAt: 'DESC' } }),
  ]);
  return {
    bloodWork: blood.map((r) => ({ ...toBloodDto(r), branchId: r.branchId })),
    bhrt: bhrt.map((r) => ({ ...toBhrtDto(r), branchId: r.branchId })),
  };
}
