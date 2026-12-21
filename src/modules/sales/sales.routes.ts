import { Router, type Request } from 'express';
import { AppDataSource } from '../../database/data-source';
import { idempotent } from '../../middleware/idempotency';
import { actorFrom } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { idParamsSchema, sendCreated, sendNoContent, sendOk } from '../../lib/http';
import { branchIdOf, idOf } from '../../lib/request';
import { today } from '../../lib/validation';
import { documentsUpload, jsonDataField, uploadedFiles } from '../../lib/upload';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import {
  approvesEveryBranchSalePayment,
  isCrossBranchReportRole,
  seesEveryBranchSale,
} from '../../middleware/requireAllBranchAppointmentAccess';
import { requirePermission } from '../../middleware/requirePermission';
import { validate, validBody, validParams, validQuery } from '../../middleware/validate';
import { gdnReportService } from './gdn-report.service';
import { saleDocumentsService } from './sale-documents.service';
import {
  createSalePaymentSchema,
  createSaleSchema,
  approvePaymentsSchema,
  cancelOrderSchema,
  deliveriesQuerySchema,
  onlineCatalogQuerySchema,
  deliveryCalendarQuerySchema,
  deliverySlipsQuerySchema,
  dispatchSchema,
  gdnReportQuerySchema,
  deliveryStatusSchema,
  saleDoctorsQuerySchema,
  saleListQuerySchema,
  salePaymentParamsSchema,
  salePaymentProofParamsSchema,
  updateSalePaymentSchema,
  updateSaleSchema,
} from './sales.schemas';
import { salesService } from './sales.service';

export const salesRouter = Router();

const path = '/branch/sales';
const ALL_BRANCH_PATHS = new Set(['/', '/cities', '/batches']);
const APPROVE_PATH = /^\/[^/]+\/payments\/approve$/;
const SALE_ID = /^\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i;
const byId = validate({ params: idParamsSchema });
const byPayment = validate({ params: salePaymentParamsSchema });
const can = (action: 'view' | 'create' | 'update' | 'delete') => requirePermission(`sales.${action}`);
const paymentOf = (req: Request) => validParams(req, salePaymentParamsSchema);

const POS_LOOKUPS = new Set(['/doctors', '/online-catalog']);

const changesOtherBranchSale = (req: Request) =>
  SALE_ID.test(req.path) || (req.method === 'GET' && POS_LOOKUPS.has(req.path));

async function saleBranchOf(req: Request) {
  const id = SALE_ID.exec(req.path)?.[1];
  if (!id || !req.auth) return null;
  const reading = req.method === 'GET' && seesEveryBranchSale(req.auth);
  if (!reading && !req.auth.canBookAllBranches) return null;
  const [sale] = (await AppDataSource.query(
    `SELECT s.branch_id AS "branchId"
       FROM sales s JOIN branches b ON b.id = s.branch_id
      WHERE s.id = $1 AND ($2 OR (b.kind::text = 'branch' AND b.status::text = 'active' AND b.deleted_at IS NULL))`,
    [id, reading],
  )) as { branchId: string }[];
  return sale?.branchId ?? null;
}

salesRouter.use(path, authenticate, (req, res, next) =>
  branchScope({
    allowAllForSuperAdmin:
      req.method === 'GET' && (ALL_BRANCH_PATHS.has(req.path) || req.path === '/delivery-slips'),
    allowAllFor: (auth) =>
      req.method === 'GET' && ALL_BRANCH_PATHS.has(req.path) && seesEveryBranchSale(auth),
    readOtherBranchFor: (auth) => isCrossBranchReportRole(auth) || seesEveryBranchSale(auth),
    branchOfRecord: saleBranchOf,
    otherBranchBooking: changesOtherBranchSale,
    changeOtherBranchFor: (auth, { method, path: subPath }) =>
      method === 'POST' && APPROVE_PATH.test(subPath) && approvesEveryBranchSalePayment(auth),
  })(req, res, next),
);

salesRouter.get(path, can('view'), validate({ query: saleListQuerySchema }), async (req, res) => {
  const query = validQuery(req, saleListQuerySchema);
  if (query.deleted === 'true') {
    const actor = actorFrom(req);
    if (actor.role !== 'branch_admin' && actor.role !== 'super_admin')
      throw AppError.forbidden('Only branch admins can view deleted sales');
  }
  const { items, meta } = await salesService.list(req.branchId ?? null, query);
  sendOk(res, items, meta);
});

