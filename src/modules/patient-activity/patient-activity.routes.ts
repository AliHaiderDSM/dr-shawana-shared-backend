import { Router } from 'express';
import { sendOk } from '../../lib/http';
import { authenticate } from '../../middleware/auth';
import { requireRole } from '../../middleware/requireRole';
import { validate, validParams, validQuery } from '../../middleware/validate';
import {
  patientActivityParamsSchema,
  patientActivityQuerySchema,
  patientActivitySearchSchema,
} from './patient-activity.schemas';
import { patientActivityService } from './patient-activity.service';

export const patientActivityRouter = Router();

const path = '/admin/patient-activity';

patientActivityRouter.get(
  path,
  authenticate,
  requireRole(),
  validate({ query: patientActivitySearchSchema }),
  async (req, res) => {
    const { search } = validQuery(req, patientActivitySearchSchema);
    sendOk(res, await patientActivityService.search(search));
  },
);

patientActivityRouter.get(
  `${path}/:patientId`,
  authenticate,
  requireRole(),
  validate({ params: patientActivityParamsSchema, query: patientActivityQuerySchema }),
  async (req, res) => {
    const { patientId } = validParams(req, patientActivityParamsSchema);
    const { category } = validQuery(req, patientActivityQuerySchema);
    sendOk(res, await patientActivityService.activity(patientId, category));
  },
);
