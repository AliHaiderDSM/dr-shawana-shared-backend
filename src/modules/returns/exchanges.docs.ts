import {
  branchQuerySchema,
  dataEnvelope,
  errorResponses,
  idParamsSchema,
  jsonContent,
  pageEnvelope,
} from '../../lib/http';
import { registry } from '../../lib/openapi';
import { securedDocs } from '../../lib/openapi-crud';
import {
  createExchangeSchema,
  decideExchangeSchema,
  exchangeableSchema,
  exchangeListQuerySchema,
  exchangeQuoteInputSchema,
  exchangeQuoteSchema,
  saleExchangeSchema,
} from './exchanges.schemas';

const docs = securedDocs('Returns');
const one = (description: string) => ({ description, ...jsonContent(dataEnvelope(saleExchangeSchema)) });
const byId = { params: idParamsSchema, query: branchQuerySchema };

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales/{id}/exchangeable',
  summary:
    'Products of an online sale that can be exchanged (sold minus returned minus waiting exchanges), with the price paid per piece',
  request: byId,
  responses: {
    200: { description: 'Exchangeable', ...jsonContent(dataEnvelope(exchangeableSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: '/branch/sales/{id}/exchanges/quote',
  summary:
    'Value of the products sent back (price paid) and of the new products (current price), and the difference',
  request: { ...byId, body: jsonContent(exchangeQuoteInputSchema) },
  responses: {
    200: { description: 'Quote', ...jsonContent(dataEnvelope(exchangeQuoteSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: '/branch/sales/{id}/exchanges',
  summary:
    'Branch Admin or dispatcher asks to exchange products of a dispatched online sale for other products. It waits for the Super Admin. Numbered <invoice>-EX1, -EX2',
  request: { ...byId, body: jsonContent(createExchangeSchema) },
  responses: { 201: one('Created'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/exchanges',
  summary: 'Exchanges of the branch (every branch for the Super Admin without branchId)',
  request: { query: exchangeListQuerySchema },
  responses: {
    200: { description: 'Page', ...jsonContent(pageEnvelope(saleExchangeSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/exchanges/{id}',
  summary: 'Get an exchange',
  request: byId,
  responses: { 200: one('Exchange'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'delete',
  path: '/branch/exchanges/{id}',
  summary: 'Delete an exchange that is still waiting for approval',
  request: byId,
  responses: { 204: { description: 'Deleted' }, ...errorResponses },
});

for (const action of ['approve', 'reject'] as const) {
  registry.registerPath({
    ...docs,
    method: 'post',
    path: `/admin/exchanges/{id}/${action}`,
    summary:
      action === 'approve'
        ? 'Super Admin approves an exchange: a return (reason exchange) of the products sent back with the refund, and a new online sale of the new products paid by that refund (plus the extra payment) are made'
        : 'Super Admin rejects an exchange; a note is required',
    request: { params: idParamsSchema, body: jsonContent(decideExchangeSchema) },
    responses: { 200: one(action === 'approve' ? 'Approved' : 'Rejected'), ...errorResponses },
  });
}
