import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { idParamsSchema, sendCreated, sendNoContent, sendOk } from '../../lib/http';
import { withUploads } from '../../lib/file-uploads';
import { logger } from '../../lib/logger';
import { branchIdOf, idOf } from '../../lib/request';
import { documentsUpload, jsonDataField, uploadedFiles, reportFieldsUpload, filesOf } from '../../lib/upload';
import { readBloodReport } from './report-reader';
import { labReportSummariesService } from './lab-report-summaries.service';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { requirePermission } from '../../middleware/requirePermission';
import { validate, validBody, validParams, validQuery } from '../../middleware/validate';
import {
  addBhrtSchema,
  addBloodWorkSchema,
  createMedicalRecordSchema,
  medicalRecordListQuerySchema,
  readReportBodySchema,
  recordFileParamsSchema,
  recordParamsSchema,
  resultParamsSchema,
  scanRecordBodySchema,
  summaryFileParamsSchema,
  summaryParamsSchema,
  updateBloodWorkSchema,
  updateMedicalRecordSchema,
} from './clinical-records.schemas';
import { bhrtService, bloodWorkService, medicalRecordsService } from './clinical-records.service';
import { recordScanService } from './record-scan.service';
import { treatmentPlansService } from '../treatment-plans/treatment-plans.service';

export const clinicalRecordsRouter = Router();

const MAX_READ_FILES = 5;
const MAX_READ_BYTES = 15 * 1024 * 1024;

const base = '/branch/patients/:id';
const scoped = [authenticate, branchScope()];
const byPatient = validate({ params: idParamsSchema });
const canView = requirePermission('consultations.view');
const canCreate = requirePermission('consultations.create');
const canUpdate = requirePermission('consultations.update');

clinicalRecordsRouter.get(`${base}/treatment-plans`, ...scoped, canView, byPatient, async (req, res) => {
  sendOk(res, await treatmentPlansService.list(branchIdOf(req), idOf(req), actorFrom(req).userId));
});

clinicalRecordsRouter.get(`${base}/blood-work`, ...scoped, canView, byPatient, async (req, res) => {
  sendOk(res, await bloodWorkService.list(branchIdOf(req), idOf(req)));
});

clinicalRecordsRouter.post(
  `${base}/blood-work`,
  ...scoped,
  canCreate,
  validate({ params: idParamsSchema, body: addBloodWorkSchema }),
  async (req, res) => {
    const input = validBody(req, addBloodWorkSchema);
    sendCreated(res, await bloodWorkService.add(actorFrom(req), branchIdOf(req), idOf(req), input));
  },
);

clinicalRecordsRouter.post(
  `${base}/blood-work/read-report`,
  ...scoped,
  canCreate,
  reportFieldsUpload([
    { name: 'file', maxCount: 1 },
    { name: 'files', maxCount: 5 },
  ]),
  validate({ params: idParamsSchema, body: readReportBodySchema }),
  async (req, res) => {
    const { recordFileIds } = validBody(req, readReportBodySchema);
    const uploaded = [...filesOf(req, 'file'), ...filesOf(req, 'files')];
    if (uploaded.length + recordFileIds.length === 0) throw AppError.badRequest('Choose at least one report');
    if (uploaded.length + recordFileIds.length > MAX_READ_FILES) {
      throw AppError.badRequest(`Choose up to ${MAX_READ_FILES} reports at a time`);
    }
    const actor = actorFrom(req);
    const branchId = branchIdOf(req);
    const patientId = idOf(req);
    const saved = await medicalRecordsService.filesForReading(branchId, patientId, recordFileIds);
    const files = [...saved.map((s) => s.file), ...uploaded];
    if (files.reduce((sum, file) => sum + file.size, 0) > MAX_READ_BYTES) {
      throw AppError.badRequest('These reports are too large to read together. Choose fewer files.');
    }
    const read = await readBloodReport(files);
    const stored = read.summary
      ? await medicalRecordsService.storeReadUploads(branchId, uploaded).catch((err: unknown) => {
          logger.error({ err }, 'Could not keep the uploaded reports');
          return null;
        })
      : null;
    const refs = [
      ...saved.map((s) => s.ref),
      ...(stored?.refs ??
        uploaded.map((file) => ({
          name: file.originalname,
          contentType: file.mimetype,
          sizeBytes: file.size,
          recordFileId: null,
          path: null,
        }))),
    ];
    const summary = await withUploads(stored?.uploaded ?? [], () =>
      labReportSummariesService.save(actor, branchId, patientId, refs, read),
    );
    sendOk(res, { testDate: read.testDate, results: read.results, summary });
  },
);

clinicalRecordsRouter.get(`${base}/report-summaries`, ...scoped, canView, byPatient, async (req, res) => {
  sendOk(res, await labReportSummariesService.list(branchIdOf(req), idOf(req)));
});

clinicalRecordsRouter.get(
  `${base}/report-summaries/:summaryId/files/:index/url`,
  ...scoped,
  canView,
  validate({ params: summaryFileParamsSchema }),
  async (req, res) => {
    const { id, summaryId, index } = validParams(req, summaryFileParamsSchema);
    sendOk(res, await labReportSummariesService.fileUrl(branchIdOf(req), id, summaryId, index));
  },
);

