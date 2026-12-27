import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { sendOk } from '../../lib/http';
import { branchIdOf } from '../../lib/request';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { requirePermission } from '../../middleware/requirePermission';
import { requireRole } from '../../middleware/requireRole';
import { validate, validParams, validQuery } from '../../middleware/validate';
import {
  patientActivityParamsSchema,
  patientActivityQuerySchema,
  patientActivitySearchSchema,
} from './patient-activity.schemas';
import { doctorsService } from '../doctors/doctors.service';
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

patientActivityRouter.get(
  '/branch/patient-activity/:patientId',
  authenticate,
  branchScope(),
  requirePermission('prescriptions.view', 'appointments.view'),
  validate({ params: patientActivityParamsSchema, query: patientActivityQuerySchema }),
  async (req, res) => {
    const { patientId } = validParams(req, patientActivityParamsSchema);
    const { category } = validQuery(req, patientActivityQuerySchema);
    const viewer = await doctorsService.viewer(actorFrom(req), branchIdOf(req));
    sendOk(
      res,
      await patientActivityService.activity(patientId, category, {
        branchId: viewer.branchId,
        doctorId: viewer.doctorId,
      }),
    );
  },
);
