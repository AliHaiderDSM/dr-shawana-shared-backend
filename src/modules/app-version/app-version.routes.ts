import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { sendOk } from '../../lib/http';
import { authenticate } from '../../middleware/auth';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody } from '../../middleware/validate';
import { appVersionService } from './app-version.service';
import { updateAppVersionSchema } from './app-version.schemas';

export const appVersionRouter = Router();

appVersionRouter.get('/app/version', async (_req, res) => {
  sendOk(res, await appVersionService.get());
});

appVersionRouter.use('/admin/app-version', authenticate, requireRole('super_admin'));

appVersionRouter.get('/admin/app-version', async (_req, res) => {
  sendOk(res, await appVersionService.get());
});

appVersionRouter.put('/admin/app-version', validate({ body: updateAppVersionSchema }), async (req, res) => {
  sendOk(res, await appVersionService.update(actorFrom(req), validBody(req, updateAppVersionSchema)));
});
