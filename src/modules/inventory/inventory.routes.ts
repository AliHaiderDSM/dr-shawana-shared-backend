import { Router, type Request, type RequestHandler, type Response } from 'express';
import { actorFrom } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { idParamsSchema, sendCreated, sendOk } from '../../lib/http';
import { canReportWriteOffs } from '../../lib/permissions';
import { branchIdOf } from '../../lib/request';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { requirePermission } from '../../middleware/requirePermission';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody, validParams, validQuery } from '../../middleware/validate';
import {
  expiryAlertsQuerySchema,
  inventoryReportQuerySchema,
  productLedgerQuerySchema,
  productParamsSchema,
  stockBalanceQuerySchema,
} from './inventory.schemas';
import {
  inventoryItemListQuerySchema,
  itemParamsSchema,
  labelBatchListQuerySchema,
  productSerialParamsSchema,
  registerLabelsSchema,
  serialParamsSchema,
} from './inventory-items.schemas';
import { inventoryItemsService } from './inventory-items.service';
import { inventoryService } from './inventory.service';
import {
  batchListQuerySchema,
  batchParamsSchema,
  decideWriteOffSchema,
  earlyDispatchSchema,
  reportWriteOffsSchema,
  writeOffListQuerySchema,
  writeOffSchema,
} from './product-batches.schemas';
import { productBatchesService } from './product-batches.service';

export const inventoryRouter = Router();

const path = '/branch/inventory';
const canViewStock = requirePermission('stock.view', 'inventoryReport.view');
const writeOffReporter: RequestHandler = (req, _res, next) =>
  req.auth && canReportWriteOffs(req.auth.role) ? next() : next(AppError.forbidden());

inventoryRouter.use(path, authenticate, (req, res, next) =>
  branchScope({
    allowAllForSuperAdmin:
      req.path === '/expiry-alerts' || req.path === '/write-offs' || req.path.startsWith('/items/serial/'),
    allowAllFor: (auth) =>
      auth.role === 'warehouse_keeper' && req.method === 'GET' && /^\/batches(\/[^/]+)?$/.test(req.path),
    otherBranchBooking: (r) => r.method === 'GET' && /^\/(stock|items)(\/|$)/.test(r.path),
  })(req, res, next),
);

inventoryRouter.get(
  `${path}/stock`,
  canViewStock,
  validate({ query: stockBalanceQuerySchema }),
  async (req: Request, res: Response) => {
    const { items, meta } = await inventoryService.stock(
      branchIdOf(req),
      validQuery(req, stockBalanceQuerySchema),
    );
    sendOk(res, items, meta);
  },
);

inventoryRouter.get(
  `${path}/expiry-alerts`,
  canViewStock,
  validate({ query: expiryAlertsQuerySchema }),
  async (req: Request, res: Response) => {
    const scope = req.auth?.role === 'warehouse_keeper' ? null : (req.branchId ?? null);
    sendOk(res, await inventoryService.expiryAlerts(scope, validQuery(req, expiryAlertsQuerySchema)));
  },
);

inventoryRouter.get(
  `${path}/report`,
  canViewStock,
  validate({ query: inventoryReportQuerySchema }),
  async (req: Request, res: Response) => {
    sendOk(res, await inventoryService.report(branchIdOf(req), validQuery(req, inventoryReportQuerySchema)));
  },
);

inventoryRouter.get(
  `${path}/products/:productId/ledger`,
  canViewStock,
  validate({ params: productParamsSchema, query: productLedgerQuerySchema }),
  async (req: Request, res: Response) => {
    const { productId } = validParams(req, productParamsSchema);
    sendOk(
      res,
      await inventoryService.productLedger(
        branchIdOf(req),
        productId,
        validQuery(req, productLedgerQuerySchema),
      ),
    );
  },
);

inventoryRouter.get(
  `${path}/batches`,
  canViewStock,
  validate({ query: batchListQuerySchema }),
  async (req: Request, res: Response) => {
    const { items, meta } = await productBatchesService.list(
      req.branchId ?? null,
      validQuery(req, batchListQuerySchema),
    );
    sendOk(res, items, meta);
  },
);

inventoryRouter.get(
  `${path}/batches/:batchId`,
  canViewStock,
  validate({ params: batchParamsSchema }),
  async (req: Request, res: Response) => {
    const { batchId } = validParams(req, batchParamsSchema);
    const scope = req.auth?.isSuperAdmin ? null : (req.branchId ?? null);
    sendOk(res, await productBatchesService.get(scope, batchId));
  },
);

inventoryRouter.get(
  `${path}/write-offs`,
  canViewStock,
  validate({ query: writeOffListQuerySchema }),
  async (req: Request, res: Response) => {
    const { items, meta } = await productBatchesService.writeOffs(
      req.branchId ?? null,
      validQuery(req, writeOffListQuerySchema),
    );
    sendOk(res, items, meta);
  },
);

