import { WRITE_OFF_STATUSES } from './stock-write-off.entity';
import { z } from 'zod';
import { optionalPageEnvelope, optionalPageFields } from '../../lib/optional-page';
import {
  branchQuerySchema,
  dataEnvelope,
  errorResponses,
  idParamsSchema,
  jsonContent,
  pageEnvelope,
} from '../../lib/http';
import { registry } from '../../lib/openapi';
import { serialsInput } from './inventory-items.schemas';
import { securedDocs } from '../../lib/openapi-crud';
import { MAX_PAGE_SIZE } from '../../lib/pagination';
import { dateInput, moneyOutput, optionalText, quantityInput, quantityOutput } from '../../lib/validation';

export const BATCH_STATUSES = ['ok', 'expiring', 'expired', 'no_expiry'] as const;
export const WRITE_OFF_REASONS = ['expired', 'damaged', 'lost', 'adjustment'] as const;

export const batchListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(50),
  search: z.string().trim().max(100).optional(),
  productId: z.uuid().optional(),
  status: z
    .enum(['active', 'expiring', 'expired'])
    .optional()
    .openapi({ description: 'active: not expired; expiring: expires within 90 days; expired: past expiry' }),
  inStockOnly: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  branchId: z.uuid().optional(),
});

export const batchParamsSchema = z.object({ batchId: z.uuid() });

export const writeOffSchema = registry.register(
  'WriteOff',
  z.object({
    qty: quantityInput.refine((v) => Number(v) > 0, 'Quantity must be more than zero'),
    reason: z.enum(WRITE_OFF_REASONS),
    date: dateInput.optional(),
    note: optionalText(500),
    serials: serialsInput.optional(),
  }),
);

export const writeOffListQuerySchema = z.object({
  reason: z.enum(WRITE_OFF_REASONS).optional(),
  productId: z.uuid().optional(),
  status: z.enum(WRITE_OFF_STATUSES).optional(),
  from: dateInput.optional(),
  to: dateInput.optional(),
  search: z.string().trim().max(100).optional(),
  branchId: z.uuid().optional(),
  ...optionalPageFields,
});

export const writeOffRecordSchema = registry.register(
  'WriteOffRecord',
  z.object({
    id: z.uuid(),
    status: z.enum(WRITE_OFF_STATUSES),
    decidedBy: z.object({ id: z.uuid(), name: z.string(), role: z.string() }).nullable(),
    decidedAt: z.string().nullable(),
    decisionNote: z.string().nullable(),
    writeOffNo: z.string(),
    date: z.iso.date(),
    reason: z.enum(WRITE_OFF_REASONS),
    note: z.string().nullable(),
    qty: z.string(),
    productId: z.uuid(),
    productName: z.string(),
    unit: z.string(),
    batchId: z.uuid().nullable(),
    batchNo: z.string().nullable(),
    expiryDate: z.iso.date().nullable(),
    branch: z.object({ id: z.uuid(), name: z.string(), code: z.string(), kind: z.string() }),
    createdBy: z.object({ id: z.uuid(), name: z.string(), role: z.string() }).nullable(),
    serials: z.array(z.string()),
    createdAt: z.iso.datetime(),
  }),
);

export const reportWriteOffsSchema = registry.register(
  'ReportWriteOffs',
  z.object({
    items: z
      .array(
        z.object({
          batchId: z.uuid(),
          qty: quantityInput.refine((v) => Number(v) > 0, 'Quantity must be more than zero'),
          reason: z.enum(WRITE_OFF_REASONS),
          date: dateInput.optional(),
          note: optionalText(500),
          serials: serialsInput.optional(),
        }),
      )
      .min(1, 'Add at least one product')
      .max(100),
  }),
);

export const decideWriteOffSchema = registry.register(
  'DecideWriteOff',
  z.object({ note: optionalText(500) }),
);

export type WriteOffListQuery = z.output<typeof writeOffListQuerySchema>;

const batchSchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  branchName: z.string(),
  productId: z.uuid(),
  productName: z.string(),
  unit: z.string(),
  batchNo: z.string(),
  manufacturingDate: z.iso.date().nullable(),
  expiryDate: z.iso.date().nullable(),
  supplierId: z.uuid().nullable(),
  supplierName: z.string().nullable(),
  unitCost: moneyOutput.nullable(),
  received: quantityOutput,
  quantity: quantityOutput,
  status: z.enum(BATCH_STATUSES),
  createdAt: z.iso.datetime(),
  earlyDispatch: z.object({ at: z.iso.datetime(), by: z.string().nullable() }).nullable().openapi({
    description:
      'Set when the super admin allowed this batch to go out before older batches (labels of this batch skip the earliest-batch-first check)',
  }),
});

