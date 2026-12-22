import { z } from 'zod';
import {
  branchQuerySchema,
  dataEnvelope,
  errorResponses,
  idParamsSchema,
  jsonContent,
  pageMetaSchema,
} from '../../lib/http';
import { registry } from '../../lib/openapi';
import { DELIVERY_STATUSES, PAYMENT_STATUSES } from './sale.entity';
import { securedDocs } from '../../lib/openapi-crud';
import { moneyOutput, quantityOutput } from '../../lib/validation';
import {
  approvePaymentsSchema,
  cancelOrderSchema,
  createSalePaymentSchema,
  createSaleSchema,
  deliveriesQuerySchema,
  gdnReportQuerySchema,
  onlineCatalogQuerySchema,
  deliveryCalendarQuerySchema,
  deliverySlipsQuerySchema,
  dispatchSchema,
  deliveryStatusSchema,
  saleBatchOptionSchema,
  saleDoctorsQuerySchema,
  saleListQuerySchema,
  salePaymentParamsSchema,
  salePaymentProofParamsSchema,
  saleSchema,
  updateSalePaymentSchema,
  updateSaleSchema,
} from './sales.schemas';

const docs = securedDocs('Sales');
const item = '/branch/sales/{id}';
const byId = { params: idParamsSchema, query: branchQuerySchema };
const paymentRequest = { params: salePaymentParamsSchema, query: branchQuerySchema };
const one = (description: string) => ({ description, ...jsonContent(dataEnvelope(saleSchema)) });
const binary = z.string().openapi({ format: 'binary' });
const withData = (payload: z.ZodType, files: Record<string, z.ZodType>) => ({
  content: {
    'application/json': { schema: payload },
    'multipart/form-data': { schema: z.object({ data: z.string(), ...files }) },
  },
});
const moneyTotals = z.object({
  qty: quantityOutput,
  subtotal: moneyOutput,
  discount: moneyOutput,
  itemDiscount: moneyOutput,
  gross: moneyOutput.openapi({ description: 'Before any discount' }),
  discountTotal: moneyOutput.openapi({ description: 'Item discounts plus sale discounts' }),
  deliveryCharge: moneyOutput,
  total: moneyOutput,
  received: moneyOutput,
  remaining: moneyOutput,
  refund: moneyOutput.openapi({ description: 'Money refunded on returns of these sales' }),
  net: moneyOutput.openapi({ description: 'Net bill after discounts (Actual − Discount)' }),
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales/doctors',
  summary: 'Doctors who can be saved on a sale, and the one the customer saw last',
  request: { query: saleDoctorsQuerySchema },
  responses: {
    200: {
      description: 'Doctors',
      ...jsonContent(
        dataEnvelope(
          z.object({
            doctors: z.array(z.object({ id: z.uuid(), name: z.string(), visiting: z.boolean() })),
            suggestedDoctorId: z.uuid().nullable(),
          }),
        ),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales',
  summary:
    "List sales (posSoft View Sale filters); meta.totals covers every matching sale. A doctor without sales.view may list one patient's sales with ?patientId=",
  request: { query: saleListQuerySchema },
  responses: {
    200: {
      description: 'Page',
      ...jsonContent(
        z.object({
          data: z.array(
            saleSchema.omit({ items: true, payments: true }).extend({
              products: z.array(z.object({ name: z.string(), qty: quantityOutput.nullable() })).openapi({
                description: 'Products on the sale; a bundle shows once by its name without a qty',
              }),
              itemDiscount: moneyOutput.openapi({ description: 'Discounts given on the items' }),
              grossAmount: moneyOutput.openapi({ description: 'Before any discount (qty × price)' }),
              discountTotal: moneyOutput.openapi({ description: 'Item discounts plus the sale discount' }),
              refund: moneyOutput.openapi({ description: 'Money refunded on returns of this sale' }),
              enteredBy: z.string().nullable().openapi({ description: 'Staff who entered the sale' }),
              deletedAt: z.iso
                .datetime()
                .nullable()
                .optional()
                .openapi({ description: 'When the sale was deleted (deleted view only)' }),
              deletedByName: z
                .string()
                .nullable()
                .optional()
                .openapi({ description: 'Staff who deleted the sale (deleted view only)' }),
              returns: z.number().int().openapi({ description: 'Returns recorded on this sale' }),
              returnedQty: quantityOutput.openapi({ description: 'Pieces brought back on those returns' }),
              labels: z.array(z.string()).openapi({ description: 'Labels of the pieces sold on this sale' }),
              replacements: z
                .array(
                  z.object({
                    id: z.uuid(),
                    replacementNo: z.string(),
                    date: z.string(),
                    status: z.string(),
                    sentOn: z.string().nullable(),
                    reason: z.string(),
                    products: z.string().nullable(),
                    labels: z.array(z.string()),
                    lines: z.array(
                      z.object({
                        productId: z.uuid(),
                        name: z.string(),
                        qty: z.string(),
                        labels: z.array(z.string()),
                      }),
                    ),
                    totalQty: z.string(),
                  }),
                )
                .openapi({ description: 'Replacements of this sale, except rejected ones' }),
              netAmount: moneyOutput.openapi({
                description:
                  'Net bill after discount (Actual − Discount); refunds are shown apart and are not taken off',
              }),
            }),
          ),
          meta: pageMetaSchema.extend({
            totals: moneyTotals,
            byBranch: z
              .array(
                z.object({
                  branchId: z.uuid(),
                  branchName: z.string(),
                  count: z.number().int(),
                  qty: quantityOutput,
                  total: moneyOutput,
                  received: moneyOutput,
                  remaining: moneyOutput,
                }),
              )
              .optional()
              .openapi({ description: 'Super Admin across branches: the same totals split by branch' }),
          }),
        }),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales/cities',
  summary: 'Distinct customer cities on sales, for the city filter',
  request: { query: branchQuerySchema },
  responses: {
    200: { description: 'Cities', ...jsonContent(dataEnvelope(z.array(z.string()))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales/batches',
  summary: 'Batch numbers that sales were taken from, with their products, for the batch filter',
  request: { query: branchQuerySchema },
  responses: {
    200: { description: 'Batches', ...jsonContent(dataEnvelope(z.array(saleBatchOptionSchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: '/branch/sales',
  summary:
    'Create a sale in one transaction: prices come from the products (bundles expand into their products at bundle prices), stock is checked and reduced, totals are computed on the server. JSON, or multipart with "data" plus "paymentProofs".',
  request: {
    query: branchQuerySchema,
    body: withData(createSaleSchema, { paymentProofs: z.array(binary).optional() }),
  },
  responses: {
    201: one('Created'),
    422: { ...errorResponses[409], description: 'Not enough stock (details.shortages)' },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: item,
  summary: 'Get a sale with items and payments',
  request: byId,
  responses: { 200: one('Sale'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'patch',
  path: item,
  summary:
    'Edit a sale; new items adjust stock by the difference (sale_edit_adjust). Front Desk can edit only their own sales.',
  request: { ...byId, body: jsonContent(updateSaleSchema) },
  responses: { 200: one('Updated'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: `${item}/delivery`,
  summary:
    'Online orders after dispatch: mark delivered (sets deliveredOn) or returned (creates a return in the returns section).',
  request: { ...byId, body: jsonContent(deliveryStatusSchema) },
  responses: { 200: one('Updated'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'delete',
  path: item,
  summary: 'Remove a sale; its stock movements are reversed and its payments removed',
  request: byId,
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: `${item}/bill`,
  summary: 'Data for the printed bill (company and branch header, customer, items, totals, payments)',
  request: byId,
  responses: {
    200: { description: 'Bill', ...jsonContent(dataEnvelope(z.record(z.string(), z.unknown()))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: `${item}/payments/approve`,
  summary:
    'Approve the payments of a sale (all that wait, or the given ones). Only approved payments count in the account balance and make the sale paid.',
  request: { ...byId, body: jsonContent(approvePaymentsSchema) },
  responses: { 200: one('Approved'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: `${item}/dispatch`,
  summary:
    'Dispatch a booked online order: scan the labels, stock leaves on the dispatch date and the order becomes dispatched',
  request: { ...byId, body: jsonContent(dispatchSchema) },
  responses: { 200: one('Dispatched'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: `${item}/cancel`,
  summary:
    'Cancel an online order that was not dispatched yet; its booked stock is released. An optional refund is recorded as a return with no items.',
  request: { ...byId, body: jsonContent(cancelOrderSchema) },
  responses: { 200: one('Cancelled'), ...errorResponses },
});

const deliveryDaySchema = z.object({
  date: z.iso.date(),
  orders: z.number().int(),
  awaiting: z.number().int(),
  dispatched: z.number().int(),
  delivered: z.number().int(),
  returned: z.number().int(),
  cancelled: z.number().int(),
  amount: moneyOutput,
  dispatchedOn: z
    .number()
    .int()
    .openapi({ description: 'Orders dispatched on this date, whatever their order date' }),
});

export const deliveryCalendarSchema = registry.register(
  'DeliveryCalendar',
  z.object({
    month: z.string(),
    from: z.iso.date(),
    to: z.iso.date(),
    days: z.array(deliveryDaySchema),
    awaiting: z.object({ orders: z.number().int(), oldest: z.iso.date().nullable() }),
  }),
);

export const deliveryOrderSchema = registry.register(
  'DeliveryOrder',
  z.object({
    id: z.uuid(),
    invoiceNo: z.string(),
    gdnNo: z.string().nullable(),
    date: z.iso.date(),
    deliveryStatus: z.enum(DELIVERY_STATUSES).nullable(),
    dispatchedOn: z.iso.date().nullable(),
    deliveredOn: z.iso.date().nullable(),
    total: moneyOutput,
    received: moneyOutput,
    remaining: moneyOutput,
    paymentStatus: z.enum(PAYMENT_STATUSES),
    branch: z
      .object({ id: z.uuid(), code: z.string(), name: z.string() })
      .nullable()
      .openapi({ description: 'Branch that booked the order' }),
    createdBy: z.uuid().nullable(),
    city: z.string(),
    note: z.string().nullable(),
    customer: z
      .object({
        id: z.uuid(),
        patientNo: z.number().int(),
        name: z.string(),
        phone: z.string(),
        address: z.string().nullable(),
      })
      .nullable(),
    items: z.array(
      z.object({
        productId: z.uuid(),
        name: z.string(),
        bundle: z.string().nullable(),
        qty: quantityOutput,
        tracked: z.boolean(),
      }),
    ),
  }),
);

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales/delivery-calendar',
  summary:
    'Online orders per day of a month: booked, awaiting dispatch, dispatched, delivered, plus dispatches per day',
  request: { query: deliveryCalendarQuerySchema },
  responses: {
    200: { description: 'Calendar', ...jsonContent(dataEnvelope(deliveryCalendarSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales/deliveries',
  summary: 'Online orders of one day (by order date or dispatch date) or by status, with their items',
  request: { query: deliveriesQuerySchema },
  responses: {
    200: { description: 'Orders', ...jsonContent(dataEnvelope(z.array(deliveryOrderSchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales/gdn-report',
  summary:
    'Day-end GDN report (or a period with from and to: opening = waiting before from, dispatched or cancelled = within the period, closing = still waiting at to). type=online (default): orders still waiting from earlier days (opening), new orders of the day, what was dispatched (split into earlier and same-day orders), cancelled, and what carries to the next day. Only for a Dispatch Department (the orders it sends) and the Super Admin, who may pick any branch (a booking branch shows the orders it booked). type=office adds the office sales of the branch (of every branch when the Super Admin opens the Dispatch Department): each gets its GDN when it is saved and counts as new and dispatched the same day; type=all shows both.',
  request: { query: gdnReportQuerySchema },
  responses: {
    200: { description: 'Report', ...jsonContent(dataEnvelope(z.record(z.string(), z.unknown()))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales/gdn-report/stock',
  summary:
    'Stock view of the GDN report: per product (grouped by name over the branches the report covers) the stock at the start of the period, stock in, what left by GDN (sales), returns, other stock out (transfers, replacements, write-offs) and the stock at the end. opening + stockIn - gdnOut + returned - otherOut = closing.',
  request: { query: gdnReportQuerySchema },
  responses: {
    200: { description: 'Stock', ...jsonContent(dataEnvelope(z.record(z.string(), z.unknown()))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales/delivery-slips',
  summary:
    'posSoft delivery report: slips for printing two per page. Filters by customer, sale type, date range (today by default) and invoice-number range.',
  request: { query: deliverySlipsQuerySchema },
  responses: {
    200: { description: 'Slips', ...jsonContent(dataEnvelope(z.record(z.string(), z.unknown()))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: `${item}/payments`,
  summary: 'Add a payment (JSON, or multipart "data" + up to 5 "proof" files); totals are recomputed',
  request: { ...byId, body: withData(createSalePaymentSchema, { proof: z.array(binary).max(5).optional() }) },
  responses: { 201: one('Updated sale'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'patch',
  path: `${item}/payments/{paymentId}`,
  summary: 'Edit a payment; totals are recomputed',
  request: { ...paymentRequest, body: jsonContent(updateSalePaymentSchema) },
  responses: { 200: one('Updated sale'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: `${item}/payments/{paymentId}/proof`,
  summary: 'Add screenshots to an online payment (multipart "proof", up to 5 per payment)',
  request: {
    ...paymentRequest,
    body: { content: { 'multipart/form-data': { schema: z.object({ proof: z.array(binary).max(5) }) } } },
  },
  responses: { 200: one('Updated sale'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: `${item}/payments/{paymentId}/proofs/{proofId}/url`,
  summary: 'Download link for one payment screenshot',
  request: { ...paymentRequest, params: salePaymentProofParamsSchema },
  responses: {
    200: {
      description: 'Signed URL',
      ...jsonContent(dataEnvelope(z.object({ url: z.string(), expiresIn: z.number() }))),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'delete',
  path: `${item}/payments/{paymentId}/proofs/{proofId}`,
  summary: 'Remove one payment screenshot',
  request: { ...paymentRequest, params: salePaymentProofParamsSchema },
  responses: { 200: one('Updated sale'), ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: `${item}/payments/{paymentId}/proof-url`,
  summary: 'Download link for the first payment screenshot',
  request: paymentRequest,
  responses: {
    200: {
      description: 'Signed URL',
      ...jsonContent(dataEnvelope(z.object({ url: z.string(), expiresIn: z.number() }))),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'delete',
  path: `${item}/payments/{paymentId}`,
  summary: 'Remove a payment; totals are recomputed',
  request: paymentRequest,
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/sales/online-catalog',
  summary:
    'Products an online order can take: the Dispatch Department catalog with the stock still free (stock minus orders waiting for dispatch). Empty when there is no Dispatch Department.',
  request: { query: onlineCatalogQuerySchema },
  responses: {
    200: {
      description: 'Catalog',
      ...jsonContent(
        dataEnvelope(
          z.object({
            dispatch: z.object({ id: z.uuid(), name: z.string() }).nullable(),
            categories: z.array(z.object({ id: z.uuid(), name: z.string() })),
            items: z.array(
              z.object({
                id: z.uuid(),
                name: z.string(),
                batchNo: z.string().nullable(),
                unit: z.string(),
                salePrice: moneyOutput,
                imageUrl: z.string().nullable(),
                trackSerials: z.boolean(),
                categoryName: z.string().nullable(),
                available: quantityOutput,
              }),
            ),
          }),
        ),
      ),
    },
    ...errorResponses,
  },
});
