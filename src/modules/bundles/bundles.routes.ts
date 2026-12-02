import { Router, type Request, type Response } from 'express';
import { actorFrom } from '../../lib/actor';
import { mountBranchCrud } from '../../lib/crud';
import { sendOk } from '../../lib/http';
import { branchIdOf, idOf } from '../../lib/request';
import { imageUpload, requireFile } from '../../lib/upload';
import { requirePermission } from '../../middleware/requirePermission';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody } from '../../middleware/validate';
import {
  bundleListQuerySchema,
  createBundleSchema,
  shareBundleSchema,
  updateBundleSchema,
} from './bundles.schemas';
import { bundlesService } from './bundles.service';

export const bundlesRouter = Router();

const path = '/branch/bundles';

async function uploadImage(req: Request, res: Response) {
  sendOk(res, await bundlesService.uploadImage(actorFrom(req), branchIdOf(req), idOf(req), requireFile(req)));
}

async function share(req: Request, res: Response) {
  const body = validBody(req, shareBundleSchema);
  sendOk(res, await bundlesService.shareToBranches(actorFrom(req), branchIdOf(req), idOf(req), body.branchIds));
}

mountBranchCrud(bundlesRouter, {
  path,
  module: 'bundles',
  service: bundlesService,
  schemas: { list: bundleListQuerySchema, create: createBundleSchema, update: updateBundleSchema },
  extraItemRoutes: (byId) => {
    bundlesRouter.post(
      `${path}/:id/image`,
      requirePermission('bundles.update'),
      byId,
      imageUpload('image'),
      uploadImage,
    );
    bundlesRouter.post(
      `${path}/:id/share`,
      requireRole('super_admin'),
      byId,
      validate({ body: shareBundleSchema }),
      share,
    );
  },
});
