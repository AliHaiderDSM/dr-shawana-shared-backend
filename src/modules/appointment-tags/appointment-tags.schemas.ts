import { z } from 'zod';
import { dataEnvelope, errorResponses, idParamsSchema, jsonContent } from '../../lib/http';
import { bearerAuth, registry } from '../../lib/openapi';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex colour like #2563eb');

export const createTagSchema = registry.register(
  'CreateAppointmentTag',
  z.object({
    name: z.string().trim().min(1).max(100),
    color: hexColor.optional(),
  }),
);

export const assignTagSchema = registry.register(
  'AssignAppointmentTag',
  z
    .object({
      appointmentId: z.uuid(),
      tagId: z.uuid().optional(),
      name: z.string().trim().min(1).max(100).optional(),
      color: hexColor.optional(),
    })
    .refine((v) => Boolean(v.tagId) || Boolean(v.name), {
      message: 'Provide an existing tagId or a new tag name',
    }),
);

export const tagListQuerySchema = z.object({
  appointmentId: z.uuid().optional(),
});

export const tagAppointmentParamsSchema = z.object({
  id: z.uuid(),
  appointmentId: z.uuid(),
});

export const appointmentTagSchema = registry.register(
  'AppointmentTag',
  z.object({
    id: z.uuid(),
    name: z.string(),
    color: z.string(),
    appointmentCount: z.number().int(),
    hasAppointment: z.boolean().optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
);

export const taggedAppointmentSchema = registry.register(
  'TaggedAppointment',
  z.object({
    id: z.uuid(),
    appointmentNo: z.number().int(),
    repeatNo: z.number().int().nullable(),
    date: z.string(),
    status: z.string(),
    visitType: z.string(),
    mode: z.string(),
    patientId: z.uuid(),
    patientName: z.string(),
    patientNo: z.number().int().nullable(),
    doctorName: z.string().nullable(),
  }),
);

export const appointmentTagDetailSchema = registry.register(
  'AppointmentTagDetail',
  z.object({
    id: z.uuid(),
    name: z.string(),
    color: z.string(),
    appointmentCount: z.number().int(),
    appointments: z.array(taggedAppointmentSchema),
  }),
);

export type CreateTagInput = z.output<typeof createTagSchema>;
export type AssignTagInput = z.output<typeof assignTagSchema>;

const branch = { tags: ['Branch: appointment tags'], security: [{ [bearerAuth.name]: [] }] };

registry.registerPath({
  ...branch,
  method: 'get',
  path: '/branch/appointment-tags',
  summary: 'List appointment tags of the branch with appointment counts',
  request: { query: tagListQuerySchema },
  responses: {
    200: { description: 'Tags', ...jsonContent(dataEnvelope(z.array(appointmentTagSchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...branch,
  method: 'post',
  path: '/branch/appointment-tags',
  summary: 'Create an appointment tag',
  request: { body: jsonContent(createTagSchema) },
  responses: {
    201: { description: 'Created', ...jsonContent(dataEnvelope(appointmentTagSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...branch,
  method: 'post',
  path: '/branch/appointment-tags/assign',
  summary: 'Add an appointment to an existing tag or a new tag by name',
  request: { body: jsonContent(assignTagSchema) },
  responses: {
    200: { description: 'Tag', ...jsonContent(dataEnvelope(appointmentTagSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...branch,
  method: 'get',
  path: '/branch/appointment-tags/{id}',
  summary: 'An appointment tag with its appointments',
  request: { params: idParamsSchema },
  responses: {
    200: { description: 'Tag', ...jsonContent(dataEnvelope(appointmentTagDetailSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...branch,
  method: 'delete',
  path: '/branch/appointment-tags/{id}',
  summary: 'Delete an appointment tag',
  request: { params: idParamsSchema },
  responses: { 204: { description: 'Deleted' }, ...errorResponses },
});

registry.registerPath({
  ...branch,
  method: 'delete',
  path: '/branch/appointment-tags/{id}/appointments/{appointmentId}',
  summary: 'Remove an appointment from a tag',
  request: { params: tagAppointmentParamsSchema },
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});
