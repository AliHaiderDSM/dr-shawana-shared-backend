import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { sendCreated, sendOk } from '../../lib/http';
import { authenticate } from '../../middleware/auth';
import { requirePermission } from '../../middleware/requirePermission';
import { validate, validBody, validQuery } from '../../middleware/validate';
import { citiesQuerySchema, createCitySchema } from './cities.schemas';
import { citiesService } from './cities.service';

export const citiesRouter = Router();

const path = '/branch/cities';

citiesRouter.get(
  path,
  authenticate,
  requirePermission('patients.view'),
  validate({ query: citiesQuerySchema }),
  async (req, res) => {
    const { country, q } = validQuery(req, citiesQuerySchema);
    sendOk(res, await citiesService.list(country, q));
  },
);

citiesRouter.post(
  path,
  authenticate,
  requirePermission('patients.create', 'patients.update'),
  validate({ body: createCitySchema }),
  async (req, res) => {
    const { country, name } = validBody(req, createCitySchema);
    sendCreated(res, await citiesService.create(actorFrom(req), country, name));
  },
);
