import { Router } from 'express';
import { idempotent } from '../../middleware/idempotency';
import { actorFrom } from '../../lib/actor';
import { idParamsSchema, sendCreated, sendNoContent, sendOk } from '../../lib/http';
import { branchIdOf, idOf } from '../../lib/request';
import { documentsUpload, jsonDataField, uploadedFiles } from '../../lib/upload';
import { REPLACEMENT_ROLES } from '../../lib/permissions';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { requirePermission } from '../../middleware/requirePermission';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody, validParams, validQuery } from '../../middleware/validate';
import {
  createReturnSchema,
  decideReturnItemSchema,
  labDecisionSchema,
  labItemParamsSchema,
  labReturnsQuerySchema,
  resolveItemSchema,
  returnItemParamsSchema,
  returnListQuerySchema,
  saleParamsSchema,
  setRefundSchema,
} from './returns.schemas';
import { createReplacementSchema } from './replacements.schemas';
import { replacementsService } from './replacements.service';
import { returnsService } from './returns.service';

export const returnsRouter = Router();

const path = '/branch/returns';
const labPath = '/branch/lab-returns';

returnsRouter.get(
  labPath,
  authenticate,
  requireRole('lab_officer'),
  validate({ query: labReturnsQuerySchema }),
  async (req, res) => {
    sendOk(res, await returnsService.labList(validQuery(req, labReturnsQuerySchema)));
  },
);

returnsRouter.post(
  `${labPath}/:itemId/decide`,
  authenticate,
  requireRole('lab_officer'),
  validate({ params: labItemParamsSchema, body: labDecisionSchema }),
  async (req, res) => {
    const { itemId } = validParams(req, labItemParamsSchema);
    sendOk(res, await returnsService.labDecide(actorFrom(req), itemId, validBody(req, labDecisionSchema)));
  },
);
const byId = validate({ params: idParamsSchema });
const can = (action: 'view' | 'create' | 'update' | 'delete') => requirePermission(`returns.${action}`);

returnsRouter.use(path, authenticate, (req, res, next) =>
  branchScope({
    allowAllForSuperAdmin: req.method === 'GET' && !req.path.startsWith('/sale/'),
  })(req, res, next),
);

returnsRouter.get(path, can('view'), validate({ query: returnListQuerySchema }), async (req, res) => {
  const { items, meta } = await returnsService.list(
    req.branchId ?? null,
    validQuery(req, returnListQuerySchema),
  );
  sendOk(res, items, meta);
});

returnsRouter.get(
  `${path}/sale/:saleId/returnable`,
  requirePermission('returns.view', 'returns.create'),
  validate({ params: saleParamsSchema }),
  async (req, res) => {
    const { saleId } = validParams(req, saleParamsSchema);
    sendOk(res, await returnsService.returnable(branchIdOf(req), saleId));
  },
);

returnsRouter.post(
  path,
  can('create'),
  idempotent('return-create'),
  validate({ body: createReturnSchema }),
  async (req, res) => {
    sendCreated(
      res,
      await returnsService.create(actorFrom(req), branchIdOf(req), validBody(req, createReturnSchema)),
    );
  },
);

returnsRouter.post(
  `${path}/:id/replacements`,
  requireRole(...REPLACEMENT_ROLES),
  idempotent('replacement-create'),
  validate({ params: idParamsSchema }),
  documentsUpload('files'),
  jsonDataField,
  validate({ body: createReplacementSchema }),
  async (req, res) => {
    sendCreated(
      res,
      await replacementsService.createForReturn(
        actorFrom(req),
        branchIdOf(req),
        idOf(req),
        validBody(req, createReplacementSchema),
        uploadedFiles(req),
      ),
    );
  },
);

returnsRouter.get(`${path}/:id`, can('view'), byId, async (req, res) => {
  sendOk(res, await returnsService.get(req.branchId ?? null, idOf(req)));
});

returnsRouter.post(
  `${path}/:id/items/:itemId/resolve`,
  can('update'),
  validate({ params: returnItemParamsSchema, body: resolveItemSchema }),
  async (req, res) => {
    const { id, itemId } = validParams(req, returnItemParamsSchema);
    sendOk(
      res,
      await returnsService.resolveItem(
        actorFrom(req),
        branchIdOf(req),
        id,
        itemId,
        validBody(req, resolveItemSchema),
      ),
    );
  },
);

returnsRouter.put(
  `${path}/:id/refund`,
  requirePermission('returns.update', 'returns.create'),
  validate({ params: idParamsSchema, body: setRefundSchema }),
  async (req, res) => {
    const { refund } = validBody(req, setRefundSchema);
    sendOk(res, await returnsService.setRefund(actorFrom(req), branchIdOf(req), idOf(req), refund));
  },
);

returnsRouter.delete(
  `${path}/:id/items/:itemId`,
  can('delete'),
  validate({ params: returnItemParamsSchema }),
  async (req, res) => {
    const { id, itemId } = validParams(req, returnItemParamsSchema);
    const saved = await returnsService.removeNotReceived(actorFrom(req), branchIdOf(req), id, itemId);
    if (saved) sendOk(res, saved);
    else sendNoContent(res);
  },
);

returnsRouter.delete(`${path}/:id`, can('delete'), byId, async (req, res) => {
  await returnsService.remove(actorFrom(req), branchIdOf(req), idOf(req));
  sendNoContent(res);
});

for (const action of ['approve', 'reject'] as const) {
  returnsRouter.post(
    `/admin/returns/:id/items/:itemId/${action}`,
    authenticate,
    requireRole(),
    validate({ params: returnItemParamsSchema, body: decideReturnItemSchema }),
    async (req, res) => {
      const { id, itemId } = validParams(req, returnItemParamsSchema);
      sendOk(
        res,
        await returnsService.decideProposal(
          actorFrom(req),
          null,
          id,
          itemId,
          action === 'approve',
          validBody(req, decideReturnItemSchema).note,
        ),
      );
    },
  );
}

for (const action of ['approve', 'reject'] as const) {
  returnsRouter.post(
    `${path}/:id/items/:itemId/${action}`,
    requireRole('branch_admin'),
    validate({ params: returnItemParamsSchema, body: decideReturnItemSchema }),
    async (req, res) => {
      const { id, itemId } = validParams(req, returnItemParamsSchema);
      sendOk(
        res,
        await returnsService.decideProposal(
          actorFrom(req),
          branchIdOf(req),
          id,
          itemId,
          action === 'approve',
          validBody(req, decideReturnItemSchema).note,
        ),
      );
    },
  );
}
