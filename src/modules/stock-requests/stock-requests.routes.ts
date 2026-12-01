import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { idParamsSchema, sendCreated, sendOk } from '../../lib/http';
import { branchIdOf, idOf } from '../../lib/request';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { requirePermission } from '../../middleware/requirePermission';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody, validParams, validQuery } from '../../middleware/validate';
import {
  createStockRequestSchema,
  decideStockRequestSchema,
  incomingStockQuerySchema,
  receiveStockSchema,
  stockRequestCatalogQuerySchema,
  stockRequestListQuerySchema,
  transferParamsSchema,
} from './stock-requests.schemas';
import { stockRequestsService } from './stock-requests.service';

export const stockRequestsRouter = Router();

const path = '/branch/stock-requests';
const canView = requirePermission('stock.view', 'inventoryReport.view');
const canAsk = requirePermission('stock.create', 'stock.update');
const byId = validate({ params: idParamsSchema });

stockRequestsRouter.get(
  path,
  authenticate,
  branchScope({ allowAllForSuperAdmin: true }),
  canView,
  validate({ query: stockRequestListQuerySchema }),
  async (req, res) => {
    const { items, meta } = await stockRequestsService.list(
      req.branchId ?? null,
      validQuery(req, stockRequestListQuerySchema),
    );
    sendOk(res, items, meta);
  },
);

stockRequestsRouter.get(
  `${path}/catalog`,
  authenticate,
  branchScope({ allowAllForSuperAdmin: true }),
  canView,
  validate({ query: stockRequestCatalogQuerySchema }),
  async (req, res) => {
    const query = validQuery(req, stockRequestCatalogQuerySchema);
    sendOk(res, await stockRequestsService.catalog(query.search, query.fromBranchId ?? null));
  },
);

stockRequestsRouter.get(
  `${path}/sources`,
  authenticate,
  branchScope({ allowAllForSuperAdmin: true }),
  canView,
  async (req, res) => {
    sendOk(res, await stockRequestsService.sources(req.branchId ?? null));
  },
);

stockRequestsRouter.post(
  path,
  authenticate,
  branchScope(),
  canAsk,
  validate({ body: createStockRequestSchema }),
  async (req, res) => {
    sendCreated(
      res,
      await stockRequestsService.create(
        actorFrom(req),
        branchIdOf(req),
        validBody(req, createStockRequestSchema),
      ),
    );
  },
);

stockRequestsRouter.get(
  `${path}/:id`,
  authenticate,
  branchScope({ allowAllForSuperAdmin: true }),
  canView,
  byId,
  async (req, res) => {
    sendOk(res, await stockRequestsService.get(req.branchId ?? null, idOf(req)));
  },
);

stockRequestsRouter.patch(
  `${path}/:id`,
  authenticate,
  branchScope(),
  canAsk,
  byId,
  validate({ body: createStockRequestSchema }),
  async (req, res) => {
    sendOk(
      res,
      await stockRequestsService.update(
        actorFrom(req),
        branchIdOf(req),
        idOf(req),
        validBody(req, createStockRequestSchema),
      ),
    );
  },
);

stockRequestsRouter.post(
  `${path}/:id/cancel`,
  authenticate,
  branchScope(),
  canAsk,
  byId,
  async (req, res) => {
    sendOk(res, await stockRequestsService.cancel(actorFrom(req), branchIdOf(req), idOf(req)));
  },
);

stockRequestsRouter.get(
  '/admin/stock-requests/pending-count',
  authenticate,
  requireRole(),
  async (_req, res) => {
    sendOk(res, await stockRequestsService.pendingCount());
  },
);

stockRequestsRouter.delete(
  '/admin/stock-requests/:id',
  authenticate,
  requireRole(),
  byId,
  async (req, res) => {
    await stockRequestsService.remove(actorFrom(req), idOf(req));
    res.status(204).end();
  },
);

for (const action of ['approve', 'reject'] as const) {
  stockRequestsRouter.post(
    `/admin/stock-requests/:id/${action}`,
    authenticate,
    requireRole(),
    byId,
    validate({ body: decideStockRequestSchema }),
    async (req, res) => {
      sendOk(
        res,
        await stockRequestsService.decide(
          actorFrom(req),
          idOf(req),
          action === 'approve',
          validBody(req, decideStockRequestSchema),
        ),
      );
    },
  );
}

stockRequestsRouter.get(
  '/branch/incoming-stock',
  authenticate,
  branchScope({ allowAllForSuperAdmin: true }),
  canView,
  validate({ query: incomingStockQuerySchema }),
  async (req, res) => {
    const { items, meta } = await stockRequestsService.incoming(
      req.branchId ?? null,
      validQuery(req, incomingStockQuerySchema),
    );
    sendOk(res, items, meta);
  },
);

stockRequestsRouter.post(
  '/branch/incoming-stock/:transferNo/receive',
  authenticate,
  branchScope(),
  requireRole('branch_admin'),
  validate({ params: transferParamsSchema, body: receiveStockSchema }),
  async (req, res) => {
    sendOk(
      res,
      await stockRequestsService.receive(
        actorFrom(req),
        branchIdOf(req),
        validParams(req, transferParamsSchema).transferNo,
        validBody(req, receiveStockSchema),
      ),
    );
  },
);
