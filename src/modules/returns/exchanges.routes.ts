import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { idParamsSchema, sendCreated, sendNoContent, sendOk } from '../../lib/http';
import { REPLACEMENT_ROLES } from '../../lib/permissions';
import { branchIdOf, idOf } from '../../lib/request';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { idempotent } from '../../middleware/idempotency';
import { seesEveryBranchSale } from '../../middleware/requireAllBranchAppointmentAccess';
import { requirePermission } from '../../middleware/requirePermission';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody, validQuery } from '../../middleware/validate';
import { saleBranchOf } from '../sales/sale-branch';
import {
  createExchangeSchema,
  decideExchangeSchema,
  exchangeListQuerySchema,
  exchangeQuoteInputSchema,
} from './exchanges.schemas';
import { exchangesService } from './exchanges.service';

export const exchangesRouter = Router();

const path = '/branch/exchanges';
const byId = validate({ params: idParamsSchema });
const requester = requireRole(...REPLACEMENT_ROLES);
const saleScope = branchScope({
  otherBranchBooking: () => true,
  readOtherBranchFor: seesEveryBranchSale,
  branchOfRecord: saleBranchOf,
});

exchangesRouter.use(path, authenticate, (req, res, next) =>
  branchScope({
    allowAllForSuperAdmin: req.method === 'GET',
    otherBranchBooking: (r) => r.method === 'GET',
    readOtherBranchFor: seesEveryBranchSale,
  })(req, res, next),
);

exchangesRouter.get(
  path,
  requirePermission('returns.view'),
  validate({ query: exchangeListQuerySchema }),
  async (req, res) => {
    const { items, meta } = await exchangesService.list(
      req.branchId ?? null,
      validQuery(req, exchangeListQuerySchema),
    );
    sendOk(res, items, meta);
  },
);

exchangesRouter.get(`${path}/:id`, requirePermission('returns.view'), byId, async (req, res) => {
  sendOk(res, await exchangesService.get(req.branchId ?? null, idOf(req)));
});

exchangesRouter.delete(`${path}/:id`, requester, byId, async (req, res) => {
  await exchangesService.remove(actorFrom(req), branchIdOf(req), idOf(req));
  sendNoContent(res);
});

exchangesRouter.get(
  '/branch/sales/:id/exchangeable',
  authenticate,
  saleScope,
  requirePermission('returns.view'),
  byId,
  async (req, res) => {
    sendOk(res, await exchangesService.exchangeable(branchIdOf(req), idOf(req)));
  },
);

exchangesRouter.post(
  '/branch/sales/:id/exchanges/quote',
  authenticate,
  saleScope,
  requester,
  byId,
  validate({ body: exchangeQuoteInputSchema }),
  async (req, res) => {
    sendOk(
      res,
      await exchangesService.quote(branchIdOf(req), idOf(req), validBody(req, exchangeQuoteInputSchema)),
    );
  },
);

exchangesRouter.post(
  '/branch/sales/:id/exchanges',
  authenticate,
  saleScope,
  requester,
  idempotent('exchange-create'),
  byId,
  validate({ body: createExchangeSchema }),
  async (req, res) => {
    sendCreated(
      res,
      await exchangesService.create(
        actorFrom(req),
        branchIdOf(req),
        idOf(req),
        validBody(req, createExchangeSchema),
      ),
    );
  },
);

for (const action of ['approve', 'reject'] as const) {
  exchangesRouter.post(
    `/admin/exchanges/:id/${action}`,
    authenticate,
    requireRole(),
    byId,
    validate({ body: decideExchangeSchema }),
    async (req, res) => {
      const note = validBody(req, decideExchangeSchema).note;
      sendOk(
        res,
        action === 'approve'
          ? await exchangesService.approve(actorFrom(req), idOf(req), note)
          : await exchangesService.reject(actorFrom(req), idOf(req), note),
      );
    },
  );
}
