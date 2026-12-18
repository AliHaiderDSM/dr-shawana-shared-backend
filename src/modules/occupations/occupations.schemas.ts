import { z } from 'zod';
import { dataEnvelope, errorResponses, jsonContent } from '../../lib/http';
import { bearerAuth, registry } from '../../lib/openapi';

export const createOccupationSchema = registry.register(
  'CreateOccupation',
  z.object({ name: z.string().trim().min(2).max(150) }),
);

export const occupationSchema = registry.register('Occupation', z.object({ id: z.uuid(), name: z.string() }));

const docs = { tags: ['Occupations'], security: [{ [bearerAuth.name]: [] }] };

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/occupations',
  summary: 'The common occupation list, shared by every branch (A to Z)',
  responses: {
    200: { description: 'Occupations', ...jsonContent(dataEnvelope(z.array(occupationSchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: '/branch/occupations',
  summary:
    'Add an occupation to the common list. A name already on the list (any case) is returned as it is.',
  request: { body: { content: { 'application/json': { schema: createOccupationSchema } } } },
  responses: {
    201: { description: 'Occupation', ...jsonContent(dataEnvelope(occupationSchema)) },
    ...errorResponses,
  },
});