salesRouter.get(
  `${path}/doctors`,
  can('view'),
  validate({ query: saleDoctorsQuerySchema }),
  async (req, res) => {
    const { patientId } = validQuery(req, saleDoctorsQuerySchema);
    sendOk(res, await salesService.doctors(branchIdOf(req), patientId));
  },
);

salesRouter.get(`${path}/cities`, can('view'), async (req, res) => {
  sendOk(res, await salesService.cities(req.branchId ?? null));
});

salesRouter.get(`${path}/batches`, can('view'), async (req, res) => {
  sendOk(res, await salesService.batches(req.branchId ?? null));
});

salesRouter.get(
  `${path}/delivery-calendar`,
  can('view'),
  validate({ query: deliveryCalendarQuerySchema }),
  async (req, res) => {
    const { month } = validQuery(req, deliveryCalendarQuerySchema);
    sendOk(res, await salesService.deliveryCalendar(branchIdOf(req), month));
  },
);

salesRouter.get(
  `${path}/online-catalog`,
  can('create'),
  validate({ query: onlineCatalogQuerySchema }),
  async (req, res) => {
    sendOk(res, await salesService.onlineCatalog(validQuery(req, onlineCatalogQuerySchema)));
  },
);

salesRouter.get(
  `${path}/deliveries`,
  can('view'),
  validate({ query: deliveriesQuerySchema }),
  async (req, res) => {
    sendOk(res, await salesService.deliveries(branchIdOf(req), validQuery(req, deliveriesQuerySchema)));
  },
);

salesRouter.get(
  `${path}/gdn-report`,
  requirePermission('deliveryReport.view'),
  validate({ query: gdnReportQuerySchema }),
  async (req, res) => {
    const { date, from, to, type, enteredFrom, enteredTo } = validQuery(req, gdnReportQuerySchema);
    const day = date ?? today();
    sendOk(
      res,
      await gdnReportService.period(
        branchIdOf(req),
        from ?? to ?? day,
        to ?? from ?? day,
        req.auth!.isSuperAdmin,
        type,
        { from: enteredFrom, to: enteredTo ?? enteredFrom },
        req.auth!.role,
      ),
    );
  },
);

salesRouter.get(
  `${path}/gdn-report/stock`,
  requirePermission('deliveryReport.view'),
  validate({ query: gdnReportQuerySchema }),
  async (req, res) => {
    const { date, from, to, type } = validQuery(req, gdnReportQuerySchema);
    const day = date ?? today();
    sendOk(
      res,
      await gdnReportService.stock(
        branchIdOf(req),
        from ?? to ?? day,
        to ?? from ?? day,
        req.auth!.isSuperAdmin,
        type,
        req.auth!.role,
      ),
    );
  },
);

salesRouter.get(
  `${path}/delivery-slips`,
  requirePermission('deliveryReport.view'),
  validate({ query: deliverySlipsQuerySchema }),
  async (req, res) => {
    sendOk(
      res,
      await saleDocumentsService.deliverySlips(
        req.branchId ?? null,
        validQuery(req, deliverySlipsQuerySchema),
      ),
    );
  },
);

salesRouter.post(
  path,
  can('create'),
  idempotent('sale-create'),
  documentsUpload('paymentProofs', 10),
  jsonDataField,
  validate({ body: createSaleSchema }),
  async (req, res) => {
    const input = validBody(req, createSaleSchema);
    sendCreated(res, await salesService.create(actorFrom(req), branchIdOf(req), input, uploadedFiles(req)));
  },
);

salesRouter.get(`${path}/:id`, can('view'), byId, async (req, res) => {
  sendOk(res, await salesService.get(branchIdOf(req), idOf(req)));
});

salesRouter.get(`${path}/:id/bill`, can('view'), byId, async (req, res) => {
  sendOk(res, await saleDocumentsService.bill(branchIdOf(req), idOf(req)));
});

salesRouter.patch(
  `${path}/:id`,
  can('update'),
  validate({ params: idParamsSchema, body: updateSaleSchema }),
  async (req, res) => {
    const input = validBody(req, updateSaleSchema);
    sendOk(res, await salesService.update(actorFrom(req), branchIdOf(req), idOf(req), input));
  },
);

