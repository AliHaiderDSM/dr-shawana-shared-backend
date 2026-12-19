import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { idParamsSchema, sendNoContent, sendOk } from '../../lib/http';
import { idOf } from '../../lib/request';
import { authenticate } from '../../middleware/auth';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody, validParams, validQuery } from '../../middleware/validate';
import {
  addVisitingDoctorSchema,
  visitingDoctorPeriodSchema,
  visitingDoctorSalesQuerySchema,
  visitInputSchema,
  visitParamsSchema,
} from './visiting-doctors.schemas';
import { visitingDoctorsService } from './visiting-doctors.service';

export const visitingDoctorsRouter = Router();

const path = '/admin/visiting-doctors';

visitingDoctorsRouter.use(path, authenticate, requireRole());

visitingDoctorsRouter.get(path, async (_req, res) => {
  sendOk(res, await visitingDoctorsService.list());
});

visitingDoctorsRouter.post(path, validate({ body: addVisitingDoctorSchema }), async (req, res) => {
  await visitingDoctorsService.add(actorFrom(req), validBody(req, addVisitingDoctorSchema).doctorId);
  sendOk(res, await visitingDoctorsService.list());
});

visitingDoctorsRouter.delete(`${path}/:id`, validate({ params: idParamsSchema }), async (req, res) => {
  await visitingDoctorsService.remove(actorFrom(req), idOf(req));
  sendNoContent(res);
});

visitingDoctorsRouter.post(
  `${path}/:id/visits`,
  validate({ params: idParamsSchema, body: visitInputSchema }),
  async (req, res) => {
    await visitingDoctorsService.saveVisit(actorFrom(req), idOf(req), validBody(req, visitInputSchema));
    sendOk(res, await visitingDoctorsService.list());
  },
);

visitingDoctorsRouter.put(
  `${path}/:id/visits/:visitId`,
  validate({ params: visitParamsSchema, body: visitInputSchema }),
  async (req, res) => {
    const { id, visitId } = validParams(req, visitParamsSchema);
    await visitingDoctorsService.saveVisit(actorFrom(req), id, validBody(req, visitInputSchema), visitId);
    sendOk(res, await visitingDoctorsService.list());
  },
);

visitingDoctorsRouter.delete(
  `${path}/:id/visits/:visitId`,
  validate({ params: visitParamsSchema }),
  async (req, res) => {
    const { id, visitId } = validParams(req, visitParamsSchema);
    await visitingDoctorsService.removeVisit(actorFrom(req), id, visitId);
    sendNoContent(res);
  },
);

visitingDoctorsRouter.get(
  `${path}/:id/summary`,
  validate({ params: idParamsSchema, query: visitingDoctorPeriodSchema }),
  async (req, res) => {
    sendOk(res, await visitingDoctorsService.summary(idOf(req), validQuery(req, visitingDoctorPeriodSchema)));
  },
);

visitingDoctorsRouter.get(
  `${path}/:id/sales`,
  validate({ params: idParamsSchema, query: visitingDoctorSalesQuerySchema }),
  async (req, res) => {
    const { items, meta } = await visitingDoctorsService.sales(
      idOf(req),
      validQuery(req, visitingDoctorSalesQuerySchema),
    );
    sendOk(res, items, meta);
  },
);
