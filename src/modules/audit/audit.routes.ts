import { Router } from 'express';
import { sendOk } from '../../lib/http';
import { authenticate } from '../../middleware/auth';
import { requireRole } from '../../middleware/requireRole';
import { validate, validQuery } from '../../middleware/validate';
import { auditLogsService } from './audit-logs.service';
import { auditListQuerySchema } from './audit.schemas';

export const auditRouter = Router();

auditRouter.use('/admin/audit-logs', authenticate, requireRole('super_admin'));

auditRouter.get('/admin/audit-logs/filters', async (_req, res) => {
  sendOk(res, await auditLogsService.filters());
});

auditRouter.get('/admin/audit-logs', validate({ query: auditListQuerySchema }), async (req, res) => {
  const { items, meta } = await auditLogsService.list(validQuery(req, auditListQuerySchema));
  sendOk(res, items, meta);
});
