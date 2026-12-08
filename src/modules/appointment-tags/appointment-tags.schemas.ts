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
      patientId: z.uuid(),
      tagId: z.uuid().optional(),
      name: z.string().trim().min(1).max(100).optional(),
      color: hexColor.optional(),
    })
    .refine((v) => Boolean(v.tagId) || Boolean(v.name), {
      message: 'Provide an existing tagId or a new tag name',
    }),
);

export const updateTagSchema = registry.register(
  'UpdateAppointmentTag',
  z
    .object({
      name: z.string().trim().min(1).max(100).optional(),
      color: hexColor.optional(),
    })
    .refine((v) => v.name !== undefined || v.color !== undefined, {
      message: 'Provide a name or a colour to update',
    }),
);

export const tagListQuerySchema = z.object({
  patientId: z.uuid().optional(),
});

export const tagPatientParamsSchema = z.object({
  id: z.uuid(),
  patientId: z.uuid(),
});

export const appointmentTagSchema = registry.register(
  'AppointmentTag',
  z.object({
    id: z.uuid(),
    name: z.string(),
    color: z.string(),
    patientCount: z.number().int(),
    hasPatient: z.boolean().optional(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
);

export const taggedPatientSchema = registry.register(
  'TaggedPatient',
  z.object({
    id: z.uuid(),
    patientNo: z.number().int().nullable(),
    name: z.string(),
    phone: z.string(),
    city: z.string(),
    age: z.number().int().nullable(),
    visits: z.number().int(),
    lastVisit: z.string().nullable(),
  }),
);

export const appointmentTagDetailSchema = registry.register(
  'AppointmentTagDetail',
  z.object({
    id: z.uuid(),
    name: z.string(),
    color: z.string(),
    patientCount: z.number().int(),
    patients: z.array(taggedPatientSchema),
  }),
);

export type CreateTagInput = z.output<typeof createTagSchema>;
export type AssignTagInput = z.output<typeof assignTagSchema>;
export type UpdateTagInput = z.output<typeof updateTagSchema>;

const branch = { tags: ['Branch: appointment tags'], security: [{ [bearerAuth.name]: [] }] };

registry.registerPath({
  ...branch,
  method: 'get',
  path: '/branch/appointment-tags',
  summary: 'List appointment tags of the branch with patient counts',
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
  summary: 'Add a patient to an existing tag or a new tag by name',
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
  summary: 'An appointment tag with its patients',
  request: { params: idParamsSchema },
  responses: {
    200: { description: 'Tag', ...jsonContent(dataEnvelope(appointmentTagDetailSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...branch,
  method: 'patch',
  path: '/branch/appointment-tags/{id}',
  summary: 'Rename an appointment tag or change its colour',
  request: { params: idParamsSchema, body: jsonContent(updateTagSchema) },
  responses: {
    200: { description: 'Updated', ...jsonContent(dataEnvelope(appointmentTagSchema)) },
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
  path: '/branch/appointment-tags/{id}/patients/{patientId}',
  summary: 'Remove a patient from a tag',
  request: { params: tagPatientParamsSchema },
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});
