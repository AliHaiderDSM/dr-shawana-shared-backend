import { Router } from 'express';
import { actorFrom } from '../../lib/actor';
import { idParamsSchema, sendCreated, sendNoContent, sendOk } from '../../lib/http';
import { idOf } from '../../lib/request';
import { imageUpload, requireFile } from '../../lib/upload';
import { authenticate } from '../../middleware/auth';
import { requireRole } from '../../middleware/requireRole';
import { validate, validBody } from '../../middleware/validate';
import { announcementsService } from './announcements.service';
import { createAnnouncementSchema, updateAnnouncementSchema } from './announcements.schemas';

export const announcementsRouter = Router();

announcementsRouter.use('/admin/announcements', authenticate, requireRole('super_admin'));

announcementsRouter.get('/admin/announcements', async (_req, res) => {
  sendOk(res, await announcementsService.adminList());
});

announcementsRouter.post(
  '/admin/announcements',
  validate({ body: createAnnouncementSchema }),
  async (req, res) => {
    sendCreated(res, await announcementsService.create(actorFrom(req), validBody(req, createAnnouncementSchema)));
  },
);

announcementsRouter.patch(
  '/admin/announcements/:id',
  validate({ params: idParamsSchema, body: updateAnnouncementSchema }),
  async (req, res) => {
    sendOk(
      res,
      await announcementsService.update(actorFrom(req), idOf(req), validBody(req, updateAnnouncementSchema)),
    );
  },
);

announcementsRouter.post(
  '/admin/announcements/:id/image',
  validate({ params: idParamsSchema }),
  imageUpload('image'),
  async (req, res) => {
    sendOk(res, await announcementsService.uploadImage(actorFrom(req), idOf(req), requireFile(req)));
  },
);

announcementsRouter.delete(
  '/admin/announcements/:id',
  validate({ params: idParamsSchema }),
  async (req, res) => {
    await announcementsService.remove(actorFrom(req), idOf(req));
    sendNoContent(res);
  },
);
