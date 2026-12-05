import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { sendOk } from '../../lib/http';
import { logger } from '../../lib/logger';
import { authenticate } from '../../middleware/auth';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody, validQuery } from '../../middleware/validate';
import { appVersionService } from './app-version.service';
import { reportVersionQuerySchema, updateAppVersionSchema } from './app-version.schemas';

export const appVersionRouter = Router();

appVersionRouter.get('/app/version', validate({ query: reportVersionQuerySchema }), async (req, res) => {
  const query = validQuery(req, reportVersionQuerySchema);
  if (query.current) {
    try {
      await appVersionService.report({ version: query.current, platform: query.platform });
    } catch (error) {
      logger.warn({ err: error }, 'failed to record app version');
    }
  }
  sendOk(res, await appVersionService.get());
});

appVersionRouter.use('/admin/app-version', authenticate, requireRole('super_admin'));

appVersionRouter.get('/admin/app-version/known-versions', async (_req, res) => {
  sendOk(res, await appVersionService.knownVersions());
});

appVersionRouter.get('/admin/app-version', async (_req, res) => {
  sendOk(res, await appVersionService.get());
});

appVersionRouter.put('/admin/app-version', validate({ body: updateAppVersionSchema }), async (req, res) => {
  sendOk(res, await appVersionService.update(actorFrom(req), validBody(req, updateAppVersionSchema)));
});
