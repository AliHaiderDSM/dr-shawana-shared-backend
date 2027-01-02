import { Router, type Request } from 'express';
import { actorFrom } from '../../lib/actor';
import { idParamsSchema, sendCreated, sendNoContent, sendOk } from '../../lib/http';
import { branchIdOf, idOf } from '../../lib/request';
import { documentsUpload, MB, uploadedFiles } from '../../lib/upload';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { requirePermission } from '../../middleware/requirePermission';
import { validate, validBody, validParams, validQuery } from '../../middleware/validate';
import { patientsService } from '../patients/patients.service';
import { authenticatePatient, patientAuth, patientOf } from './patient-auth';
import {
  createPatientRequestSchema,
  patientFileParamsSchema,
  patientLoginSchema,
  patientOtpSchema,
  patientPasswordLoginSchema,
  patientRefreshSchema,
  patientResetPasswordSchema,
  patientSetPasswordSchema,
  patientRequestListQuerySchema,
  updatePatientProfileSchema,
  updatePatientRequestSchema,
  uploadDocumentFieldsSchema,
  intakeParamsSchema,
} from './patient-app.schemas';
import { patientAppService } from './patient-app.service';
import { announcementsService } from '../announcements/announcements.service';
import { patientRequestsService, type RequestViewer } from './patient-requests.service';
import { recordScanService } from '../clinical-records/record-scan.service';
import { patientIntakeService } from './patient-intake.service';
import { limiter, loginGuard } from '../../lib/rate-limit';

export const patientAppRouter = Router();

const credentialLimiter = loginGuard('patient-login', (body) => body.phone);
const otpLimiter = limiter('patient-otp', {
  windowMs: 15 * 60_000,
  limit: 30,
  byIp: true,
  message: 'Too many code requests from this network. Try again in a few minutes.',
});
const refreshLimiter = limiter('patient-refresh', {
  windowMs: 15 * 60_000,
  limit: 60,
  byIp: true,
  message: 'Too many attempts. Try again in a few minutes.',
});
const passwordLimiter = limiter('patient-password', {
  windowMs: 15 * 60_000,
  limit: 10,
  failuresOnly: true,
  message: 'Too many wrong passwords. Try again in 15 minutes.',
});
const requestLimiter = limiter('patient-requests', {
  windowMs: 15 * 60_000,
  limit: 30,
  message: 'Too many requests sent. Try again later.',
});
const byId = validate({ params: idParamsSchema });
const patientId = (req: Parameters<typeof patientOf>[0]) => patientOf(req).patientId;

patientAppRouter.post(
  '/patient/auth/otp',
  otpLimiter,
  validate({ body: patientOtpSchema }),
  async (req, res) => {
    sendOk(res, await patientAuth.requestOtp(validBody(req, patientOtpSchema).phone));
  },
);

patientAppRouter.post(
  '/patient/auth/login',
  ...credentialLimiter,
  validate({ body: patientLoginSchema }),
  async (req, res) => {
    sendOk(res, await patientAuth.loginWithCode(validBody(req, patientLoginSchema)));
  },
);

patientAppRouter.post(
  '/patient/auth/password-login',
  ...credentialLimiter,
  validate({ body: patientPasswordLoginSchema }),
  async (req, res) => {
    sendOk(res, await patientAuth.loginWithPassword(validBody(req, patientPasswordLoginSchema)));
  },
);

patientAppRouter.post(
  '/patient/auth/reset-password',
  ...credentialLimiter,
  validate({ body: patientResetPasswordSchema }),
  async (req, res) => {
    sendOk(res, await patientAuth.resetPassword(validBody(req, patientResetPasswordSchema)));
  },
);

patientAppRouter.post(
  '/patient/auth/refresh',
  refreshLimiter,
  validate({ body: patientRefreshSchema }),
  async (req, res) => {
    sendOk(res, await patientAuth.refresh(validBody(req, patientRefreshSchema).refreshToken));
  },
);

