import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { idParamsSchema, sendCreated, sendOk } from '../../lib/http';
import { hasPermission } from '../../lib/permissions';
import { branchIdOf, idOf } from '../../lib/request';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { requirePermission } from '../../middleware/requirePermission';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody, validQuery } from '../../middleware/validate';
import {
  createDiscountRequestSchema,
  decideDiscountRequestSchema,
  discountRequestListQuerySchema,
} from './discount-requests.schemas';
import { discountRequestsService } from './discount-requests.service';

export const discountRequestsRouter = Router();

const path = '/branch/discount-requests';
const byId = validate({ params: idParamsSchema });

discountRequestsRouter.get(
  path,
  authenticate,
  branchScope({ allowAllForSuperAdmin: true }),
  requirePermission('discountRequests.view', 'appointments.create'),
  validate({ query: discountRequestListQuerySchema }),
  async (req, res) => {
    const actor = actorFrom(req);
    const query = validQuery(req, discountRequestListQuerySchema);
    const result = await discountRequestsService.list(
      req.branchId ?? null,
      hasPermission(actor.role, 'discountRequests.view') ? query : { ...query, requestedBy: actor.userId },
    );
    sendOk(res, result.data, result.meta);
  },
);

discountRequestsRouter.get(
  `${path}/requesters`,
  authenticate,
  branchScope({ allowAllForSuperAdmin: true }),
  requirePermission('discountRequests.view'),
  async (req, res) => {
    sendOk(res, await discountRequestsService.requesters(req.branchId ?? null));
  },
);

discountRequestsRouter.post(
  path,
  authenticate,
  branchScope(),
  requirePermission('sales.create', 'appointments.create'),
  validate({ body: createDiscountRequestSchema }),
  async (req, res) => {
    const actor = actorFrom(req);
    const input = validBody(req, createDiscountRequestSchema);
    const needed = input.purpose === 'appointment' ? 'appointments.create' : 'sales.create';
    if (!hasPermission(actor.role, needed) && !hasPermission(actor.role, 'sales.create')) {
      throw AppError.forbidden();
    }
    sendCreated(res, await discountRequestsService.create(actor, branchIdOf(req), input));
  },
);

discountRequestsRouter.post(
  `${path}/:id/cancel`,
  authenticate,
  branchScope(),
  requirePermission('sales.create'),
  byId,
  async (req, res) => {
    sendOk(res, await discountRequestsService.cancel(actorFrom(req), branchIdOf(req), idOf(req)));
  },
);

discountRequestsRouter.get(
  '/admin/discount-requests/pending-count',
  authenticate,
  requireRole(),
  async (_req, res) => {
    sendOk(res, await discountRequestsService.pendingCount());
  },
);

for (const action of ['approve', 'reject'] as const) {
  discountRequestsRouter.post(
    `/admin/discount-requests/:id/${action}`,
    authenticate,
    requireRole(),
    byId,
    validate({ body: decideDiscountRequestSchema }),
    async (req, res) => {
      sendOk(
        res,
        await discountRequestsService.decide(
          actorFrom(req),
          idOf(req),
          action === 'approve',
          validBody(req, decideDiscountRequestSchema).note,
        ),
      );
    },
  );
}
