import { Router, type Request } from 'express';
import { idempotent } from '../../middleware/idempotency';
import { actorFrom } from '../../lib/actor';
import { idParamsSchema, sendCreated, sendNoContent, sendOk } from '../../lib/http';
import { branchIdOf, idOf } from '../../lib/request';
import {
  documentFieldsUpload,
  documentsUpload,
  documentUpload,
  filesOf,
  jsonDataField,
  requireFile,
  uploadedFiles,
} from '../../lib/upload';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { isCrossBranchReportRole } from '../../middleware/requireAllBranchAppointmentAccess';
import { requirePermission } from '../../middleware/requirePermission';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody, validParams, validQuery } from '../../middleware/validate';
import { AppError } from '../../lib/errors';
import { hasPermission } from '../../lib/permissions';
import { doctorsService } from '../doctors/doctors.service';
import { medicalFileParamsSchema } from '../patients/patients.schemas';
import { appointmentPaymentsService } from './appointment-payments.service';
import { appointmentRefundsService } from './appointment-refunds.service';
import {
  appointmentListQuerySchema,
  branchAccountsQuerySchema,
  otherBranchesQuerySchema,
  entryNamesQuerySchema,
  appointmentStatusSchema,
  appointmentSummaryQuerySchema,
  attachmentParamsSchema,
  calendarQuerySchema,
  createAppointmentSchema,
  createPaymentSchema,
  paymentParamsSchema,
  paymentReportQuerySchema,
  refundInputSchema,
  refundParamsSchema,
  updateAppointmentSchema,
  updatePaymentSchema,
} from './appointments.schemas';
import { appointmentsService } from './appointments.service';

export const appointmentsRouter = Router();

const path = '/branch/appointments';
const byId = validate({ params: idParamsSchema });
const byPayment = validate({ params: paymentParamsSchema });
const can = (action: 'view' | 'create' | 'update' | 'delete') => requirePermission(`appointments.${action}`);
const canPay = (action: 'view' | 'create' | 'update' | 'delete') =>
  requirePermission(`appointmentPayments.${action}`);

const viewerOf = async (req: Request) => ({
  ...(await doctorsService.viewer(actorFrom(req), branchIdOf(req))),
});
const paymentOf = (req: Request) => validParams(req, paymentParamsSchema);

appointmentsRouter.use(
  path,
  authenticate,
  branchScope({ otherBranchBooking: () => true, readOtherBranchFor: isCrossBranchReportRole }),
);
appointmentsRouter.use('/branch/appointment-payments', authenticate, branchScope());

appointmentsRouter.get(
  '/branch/appointment-payments',
  canPay('view'),
  validate({ query: paymentReportQuerySchema }),
  async (req, res) => {
    const { items, meta } = await appointmentPaymentsService.report(
      await viewerOf(req),
      validQuery(req, paymentReportQuerySchema),
    );
    sendOk(res, items, meta);
  },
);

appointmentsRouter.get(
  path,
  can('view'),
  validate({ query: appointmentListQuerySchema }),
  async (req, res) => {
    const query = validQuery(req, appointmentListQuerySchema);
    if (query.deleted === 'true') {
      const actor = actorFrom(req);
      if (actor.role !== 'branch_admin' && actor.role !== 'super_admin')
        throw AppError.forbidden('Only branch admins can view deleted appointments');
    }
    const { items, meta } = await appointmentsService.list(await viewerOf(req), query);
    sendOk(res, items, meta);
  },
);

appointmentsRouter.get(
  '/admin/appointments',
  authenticate,
  requireRole('super_admin'),
  validate({ query: appointmentListQuerySchema }),
  async (req, res) => {
    const { items, meta } = await appointmentsService.listAllBranches(
      validQuery(req, appointmentListQuerySchema),
    );
    sendOk(res, items, meta);
  },
);

appointmentsRouter.get(
  '/admin/appointments/summary',
  authenticate,
  requireRole('super_admin'),
  validate({ query: appointmentListQuerySchema }),
  async (req, res) => {
    sendOk(res, await appointmentsService.allBranchesSummary(validQuery(req, appointmentListQuerySchema)));
  },
);

appointmentsRouter.get(
  '/admin/appointments/entry-names',
  authenticate,
  requireRole('super_admin'),
  async (_req, res) => {
    sendOk(res, await appointmentsService.entryNames(null, false));
  },
);