patientAppRouter.post('/patient/auth/logout', authenticatePatient, async (req, res) => {
  await patientAuth.logout(patientOf(req).sessionId);
  sendNoContent(res);
});

patientAppRouter.use('/patient', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.path.startsWith('/auth/')) return next();
  authenticatePatient(req, res, next);
});

patientAppRouter.get('/patient/me', async (req, res) => {
  sendOk(res, await patientAppService.me(patientId(req)));
});

patientAppRouter.patch('/patient/me', validate({ body: updatePatientProfileSchema }), async (req, res) => {
  sendOk(res, await patientAppService.updateMe(patientId(req), validBody(req, updatePatientProfileSchema)));
});

patientAppRouter.post(
  '/patient/me/password',
  passwordLimiter,
  validate({ body: patientSetPasswordSchema }),
  async (req, res) => {
    const { patientId: id, sessionId } = patientOf(req);
    await patientAuth.setPassword(id, sessionId, validBody(req, patientSetPasswordSchema));
    sendNoContent(res);
  },
);

patientAppRouter.get('/patient/overview', async (req, res) => {
  sendOk(res, await patientAppService.overview(patientId(req)));
});

patientAppRouter.get('/patient/announcements', async (_req, res) => {
  sendOk(res, await announcementsService.listForAudience('patient'));
});

patientAppRouter.get('/patient/appointments', async (req, res) => {
  sendOk(res, await patientAppService.appointments(patientId(req)));
});

patientAppRouter.get('/patient/appointments/:id', byId, async (req, res) => {
  sendOk(res, await patientAppService.appointment(patientId(req), idOf(req)));
});

patientAppRouter.get('/patient/history', async (req, res) => {
  sendOk(res, await patientAppService.history(patientId(req)));
});

patientAppRouter.get('/patient/prescriptions', async (req, res) => {
  sendOk(res, await patientAppService.prescriptions(patientId(req)));
});

patientAppRouter.get('/patient/treatment-plans', async (req, res) => {
  sendOk(res, await patientAppService.treatmentPlans(patientId(req)));
});

patientAppRouter.get('/patient/prescriptions/:id', byId, async (req, res) => {
  sendOk(res, await patientAppService.prescription(patientId(req), idOf(req)));
});

patientAppRouter.get('/patient/intake', async (req, res) => {
  sendOk(res, await patientIntakeService.get(patientId(req)));
});

patientAppRouter.put(
  '/patient/intake/:key',
  requestLimiter,
  validate({ params: intakeParamsSchema }),
  async (req, res) => {
    const { key } = validParams(req, intakeParamsSchema);
    sendOk(res, await patientIntakeService.save(patientId(req), key, req.body));
  },
);

patientAppRouter.get('/patient/medicines', async (req, res) => {
  sendOk(res, await patientIntakeService.medicines(patientId(req)));
});

patientAppRouter.get('/patient/documents', async (req, res) => {
  sendOk(res, await patientAppService.documents(patientId(req)));
});

patientAppRouter.post(
  '/patient/documents',
  requestLimiter,
  documentsUpload('files', 5, 5 * MB),
  validate({ body: uploadDocumentFieldsSchema }),
  async (req, res) => {
    const { title, type } = validBody(req, uploadDocumentFieldsSchema);
    sendCreated(
      res,
      await patientAppService.uploadDocuments(patientId(req), title || null, uploadedFiles(req), type),
    );
  },
);

patientAppRouter.post('/patient/documents/:id/scan', requestLimiter, byId, async (req, res) => {
  sendOk(res, await recordScanService.scan(null, patientId(req), idOf(req)));
});

patientAppRouter.delete('/patient/documents/:id', byId, async (req, res) => {
  await patientAppService.removeDocument(patientId(req), idOf(req));
  sendNoContent(res);
});

patientAppRouter.delete(
  '/patient/documents/files/:fileId',
  validate({ params: patientFileParamsSchema }),
  async (req, res) => {
    await patientAppService.removeDocumentFile(
      patientId(req),
      validParams(req, patientFileParamsSchema).fileId,
    );
    sendNoContent(res);
  },
);