salesRouter.post(
  `${path}/:id/delivery`,
  can('update'),
  validate({ params: idParamsSchema, body: deliveryStatusSchema }),
  async (req, res) => {
    const { status } = validBody(req, deliveryStatusSchema);
    sendOk(res, await salesService.setDelivery(actorFrom(req), branchIdOf(req), idOf(req), status));
  },
);

salesRouter.post(
  `${path}/:id/payments/approve`,
  requirePermission('salePayments.update'),
  validate({ params: idParamsSchema, body: approvePaymentsSchema }),
  async (req, res) => {
    const { paymentIds } = validBody(req, approvePaymentsSchema);
    sendOk(res, await salesService.approvePayments(actorFrom(req), branchIdOf(req), idOf(req), paymentIds));
  },
);

salesRouter.post(
  `${path}/:id/dispatch`,
  can('update'),
  validate({ params: idParamsSchema, body: dispatchSchema }),
  async (req, res) => {
    sendOk(
      res,
      await salesService.dispatch(actorFrom(req), branchIdOf(req), idOf(req), validBody(req, dispatchSchema)),
    );
  },
);

salesRouter.post(
  `${path}/:id/cancel`,
  can('update'),
  validate({ params: idParamsSchema, body: cancelOrderSchema }),
  async (req, res) => {
    sendOk(
      res,
      await salesService.cancelOrder(
        actorFrom(req),
        branchIdOf(req),
        idOf(req),
        validBody(req, cancelOrderSchema),
      ),
    );
  },
);

salesRouter.delete(`${path}/:id`, can('delete'), byId, async (req, res) => {
  await salesService.remove(actorFrom(req), branchIdOf(req), idOf(req));
  sendNoContent(res);
});

salesRouter.post(
  `${path}/:id/payments`,
  can('update'),
  byId,
  idempotent('sale-payment'),
  documentsUpload('proof', 5),
  jsonDataField,
  validate({ body: createSalePaymentSchema }),
  async (req, res) => {
    const input = validBody(req, createSalePaymentSchema);
    sendCreated(
      res,
      await salesService.addPayment(actorFrom(req), branchIdOf(req), idOf(req), input, uploadedFiles(req)),
    );
  },
);

salesRouter.patch(
  `${path}/:id/payments/:paymentId`,
  can('update'),
  validate({ params: salePaymentParamsSchema, body: updateSalePaymentSchema }),
  async (req, res) => {
    const { id, paymentId } = paymentOf(req);
    const input = validBody(req, updateSalePaymentSchema);
    sendOk(res, await salesService.updatePayment(actorFrom(req), branchIdOf(req), id, paymentId, input));
  },
);

salesRouter.post(
  `${path}/:id/payments/:paymentId/proof`,
  can('update'),
  byPayment,
  documentsUpload('proof', 5),
  async (req, res) => {
    const { id, paymentId } = paymentOf(req);
    sendOk(
      res,
      await salesService.addPaymentProofs(actorFrom(req), branchIdOf(req), id, paymentId, uploadedFiles(req)),
    );
  },
);

salesRouter.get(
  `${path}/:id/payments/:paymentId/proofs/:proofId/url`,
  can('view'),
  validate({ params: salePaymentProofParamsSchema }),
  async (req, res) => {
    const { id, paymentId, proofId } = validParams(req, salePaymentProofParamsSchema);
    sendOk(res, await salesService.paymentProofUrl(branchIdOf(req), id, paymentId, proofId));
  },
);

salesRouter.delete(
  `${path}/:id/payments/:paymentId/proofs/:proofId`,
  can('update'),
  validate({ params: salePaymentProofParamsSchema }),
  async (req, res) => {
    const { id, paymentId, proofId } = validParams(req, salePaymentProofParamsSchema);
    sendOk(
      res,
      await salesService.removePaymentProof(actorFrom(req), branchIdOf(req), id, paymentId, proofId),
    );
  },
);

salesRouter.get(`${path}/:id/payments/:paymentId/proof-url`, can('view'), byPayment, async (req, res) => {
  const { id, paymentId } = paymentOf(req);
  sendOk(res, await salesService.paymentProofUrl(branchIdOf(req), id, paymentId));
});

salesRouter.delete(`${path}/:id/payments/:paymentId`, can('update'), byPayment, async (req, res) => {
  const { id, paymentId } = paymentOf(req);
  await salesService.removePayment(actorFrom(req), branchIdOf(req), id, paymentId);
  sendNoContent(res);
});
