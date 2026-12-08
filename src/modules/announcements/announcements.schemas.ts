import { z } from 'zod';
import { dataEnvelope, errorResponses, idParamsSchema, jsonContent } from '../../lib/http';
import { bearerAuth, registry } from '../../lib/openapi';
import { multipartImage } from '../../lib/openapi-crud';
import { ANNOUNCEMENT_AUDIENCES } from './announcement.entity';

const audienceEnum = z.enum(ANNOUNCEMENT_AUDIENCES);

export const createAnnouncementSchema = registry.register(
  'CreateAnnouncement',
  z.object({
    title: z.string().trim().min(2).max(200),
    body: z.string().trim().min(1).max(2000),
    audience: audienceEnum,
    ctaLabel: z.string().trim().max(100).nullable().optional(),
    ctaUrl: z.string().trim().url().max(2000).nullable().optional(),
    startsAt: z.coerce.date().nullable().optional(),
    endsAt: z.coerce.date().nullable().optional(),
    isActive: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(100000).optional(),
    showCount: z.number().int().min(1).max(20).optional(),
  }),
);

export const updateAnnouncementSchema = registry.register(
  'UpdateAnnouncement',
  z.object({
    title: z.string().trim().min(2).max(200).optional(),
    body: z.string().trim().min(1).max(2000).optional(),
    audience: audienceEnum.optional(),
    ctaLabel: z.string().trim().max(100).nullable().optional(),
    ctaUrl: z.string().trim().url().max(2000).nullable().optional(),
    startsAt: z.coerce.date().nullable().optional(),
    endsAt: z.coerce.date().nullable().optional(),
    isActive: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(100000).optional(),
    showCount: z.number().int().min(1).max(20).optional(),
  }),
);

export const announcementSchema = registry.register(
  'Announcement',
  z.object({
    id: z.uuid(),
    title: z.string(),
    body: z.string(),
    imageUrl: z.string().nullable(),
    audience: audienceEnum,
    ctaLabel: z.string().nullable(),
    ctaUrl: z.string().nullable(),
    startsAt: z.iso.datetime().nullable(),
    endsAt: z.iso.datetime().nullable(),
    isActive: z.boolean(),
    sortOrder: z.number().int(),
    showCount: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
);

export const appAnnouncementSchema = registry.register(
  'AppAnnouncement',
  z.object({
    id: z.uuid(),
    title: z.string(),
    body: z.string(),
    imageUrl: z.string().nullable(),
    ctaLabel: z.string().nullable(),
    ctaUrl: z.string().nullable(),
    showCount: z.number().int(),
    updatedAt: z.iso.datetime(),
  }),
);

export type CreateAnnouncementInput = z.output<typeof createAnnouncementSchema>;
export type UpdateAnnouncementInput = z.output<typeof updateAnnouncementSchema>;

const admin = { tags: ['Super Admin: announcements'], security: [{ [bearerAuth.name]: [] }] };

registry.registerPath({
  ...admin,
  method: 'get',
  path: '/admin/announcements',
  summary: 'List all announcements (marketing popups), newest first',
  responses: {
    200: { description: 'Announcements', ...jsonContent(dataEnvelope(z.array(announcementSchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...admin,
  method: 'post',
  path: '/admin/announcements',
  summary: 'Create an announcement',
  request: { body: jsonContent(createAnnouncementSchema) },
  responses: {
    201: { description: 'Created', ...jsonContent(dataEnvelope(announcementSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...admin,
  method: 'patch',
  path: '/admin/announcements/{id}',
  summary: 'Update an announcement',
  request: { params: idParamsSchema, body: jsonContent(updateAnnouncementSchema) },
  responses: {
    200: { description: 'Updated', ...jsonContent(dataEnvelope(announcementSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...admin,
  method: 'post',
  path: '/admin/announcements/{id}/image',
  summary: 'Upload or replace the announcement image (multipart field: image)',
  request: { params: idParamsSchema, body: multipartImage },
  responses: {
    200: { description: 'Updated', ...jsonContent(dataEnvelope(announcementSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...admin,
  method: 'delete',
  path: '/admin/announcements/{id}',
  summary: 'Delete an announcement',
  request: { params: idParamsSchema },
  responses: { 204: { description: 'Deleted' }, ...errorResponses },
});

registry.registerPath({
  tags: ['Patient app'],
  security: [{ [bearerAuth.name]: [] }],
  method: 'get',
  path: '/patient/announcements',
  summary: 'Active marketing popups for the patient app',
  responses: {
    200: { description: 'Announcements', ...jsonContent(dataEnvelope(z.array(appAnnouncementSchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  tags: ['Doctor app'],
  security: [{ [bearerAuth.name]: [] }],
  method: 'get',
  path: '/doctor/announcements',
  summary: 'Active marketing popups for the doctor app',
  responses: {
    200: { description: 'Announcements', ...jsonContent(dataEnvelope(z.array(appAnnouncementSchema))) },
    ...errorResponses,
  },
});