patientAppRouter.get(
  '/patient/documents/files/:fileId/url',
  validate({ params: patientFileParamsSchema }),
  async (req, res) => {
    const { fileId } = validParams(req, patientFileParamsSchema);
    sendOk(res, await patientAppService.documentUrl(patientId(req), fileId));
  },
);

patientAppRouter.get('/patient/requests', async (req, res) => {
  sendOk(res, await patientRequestsService.listForPatient(patientId(req)));
});

patientAppRouter.post(
  '/patient/requests',
  requestLimiter,
  validate({ body: createPatientRequestSchema }),
  async (req, res) => {
    sendCreated(
      res,
      await patientRequestsService.create(patientId(req), validBody(req, createPatientRequestSchema)),
    );
  },
);

patientAppRouter.get('/patient/requests/:id', byId, async (req, res) => {
  sendOk(res, await patientRequestsService.getForPatient(patientId(req), idOf(req)));
});

const staffAccess = [authenticate, branchScope()];

const requestViewerOf = (req: Request): RequestViewer => ({
  isSuperAdmin: Boolean(req.auth?.isSuperAdmin),
  ownBranchId: req.auth?.branchId ?? null,
});

patientAppRouter.get(
  '/branch/patients/:id/app-access',
  ...staffAccess,
  requirePermission('patients.view'),
  byId,
  async (req, res) => {
    await patientsService.require(idOf(req));
    sendOk(res, await patientAuth.accessStatus(idOf(req)));
  },
);

patientAppRouter.post(
  '/branch/patients/:id/app-access/code',
  ...staffAccess,
  requirePermission('patients.update'),
  byId,
  async (req, res) => {
    await patientsService.require(idOf(req));
    sendOk(res, await patientAuth.issueCode(idOf(req), branchIdOf(req), actorFrom(req).userId));
  },
);

patientAppRouter.post(
  '/branch/patients/:id/app-access/disable',
  ...staffAccess,
  requirePermission('patients.update'),
  byId,
  async (req, res) => {
    await patientsService.require(idOf(req));
    await patientAuth.disable(idOf(req));
    sendOk(res, await patientAuth.accessStatus(idOf(req)));
  },
);

patientAppRouter.get(
  '/branch/patient-requests',
  authenticate,
  branchScope({ allowAllForAllBranches: true, otherBranchBooking: () => true }),
  requirePermission('patients.view'),
  validate({ query: patientRequestListQuerySchema }),
  async (req, res) => {
    sendOk(
      res,
      await patientRequestsService.list(
        requestViewerOf(req),
        req.branchId ?? null,
        validQuery(req, patientRequestListQuerySchema),
      ),
    );
  },
);

patientAppRouter.get(
  '/branch/patient-requests/repliers',
  authenticate,
  branchScope({ allowAllForAllBranches: true }),
  requirePermission('patients.view'),
  async (req, res) => {
    sendOk(res, await patientRequestsService.repliers(req.branchId ?? null));
  },
);

patientAppRouter.get(
  '/branch/patient-requests/:id',
  authenticate,
  branchScope({ allowAllForAllBranches: true }),
  requirePermission('patients.view'),
  byId,
  async (req, res) => {
    sendOk(res, await patientRequestsService.get(requestViewerOf(req), req.branchId ?? null, idOf(req)));
  },
);

patientAppRouter.patch(
  '/branch/patient-requests/:id',
  authenticate,
  branchScope({ allowAllForAllBranches: true }),
  requirePermission('patients.update'),
  validate({ params: idParamsSchema, body: updatePatientRequestSchema }),
  async (req, res) => {
    sendOk(
      res,
      await patientRequestsService.update(
        actorFrom(req),
        requestViewerOf(req),
        req.branchId ?? null,
        idOf(req),
        validBody(req, updatePatientRequestSchema),
      ),
    );
  },
);