const otherBranchBooker = (req: Request) => {
  const actor = actorFrom(req);
  if (!actor.canBookAllBranches || !actor.branchId)
    throw AppError.forbidden('You cannot book appointments for other branches');
  return { userId: actor.userId, branchId: actor.branchId };
};

appointmentsRouter.get(`${path}/booking-branches`, can('create'), async (req, res) => {
  sendOk(res, await appointmentsService.bookingBranches(otherBranchBooker(req).branchId));
});

appointmentsRouter.get(
  `${path}/entry-names`,
  can('view'),
  validate({ query: entryNamesQuerySchema }),
  async (req, res) => {
    const otherBranches = validQuery(req, entryNamesQuerySchema).otherBranches === 'true';
    const branchId = otherBranches ? otherBranchBooker(req).branchId : branchIdOf(req);
    sendOk(res, await appointmentsService.entryNames(branchId, otherBranches));
  },
);

appointmentsRouter.get(`${path}/booking-doctors`, can('view'), async (req, res) => {
  sendOk(res, await appointmentsService.bookingDoctors(otherBranchBooker(req).branchId));
});

appointmentsRouter.get(
  `${path}/branch-accounts`,
  can('view'),
  validate({ query: branchAccountsQuerySchema }),
  async (req, res) => {
    sendOk(
      res,
      await appointmentsService.branchAccounts(validQuery(req, branchAccountsQuerySchema).forBranchId),
    );
  },
);

appointmentsRouter.get(
  `${path}/other-branches`,
  can('view'),
  validate({ query: otherBranchesQuerySchema }),
  async (req, res) => {
    const query = validQuery(req, otherBranchesQuerySchema);
    const { items, meta } = await appointmentsService.listOtherBranches(query, {
      ...otherBranchBooker(req),
      onlyMine: query.mine === 'true',
    });
    sendOk(res, items, meta);
  },
);

appointmentsRouter.get(
  `${path}/summary`,
  can('view'),
  validate({ query: appointmentSummaryQuerySchema }),
  async (req, res) => {
    sendOk(
      res,
      await appointmentsService.summary(await viewerOf(req), validQuery(req, appointmentSummaryQuerySchema)),
    );
  },
);

appointmentsRouter.get(
  `${path}/calendar`,
  can('view'),
  validate({ query: calendarQuerySchema }),
  async (req, res) => {
    sendOk(
      res,
      await appointmentsService.calendar(await viewerOf(req), validQuery(req, calendarQuerySchema)),
    );
  },
);

appointmentsRouter.post(
  path,
  can('create'),
  idempotent('appointment-create'),
  documentFieldsUpload([
    { name: 'medicalRecordFiles', maxCount: 5 },
    { name: 'paymentProofs', maxCount: 10 },
  ]),
  jsonDataField,
  validate({ body: createAppointmentSchema }),
  async (req, res) => {
    const input = validBody(req, createAppointmentSchema);
    const actor = actorFrom(req);
    if (actor.role === 'doctor' && !req.auth?.canBookAppointments) {
      throw AppError.forbidden('This doctor account is not allowed to book appointments');
    }
    if (input.payments.length > 0 && !hasPermission(actor.role, 'appointmentPayments.create')) {
      throw AppError.forbidden('You cannot record appointment payments');
    }
    sendCreated(
      res,
      await appointmentsService.create(actor, await viewerOf(req), input, {
        medicalRecordFiles: filesOf(req, 'medicalRecordFiles'),
        paymentProofs: filesOf(req, 'paymentProofs'),
      }),
    );
  },
);

appointmentsRouter.get(`${path}/:id`, can('view'), byId, async (req, res) => {
  sendOk(res, await appointmentsService.get(await viewerOf(req), idOf(req)));
});

appointmentsRouter.patch(
  `${path}/:id`,
  can('update'),
  validate({ params: idParamsSchema, body: updateAppointmentSchema }),
  async (req, res) => {
    const input = validBody(req, updateAppointmentSchema);
    sendOk(res, await appointmentsService.update(actorFrom(req), await viewerOf(req), idOf(req), input));
  },
);

appointmentsRouter.post(
  `${path}/:id/status`,
  can('update'),
  byId,
  documentsUpload('files'),
  jsonDataField,
  validate({ body: appointmentStatusSchema }),
  async (req, res) => {
    const input = validBody(req, appointmentStatusSchema);
    sendOk(
      res,
      await appointmentsService.setStatus(
        actorFrom(req),
        await viewerOf(req),
        idOf(req),
        input,
        uploadedFiles(req),
      ),
    );
  },
);