inventoryRouter.post(
  `${path}/write-offs`,
  writeOffReporter,
  validate({ body: reportWriteOffsSchema }),
  async (req: Request, res: Response) => {
    sendCreated(
      res,
      await productBatchesService.reportWriteOffs(
        actorFrom(req),
        branchIdOf(req),
        validBody(req, reportWriteOffsSchema).items,
      ),
    );
  },
);

inventoryRouter.get(
  '/admin/write-offs/pending-count',
  authenticate,
  requireRole(),
  async (_req: Request, res: Response) => {
    sendOk(res, await productBatchesService.pendingWriteOffs());
  },
);

for (const action of ['approve', 'reject'] as const) {
  inventoryRouter.post(
    `/admin/write-offs/:id/${action}`,
    authenticate,
    requireRole(),
    validate({ params: idParamsSchema, body: decideWriteOffSchema }),
    async (req: Request, res: Response) => {
      sendOk(
        res,
        await productBatchesService.decideWriteOff(
          actorFrom(req),
          validParams(req, idParamsSchema).id,
          action === 'approve',
          validBody(req, decideWriteOffSchema).note,
        ),
      );
    },
  );
}

inventoryRouter.put(
  '/admin/inventory/batches/:batchId/early-dispatch',
  authenticate,
  requireRole(),
  validate({ params: batchParamsSchema, body: earlyDispatchSchema }),
  async (req: Request, res: Response) => {
    sendOk(
      res,
      await productBatchesService.setEarlyDispatch(
        actorFrom(req),
        validParams(req, batchParamsSchema).batchId,
        validBody(req, earlyDispatchSchema).allow,
      ),
    );
  },
);

inventoryRouter.post(
  `${path}/batches/:batchId/write-off`,
  writeOffReporter,
  validate({ params: batchParamsSchema, body: writeOffSchema }),
  async (req: Request, res: Response) => {
    const { batchId } = validParams(req, batchParamsSchema);
    sendOk(
      res,
      await productBatchesService.writeOff(
        actorFrom(req),
        branchIdOf(req),
        batchId,
        validBody(req, writeOffSchema),
      ),
    );
  },
);

const canFindPieces = requirePermission(
  'stock.view',
  'inventoryReport.view',
  'sales.create',
  'returns.create',
);

inventoryRouter.get(
  `${path}/items`,
  canFindPieces,
  validate({ query: inventoryItemListQuerySchema }),
  async (req: Request, res: Response) => {
    const { items, meta } = await inventoryItemsService.list(
      branchIdOf(req),
      validQuery(req, inventoryItemListQuerySchema),
    );
    sendOk(res, items, meta);
  },
);

inventoryRouter.get(
  `${path}/items/batches`,
  canFindPieces,
  validate({ query: labelBatchListQuerySchema }),
  async (req: Request, res: Response) => {
    const { items, meta } = await inventoryItemsService.batches(
      branchIdOf(req),
      validQuery(req, labelBatchListQuerySchema),
    );
    sendOk(res, items, meta);
  },
);

inventoryRouter.post(
  `${path}/items/register`,
  requirePermission('stock.create'),
  validate({ body: registerLabelsSchema }),
  async (req: Request, res: Response) => {
    sendCreated(
      res,
      await inventoryItemsService.registerExisting(
        actorFrom(req),
        branchIdOf(req),
        validBody(req, registerLabelsSchema),
      ),
    );
  },
);

inventoryRouter.get(
  `${path}/items/serial/:serial`,
  canFindPieces,
  validate({ params: serialParamsSchema }),
  async (req: Request, res: Response) => {
    const { serial } = validParams(req, serialParamsSchema);
    const everywhere = req.query.scope === 'all' && actorFrom(req).role === 'super_admin';
    sendOk(res, await inventoryItemsService.get(everywhere ? null : branchIdOf(req), { serial }));
  },
);

inventoryRouter.get(
  `${path}/items/:itemId`,
  canFindPieces,
  validate({ params: itemParamsSchema }),
  async (req: Request, res: Response) => {
    const { itemId } = validParams(req, itemParamsSchema);
    sendOk(res, await inventoryItemsService.get(branchIdOf(req), { id: itemId }));
  },
);

inventoryRouter.get(
  `${path}/products/:productId/serials`,
  canViewStock,
  validate({ params: productSerialParamsSchema }),
  async (req: Request, res: Response) => {
    const { productId } = validParams(req, productSerialParamsSchema);
    sendOk(res, await inventoryItemsService.summary(branchIdOf(req), productId));
  },
);
