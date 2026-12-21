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
  createReturnSchema,
  decideReturnItemSchema,
  labDecisionSchema,
  labItemParamsSchema,
  labReturnItemSchema,
  labReturnsQuerySchema,
  resolveItemSchema,
  returnableSchema,
  returnItemParamsSchema,
  returnListQuerySchema,
  saleParamsSchema,
  saleReturnSchema,
  setRefundSchema,
} from './returns.schemas';

const docs = securedDocs('Returns');

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/lab-returns',
  summary:
    'Lab Officer and Super Admin: damaged return items sent to the lab from every branch (waiting), or the ones the lab has decided (done)',
  request: { query: labReturnsQuerySchema },
  responses: {
    200: { description: 'Items', ...jsonContent(dataEnvelope(labReturnItemSchema.array())) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: '/branch/lab-returns/{itemId}/decide',
  summary:
    'Lab Officer and Super Admin: repaired (restocked into the stock the sale came from) or cannot be fixed (damaged, removed)',
  request: { params: labItemParamsSchema, body: jsonContent(labDecisionSchema) },
  responses: {
    200: { description: 'Updated return', ...jsonContent(dataEnvelope(saleReturnSchema)) },
    ...errorResponses,
  },
});
const one = (description: string) => ({ description, ...jsonContent(dataEnvelope(saleReturnSchema)) });
const byId = { params: idParamsSchema, query: branchQuerySchema };

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/returns',
  summary: 'List sale returns',
  request: { query: returnListQuerySchema },
  responses: {
    200: { description: 'Page', ...jsonContent(pageEnvelope(saleReturnSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/returns/sale/{saleId}/returnable',
  summary: 'Sold, already returned and still returnable quantity per product of a sale',
  request: { params: saleParamsSchema, query: branchQuerySchema },
  responses: {
    200: { description: 'Returnable lines', ...jsonContent(dataEnvelope(returnableSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: '/branch/returns',
  summary:
    'Receive returned products into the returns section (pending inspection; stock is not changed yet). Optional refund.',
  request: { query: branchQuerySchema, body: jsonContent(createReturnSchema) },
  responses: { 201: one('Created'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/returns/{id}',
  summary: 'Get a return',
  request: byId,
  responses: { 200: one('Return'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: '/branch/returns/{id}/items/{itemId}/resolve',
  summary:
    'Inspection result of one item: restocked (back into sellable stock), damaged (removed from inventory), lab (sent to the lab, which repairs it back into stock or removes it) or supplier (sent back)',
  request: {
    params: returnItemParamsSchema,
    query: branchQuerySchema,
    body: jsonContent(resolveItemSchema),
  },
  responses: { 200: one('Updated'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'delete',
  path: '/branch/returns/{id}/items/{itemId}',
  summary:
    'Not received: take an item that never came back off the return (only before inspection). The sale keeps it as sold and stock does not change. A sale marked Returned becomes Delivered, because the customer kept part of it. Removing the last item deletes the return (204).',
  request: { params: returnItemParamsSchema, query: branchQuerySchema },
  responses: {
    200: one('Updated'),
    204: { description: 'The return had no other item and was deleted' },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'put',
  path: '/branch/returns/{id}/refund',
  summary: 'Set or clear the refund of a return; refunds reduce the account balance',
  request: { params: idParamsSchema, query: branchQuerySchema, body: jsonContent(setRefundSchema) },
  responses: { 200: one('Updated'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'delete',
  path: '/branch/returns/{id}',
  summary: 'Delete a return that has no inspected items',
  request: byId,
  responses: { 204: { description: 'Deleted' }, ...errorResponses },
});

for (const action of ['approve', 'reject'] as const) {
  registry.registerPath({
    ...docs,
    method: 'post',
    path: `/admin/returns/{id}/items/{itemId}/${action}`,
    summary:
      action === 'approve'
        ? 'Super Admin approves what the dispatcher found on an online return item (restock, damaged, expired...); the stock follows now'
        : 'Super Admin sends the item back to be checked again',
    request: {
      params: returnItemParamsSchema,
      body: { content: { 'application/json': { schema: decideReturnItemSchema } } },
    },
    responses: { 200: one(action === 'approve' ? 'Approved' : 'Rejected'), ...errorResponses },
  });
}

for (const action of ['approve', 'reject'] as const) {
  registry.registerPath({
    ...docs,
    method: 'post',
    path: `/branch/returns/{id}/items/{itemId}/${action}`,
    summary:
      action === 'approve'
        ? 'Admin of the branch that made the sale approves what the dispatcher found; the stock follows now'
        : 'Admin of the selling branch sends the item back to be checked again',
    request: {
      params: returnItemParamsSchema,
      query: branchQuerySchema,
      body: { content: { 'application/json': { schema: decideReturnItemSchema } } },
    },
    responses: { 200: one(action === 'approve' ? 'Approved' : 'Rejected'), ...errorResponses },
  });
}