appointmentsRouter.delete(`${path}/:id`, can('delete'), byId, async (req, res) => {
  await appointmentsService.remove(actorFrom(req), await viewerOf(req), idOf(req));
  sendNoContent(res);
});

appointmentsRouter.get(
  `${path}/:id/attachments/:attachmentId/url`,
  can('view'),
  validate({ params: attachmentParamsSchema }),
  async (req, res) => {
    const { id, attachmentId } = validParams(req, attachmentParamsSchema);
    sendOk(res, await appointmentsService.attachmentUrl(await viewerOf(req), id, attachmentId));
  },
);

appointmentsRouter.delete(
  `${path}/:id/attachments/:attachmentId`,
  can('update'),
  validate({ params: attachmentParamsSchema }),
  async (req, res) => {
    const { id, attachmentId } = validParams(req, attachmentParamsSchema);
    await appointmentsService.removeAttachment(actorFrom(req), await viewerOf(req), id, attachmentId);
    sendNoContent(res);
  },
);

appointmentsRouter.get(
  `${path}/:id/medical-records/files/:fileId/url`,
  can('view'),
  validate({ params: medicalFileParamsSchema }),
  async (req, res) => {
    const { id, fileId } = validParams(req, medicalFileParamsSchema);
    sendOk(res, await appointmentsService.medicalFileUrl(await viewerOf(req), id, fileId));
  },
);

appointmentsRouter.post(
  `${path}/:id/refunds`,
  requireRole('super_admin'),
  byId,
  idempotent('appointment-refund'),
  validate({ body: refundInputSchema }),
  async (req, res) => {
    sendCreated(
      res,
      await appointmentRefundsService.add(
        actorFrom(req),
        await viewerOf(req),
        idOf(req),
        validBody(req, refundInputSchema),
      ),
    );
  },
);

appointmentsRouter.delete(
  `${path}/:id/refunds/:refundId`,
  requireRole('super_admin'),
  validate({ params: refundParamsSchema }),
  async (req, res) => {
    const { id, refundId } = validParams(req, refundParamsSchema);
    await appointmentRefundsService.remove(actorFrom(req), await viewerOf(req), id, refundId);
    sendNoContent(res);
  },
);

appointmentsRouter.get(`${path}/:id/payments`, canPay('view'), byId, async (req, res) => {
  sendOk(res, await appointmentPaymentsService.list(await viewerOf(req), idOf(req)));
});

appointmentsRouter.post(
  `${path}/:id/payments`,
  canPay('create'),
  byId,
  idempotent('appointment-payment'),
  documentUpload('proof'),
  jsonDataField,
  validate({ body: createPaymentSchema }),
  async (req, res) => {
    const input = validBody(req, createPaymentSchema);
    sendCreated(
      res,
      await appointmentPaymentsService.add(actorFrom(req), await viewerOf(req), idOf(req), input, req.file),
    );
  },
);

appointmentsRouter.patch(
  `${path}/:id/payments/:paymentId`,
  canPay('update'),
  validate({ params: paymentParamsSchema, body: updatePaymentSchema }),
  async (req, res) => {
    const { id, paymentId } = paymentOf(req);
    const input = validBody(req, updatePaymentSchema);
    sendOk(
      res,
      await appointmentPaymentsService.update(actorFrom(req), await viewerOf(req), id, paymentId, input),
    );
  },
);

appointmentsRouter.post(
  `${path}/:id/payments/:paymentId/proof`,
  canPay('update'),
  byPayment,
  documentUpload('proof'),
  async (req, res) => {
    const { id, paymentId } = paymentOf(req);
    sendOk(
      res,
      await appointmentPaymentsService.setProof(
        actorFrom(req),
        await viewerOf(req),
        id,
        paymentId,
        requireFile(req),
      ),
    );
  },
);

appointmentsRouter.get(
  `${path}/:id/payments/:paymentId/proof-url`,
  canPay('view'),
  byPayment,
  async (req, res) => {
    const { id, paymentId } = paymentOf(req);
    sendOk(res, await appointmentPaymentsService.proofUrl(await viewerOf(req), id, paymentId));
  },
);

appointmentsRouter.delete(
  `${path}/:id/payments/:paymentId`,
  canPay('delete'),
  byPayment,
  async (req, res) => {
    const { id, paymentId } = paymentOf(req);
    await appointmentPaymentsService.remove(actorFrom(req), await viewerOf(req), id, paymentId);
    sendNoContent(res);
  },
);
