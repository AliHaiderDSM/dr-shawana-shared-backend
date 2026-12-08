import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { idParamsSchema, sendCreated, sendNoContent, sendOk } from '../../lib/http';
import { branchIdOf, idOf } from '../../lib/request';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { requirePermission } from '../../middleware/requirePermission';
import { validate, validBody, validParams, validQuery } from '../../middleware/validate';
import { appointmentTagsService } from './appointment-tags.service';
import {
  assignTagSchema,
  createTagSchema,
  tagAppointmentParamsSchema,
  tagListQuerySchema,
} from './appointment-tags.schemas';

export const appointmentTagsRouter = Router();

const path = '/branch/appointment-tags';
const can = (action: 'view' | 'create' | 'update' | 'delete') =>
  requirePermission(`appointmentTags.${action}`);

appointmentTagsRouter.use(path, authenticate, branchScope());

appointmentTagsRouter.get(path, can('view'), validate({ query: tagListQuerySchema }), async (req, res) => {
  const { appointmentId } = validQuery(req, tagListQuerySchema);
  sendOk(res, await appointmentTagsService.list(branchIdOf(req), appointmentId));
});

appointmentTagsRouter.post(path, can('create'), validate({ body: createTagSchema }), async (req, res) => {
  sendCreated(
    res,
    await appointmentTagsService.create(actorFrom(req), branchIdOf(req), validBody(req, createTagSchema).name),
  );
});

appointmentTagsRouter.post(
  `${path}/assign`,
  can('create'),
  validate({ body: assignTagSchema }),
  async (req, res) => {
    sendOk(
      res,
      await appointmentTagsService.assign(actorFrom(req), branchIdOf(req), validBody(req, assignTagSchema)),
    );
  },
);

appointmentTagsRouter.get(
  `${path}/:id`,
  can('view'),
  validate({ params: idParamsSchema }),
  async (req, res) => {
    sendOk(res, await appointmentTagsService.detail(branchIdOf(req), idOf(req)));
  },
);

appointmentTagsRouter.delete(
  `${path}/:id/appointments/:appointmentId`,
  can('update'),
  validate({ params: tagAppointmentParamsSchema }),
  async (req, res) => {
    const { id, appointmentId } = validParams(req, tagAppointmentParamsSchema);
    await appointmentTagsService.unlink(branchIdOf(req), id, appointmentId);
    sendNoContent(res);
  },
);

appointmentTagsRouter.delete(
  `${path}/:id`,
  can('delete'),
  validate({ params: idParamsSchema }),
  async (req, res) => {
    await appointmentTagsService.remove(actorFrom(req), branchIdOf(req), idOf(req));
    sendNoContent(res);
  },
);
