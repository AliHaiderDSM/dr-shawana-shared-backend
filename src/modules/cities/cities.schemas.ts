import { z } from 'zod';
import { dataEnvelope, errorResponses, jsonContent } from '../../lib/http';
import { bearerAuth, registry } from '../../lib/openapi';

export const citiesQuerySchema = z.object({
  country: z.string().trim().min(2).max(100),
  q: z.string().trim().max(100).optional(),
});

export const createCitySchema = registry.register(
  'CreateCity',
  z.object({
    country: z.string().trim().min(2).max(100),
    name: z.string().trim().min(2).max(100),
  }),
);

export const citySchema = registry.register(
  'City',
  z.object({ id: z.uuid(), country: z.string(), name: z.string() }),
);

const docs = { tags: ['Cities'], security: [{ [bearerAuth.name]: [] }] };

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/cities',
  summary: 'Cities staff added by hand for a country, shared by every branch (A to Z)',
  request: { query: citiesQuerySchema },
  responses: {
    200: { description: 'Cities', ...jsonContent(dataEnvelope(z.array(citySchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: '/branch/cities',
  summary:
    'Add a city to the common list of a country. A name already on the list (any case) is returned as it is.',
  request: { body: { content: { 'application/json': { schema: createCitySchema } } } },
  responses: {
    201: { description: 'City', ...jsonContent(dataEnvelope(citySchema)) },
    ...errorResponses,
  },
});