export const earlyDispatchSchema = registry.register('BatchEarlyDispatch', z.object({ allow: z.boolean() }));

export const productBatchSchema = registry.register('ProductBatch', batchSchema);

export const productBatchDetailSchema = registry.register(
  'ProductBatchDetail',
  batchSchema.extend({
    movements: z.array(
      z.object({
        id: z.uuid(),
        date: z.iso.date(),
        type: z.string(),
        qty: quantityOutput,
        referenceType: z.string(),
        referenceId: z.uuid(),
        reference: z.string().nullable(),
        note: z.string().nullable(),
        createdAt: z.iso.datetime(),
      }),
    ),
  }),
);

export const allocatedBatchSchema = registry.register(
  'AllocatedBatch',
  z.object({
    productId: z.uuid(),
    batchId: z.uuid().nullable(),
    batchNo: z.string().nullable(),
    manufacturingDate: z.iso.date().nullable(),
    expiryDate: z.iso.date().nullable(),
    qty: quantityOutput,
  }),
);

export type BatchListQuery = z.output<typeof batchListQuerySchema>;
export type WriteOffInput = z.output<typeof writeOffSchema>;

const common = securedDocs('Inventory');

registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/inventory/batches',
  summary: 'Product batches with stock on hand and expiry status, earliest expiry first',
  request: { query: batchListQuerySchema },
  responses: {
    200: { description: 'Batches', ...jsonContent(pageEnvelope(productBatchSchema)) },
    ...errorResponses,
  },
});
registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/inventory/batches/{batchId}',
  summary: 'One batch with every stock movement that touched it',
  request: { params: batchParamsSchema, query: branchQuerySchema },
  responses: {
    200: { description: 'Batch', ...jsonContent(dataEnvelope(productBatchDetailSchema)) },
    ...errorResponses,
  },
});
registry.registerPath({
  ...common,
  method: 'put',
  path: '/admin/inventory/batches/{batchId}/early-dispatch',
  summary:
    'Super admin: allow (or stop allowing) labels of this batch to be sold or dispatched while older batches are still in stock (audited)',
  request: {
    params: batchParamsSchema,
    body: { content: { 'application/json': { schema: earlyDispatchSchema } } },
  },
  responses: {
    200: { description: 'Batch', ...jsonContent(dataEnvelope(productBatchDetailSchema)) },
    ...errorResponses,
  },
});
registry.registerPath({
  ...common,
  method: 'post',
  path: '/branch/inventory/batches/{batchId}/write-off',
  summary: 'Remove expired, damaged or lost stock of one batch (adjustment movement, audited)',
  request: {
    params: batchParamsSchema,
    query: branchQuerySchema,
    body: { content: { 'application/json': { schema: writeOffSchema } } },
  },
  responses: {
    200: { description: 'Batch after the write-off', ...jsonContent(dataEnvelope(productBatchDetailSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/inventory/write-offs',
  summary:
    'Stock written off as expired, damaged or lost, with its number, batch, labels and who did it. The Super Admin sees every branch without ?branchId=.',
  request: { query: writeOffListQuerySchema },
  responses: {
    200: { description: 'Write-offs', ...jsonContent(optionalPageEnvelope(writeOffRecordSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...common,
  method: 'post',
  path: '/branch/inventory/write-offs',
  summary:
    'Report expired, damaged or lost stock (one line per batch). It waits for the Super Admin; labelled pieces are held meanwhile. A report by the Super Admin applies at once.',
  request: {
    query: branchQuerySchema,
    body: { content: { 'application/json': { schema: reportWriteOffsSchema } } },
  },
  responses: {
    201: { description: 'Reported', ...jsonContent(dataEnvelope(z.array(writeOffRecordSchema))) },
    ...errorResponses,
  },
});
registry.registerPath({
  ...common,
  method: 'get',
  path: '/admin/write-offs/pending-count',
  summary: 'Write-offs waiting for the Super Admin',
  responses: {
    200: { description: 'Count', ...jsonContent(dataEnvelope(z.object({ pending: z.number().int() }))) },
    ...errorResponses,
  },
});
for (const action of ['approve', 'reject'] as const) {
  registry.registerPath({
    ...common,
    method: 'post',
    path: `/admin/write-offs/{id}/${action}`,
    summary:
      action === 'approve'
        ? 'Super Admin approves: the stock leaves the inventory now'
        : 'Super Admin rejects: held labels go back to stock',
    request: {
      params: idParamsSchema,
      body: { content: { 'application/json': { schema: decideWriteOffSchema } } },
    },
    responses: {
      200: { description: 'Write-off', ...jsonContent(dataEnvelope(writeOffRecordSchema.nullable())) },
      ...errorResponses,
    },
  });
}
