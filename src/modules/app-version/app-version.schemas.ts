import { z } from 'zod';
import { dataEnvelope, errorResponses, jsonContent } from '../../lib/http';
import { bearerAuth, registry } from '../../lib/openapi';

const versionString = z
  .string()
  .trim()
  .regex(/^\d+\.\d+\.\d+$/, 'Use a version like 1.0.2');

export const updateAppVersionSchema = registry.register(
  'UpdateAppVersion',
  z.object({
    latestVersion: versionString,
    minSupportedVersion: versionString,
    androidUrl: z.string().trim().url().max(500),
    iosUrl: z.string().trim().url().max(500).nullable().optional(),
    message: z.string().trim().max(500).nullable().optional(),
  }),
);

export const appVersionSchema = registry.register(
  'AppVersion',
  z.object({
    latestVersion: z.string(),
    minSupportedVersion: z.string(),
    androidUrl: z.string(),
    iosUrl: z.string().nullable(),
    message: z.string().nullable(),
  }),
);

export type UpdateAppVersionInput = z.output<typeof updateAppVersionSchema>;

const admin = { tags: ['Super Admin: app version'], security: [{ [bearerAuth.name]: [] }] };

registry.registerPath({
  ...admin,
  method: 'get',
  path: '/admin/app-version',
  summary: 'Get the app update settings',
  responses: {
    200: { description: 'App version settings', ...jsonContent(dataEnvelope(appVersionSchema.nullable())) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...admin,
  method: 'put',
  path: '/admin/app-version',
  summary: 'Set the app update settings (latest and minimum supported version)',
  request: { body: jsonContent(updateAppVersionSchema) },
  responses: {
    200: { description: 'Saved', ...jsonContent(dataEnvelope(appVersionSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  tags: ['App'],
  method: 'get',
  path: '/app/version',
  summary: 'Current and minimum supported app version for the update prompt',
  responses: {
    200: { description: 'App version settings', ...jsonContent(dataEnvelope(appVersionSchema.nullable())) },
    ...errorResponses,
  },
});
