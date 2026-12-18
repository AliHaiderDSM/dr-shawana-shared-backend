import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { sendCreated, sendOk } from '../../lib/http';
import { authenticate } from '../../middleware/auth';
import { requirePermission } from '../../middleware/requirePermission';
import { validate, validBody } from '../../middleware/validate';
import { createOccupationSchema } from './occupations.schemas';
import { occupationsService } from './occupations.service';

export const occupationsRouter = Router();

const path = '/branch/occupations';

occupationsRouter.get(path, authenticate, requirePermission('consultations.view'), async (_req, res) => {
  sendOk(res, await occupationsService.list());
});

occupationsRouter.post(
  path,
  authenticate,
  requirePermission('consultations.update'),
  validate({ body: createOccupationSchema }),
  async (req, res) => {
    const { name } = validBody(req, createOccupationSchema);
    sendCreated(res, await occupationsService.create(actorFrom(req), name));
  },
);