clinicalRecordsRouter.delete(
  `${base}/report-summaries/:summaryId`,
  ...scoped,
  canUpdate,
  validate({ params: summaryParamsSchema }),
  async (req, res) => {
    const { id, summaryId } = validParams(req, summaryParamsSchema);
    await labReportSummariesService.remove(actorFrom(req), branchIdOf(req), id, summaryId);
    sendNoContent(res);
  },
);

clinicalRecordsRouter.patch(
  `${base}/blood-work/:resultId`,
  ...scoped,
  canUpdate,
  validate({ params: resultParamsSchema, body: updateBloodWorkSchema }),
  async (req, res) => {
    const { id, resultId } = validParams(req, resultParamsSchema);
    const input = validBody(req, updateBloodWorkSchema);
    sendOk(res, await bloodWorkService.update(actorFrom(req), branchIdOf(req), id, resultId, input));
  },
);

clinicalRecordsRouter.delete(
  `${base}/blood-work/:resultId`,
  ...scoped,
  canUpdate,
  validate({ params: resultParamsSchema }),
  async (req, res) => {
    const { id, resultId } = validParams(req, resultParamsSchema);
    await bloodWorkService.remove(actorFrom(req), branchIdOf(req), id, resultId);
    sendNoContent(res);
  },
);

clinicalRecordsRouter.get(`${base}/bhrt`, ...scoped, canView, byPatient, async (req, res) => {
  sendOk(res, await bhrtService.list(branchIdOf(req), idOf(req)));
});

clinicalRecordsRouter.post(
  `${base}/bhrt`,
  ...scoped,
  canCreate,
  validate({ params: idParamsSchema, body: addBhrtSchema }),
  async (req, res) => {
    const input = validBody(req, addBhrtSchema);
    sendCreated(res, await bhrtService.add(actorFrom(req), branchIdOf(req), idOf(req), input));
  },
);

clinicalRecordsRouter.get(
  `${base}/medical-records`,
  ...scoped,
  canView,
  validate({ params: idParamsSchema, query: medicalRecordListQuerySchema }),
  async (req, res) => {
    const { type } = validQuery(req, medicalRecordListQuerySchema);
    sendOk(res, await medicalRecordsService.list(branchIdOf(req), idOf(req), type));
  },
);

clinicalRecordsRouter.post(
  `${base}/medical-records`,
  ...scoped,
  canCreate,
  byPatient,
  documentsUpload('files'),
  jsonDataField,
  validate({ body: createMedicalRecordSchema }),
  async (req, res) => {
    const input = validBody(req, createMedicalRecordSchema);
    sendCreated(
      res,
      await medicalRecordsService.create(
        actorFrom(req),
        branchIdOf(req),
        idOf(req),
        input,
        uploadedFiles(req),
      ),
    );
  },
);

clinicalRecordsRouter.patch(
  `${base}/medical-records/:recordId`,
  ...scoped,
  canUpdate,
  validate({ params: recordParamsSchema, body: updateMedicalRecordSchema }),
  async (req, res) => {
    const { id, recordId } = validParams(req, recordParamsSchema);
    const input = validBody(req, updateMedicalRecordSchema);
    sendOk(res, await medicalRecordsService.update(actorFrom(req), branchIdOf(req), id, recordId, input));
  },
);

clinicalRecordsRouter.delete(
  `${base}/medical-records/:recordId`,
  ...scoped,
  canUpdate,
  validate({ params: recordParamsSchema }),
  async (req, res) => {
    const { id, recordId } = validParams(req, recordParamsSchema);
    await medicalRecordsService.remove(actorFrom(req), branchIdOf(req), id, recordId);
    sendNoContent(res);
  },
);

clinicalRecordsRouter.post(
  `${base}/medical-records/:recordId/scan`,
  ...scoped,
  canCreate,
  validate({ params: recordParamsSchema, body: scanRecordBodySchema }),
  async (req, res) => {
    const { id, recordId } = validParams(req, recordParamsSchema);
    const { fileIds } = validBody(req, scanRecordBodySchema);
    sendOk(
      res,
      await recordScanService.scan(actorFrom(req), id, recordId, { branchId: branchIdOf(req), fileIds }),
    );
  },
);

clinicalRecordsRouter.post(
  `${base}/medical-records/:recordId/files`,
  ...scoped,
  canUpdate,
  validate({ params: recordParamsSchema }),
  documentsUpload('files'),
  async (req, res) => {
    const { id, recordId } = validParams(req, recordParamsSchema);
    sendOk(
      res,
      await medicalRecordsService.addFiles(actorFrom(req), branchIdOf(req), id, recordId, uploadedFiles(req)),
    );
  },
);

clinicalRecordsRouter.delete(
  `${base}/medical-records/:recordId/files/:fileId`,
  ...scoped,
  canUpdate,
  validate({ params: recordFileParamsSchema }),
  async (req, res) => {
    const { id, recordId, fileId } = validParams(req, recordFileParamsSchema);
    await medicalRecordsService.removeFile(actorFrom(req), branchIdOf(req), id, recordId, fileId);
    sendNoContent(res);
  },
);
