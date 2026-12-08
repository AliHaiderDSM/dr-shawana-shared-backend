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
    latestVersion: versionString.optional(),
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

export const reportVersionQuerySchema = z.object({
  current: versionString.optional(),
  platform: z.enum(['android', 'ios', 'web']).optional(),
});

export const appVersionSeenSchema = registry.register(
  'AppVersionSeen',
  z.object({
    version: z.string(),
    hits: z.number(),
    lastSeenAt: z.string(),
  }),
);

export type UpdateAppVersionInput = z.output<typeof updateAppVersionSchema>;
export type ReportVersionInput = z.output<typeof reportVersionQuerySchema>;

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
  ...admin,
  method: 'get',
  path: '/admin/app-version/known-versions',
  summary: 'Versions reported by apps in use, newest first (for the version picker)',
  responses: {
    200: {
      description: 'Known app versions',
      ...jsonContent(dataEnvelope(z.array(appVersionSeenSchema))),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  tags: ['App'],
  method: 'get',
  path: '/app/version',
  summary: 'Current and minimum supported app version for the update prompt',
  request: { query: reportVersionQuerySchema },
  responses: {
    200: { description: 'App version settings', ...jsonContent(dataEnvelope(appVersionSchema.nullable())) },
    ...errorResponses,
  },
});
