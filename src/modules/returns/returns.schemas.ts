import { z } from 'zod';
import { allocatedBatchSchema } from '../inventory/product-batches.schemas';
import { registry } from '../../lib/openapi';
import { serialsInput } from '../inventory/inventory-items.schemas';
import { listQuerySchema } from '../../lib/pagination';
import {
  dateInput,
  moneyInput,
  moneyOutput,
  optionalText,
  positiveQuantityInput,
  quantityOutput,
  requiredText,
} from '../../lib/validation';
import { PAYMENT_METHODS } from '../appointments/appointment-payment.entity';
import { RETURN_DISPOSITIONS } from './sale-return-item.entity';
import { NEW_RETURN_REASONS, RETURN_REASONS, RETURN_STATUSES } from './sale-return.entity';

const positiveMoney = moneyInput.refine((v) => Number(v) > 0, 'Must be greater than zero');

export const refundInputSchema = registry.register(
  'ReturnRefundInput',
  z.object({
    amount: positiveMoney,
    method: z.enum(PAYMENT_METHODS),
    accountSheetId: z.uuid().openapi({ description: 'The account the refund is paid from' }),
    date: dateInput.optional(),
  }),
);

export const createReturnSchema = registry.register(
  'CreateSaleReturn',
  z
    .object({
      saleId: z.uuid(),
      date: dateInput.optional(),
      reason: z.enum(NEW_RETURN_REASONS).openapi({
        description:
          'Why the customer returned it. damaged: it reached the customer damaged; send a replacement from the return. expired: it expired with the customer.',
      }),
      note: requiredText(1, 5000),
      items: z
        .array(
          z.object({ productId: z.uuid(), qty: positiveQuantityInput, serials: serialsInput.optional() }),
        )
        .min(1)
        .max(100),
      refund: refundInputSchema.optional(),
    })
    .refine((v) => new Set(v.items.map((i) => i.productId)).size === v.items.length, {
      message: 'Each product can appear once',
      path: ['items'],
    }),
);

export const resolveItemSchema = registry.register(
  'ResolveReturnItem',
  z.object({
    disposition: z.enum(
      RETURN_DISPOSITIONS.filter((d) => d !== 'pending' && d !== 'expired') as [
        'quarantined',
        'restocked',
        'damaged',
        'supplier',
        'lab',
      ],
    ),
    note: optionalText(2000),
  }),
);

export const LAB_OUTCOMES = ['restocked', 'damaged'] as const;

export const labReturnsQuerySchema = z.object({
  status: z
    .enum(['waiting', 'done'])
    .default('waiting')
    .openapi({ description: 'waiting: still at the lab; done: the lab has decided' }),
});

export const labDecisionSchema = registry.register(
  'LabReturnDecision',
  z.object({
    outcome: z.enum(LAB_OUTCOMES).openapi({
      description:
        'restocked: repaired, goes back into the stock it came from; damaged: cannot be fixed, removed',
    }),
    note: optionalText(2000),
  }),
);

export const labItemParamsSchema = z.object({ itemId: z.uuid() });

export const labReturnItemSchema = registry.register(
  'LabReturnItem',
  z.object({
    id: z.uuid(),
    returnId: z.uuid(),
    returnNo: z.string(),
    returnDate: z.iso.date(),
    reason: z.string(),
    invoiceNo: z.string(),
    branch: z.object({ code: z.string(), name: z.string() }),
    product: z.string(),
    qty: z.string(),
    serials: z.array(z.string()),
    customer: z.string().nullable(),
    disposition: z.enum(RETURN_DISPOSITIONS),
    note: z.string().nullable(),
    sentAt: z.iso.datetime(),
    sentBy: z.string().nullable(),
    decidedAt: z.iso.datetime().nullable(),
  }),
);

export const setRefundSchema = registry.register(
  'SetReturnRefund',
  z.object({ refund: z.union([refundInputSchema, z.null()]) }),
);

export const returnItemParamsSchema = z.object({ id: z.uuid(), itemId: z.uuid() });
export const saleParamsSchema = z.object({ saleId: z.uuid() });

export const decideReturnItemSchema = registry.register(
  'DecideReturnItem',
  z.object({ note: optionalText(500) }),
);

export const returnListQuerySchema = listQuerySchema(['date', 'createdAt', 'returnSeq'], '-date').extend({
  status: z.enum(RETURN_STATUSES).optional(),
  reason: z.enum(RETURN_REASONS).optional(),
  disposition: z.enum(RETURN_DISPOSITIONS).optional(),
  stage: z.enum(['inspect', 'approve']).optional().openapi({
    description:
      'inspect: items nobody checked yet; approve: online return items waiting for the Super Admin',
  }),
  productId: z.uuid().optional(),
  saleId: z.uuid().optional(),
  from: dateInput.optional(),
  to: dateInput.optional(),
  branchId: z.uuid().optional(),
});

const ref = z.object({ id: z.uuid(), name: z.string() });

export const returnItemSchema = z.object({
  id: z.uuid(),
  productId: z.uuid(),
  product: ref.extend({ barcode: z.string().nullable() }).nullable(),
  qty: quantityOutput,
  disposition: z.enum(RETURN_DISPOSITIONS),
  resolvedAt: z.iso.datetime().nullable(),
  resolvedBy: z.uuid().nullable(),
  resolutionNote: z.string().nullable(),
  proposedDisposition: z
    .enum(RETURN_DISPOSITIONS)
    .nullable()
    .openapi({ description: 'Online returns: what the dispatcher found, waiting for the Super Admin' }),
  proposedBy: z.uuid().nullable(),
  proposedAt: z.iso.datetime().nullable(),
  proposalNote: z.string().nullable(),
  serial: z.string().nullable().optional().openapi({ description: 'The returned label' }),
});

export const saleSummarySchema = registry.register(
  'SaleSummary',
  z.object({
    products: z.string().nullable(),
    labels: z.array(z.string()),
    lines: z.array(
      z.object({
        productId: z.uuid(),
        name: z.string(),
        qty: z.string(),
        unitPrice: z.string(),
        grossAmount: z.string(),
        discount: z.string(),
        lineTotal: z.string(),
        labels: z.array(z.string()),
      }),
    ),
    saleType: z.string(),
    paymentStatus: z.string(),
    totalQty: z.string(),
    grossAmount: z.string(),
    saleDiscount: z.string(),
    deliveryCharge: z.string(),
    discountTotal: z.string(),
    total: z.string(),
    received: z.string(),
    remaining: z.string(),
  }),
);

export const saleReturnSchema = registry.register(
  'SaleReturn',
  z.object({
    id: z.uuid(),
    branchId: z.uuid(),
    returnSeq: z.number().int(),
    returnNo: z.string(),
    saleId: z.uuid(),
    sale: z
      .object({
        id: z.uuid(),
        invoiceNo: z.string(),
        date: z.string(),
        saleType: z.string(),
        patient: z
          .object({ id: z.uuid(), patientNo: z.number().int(), name: z.string(), phone: z.string() })
          .nullable(),
        summary: saleSummarySchema
          .optional()
          .openapi({ description: 'The original sale: products, labels and amounts (list only)' }),
      })
      .nullable(),
    date: z.string(),
    reason: z.enum(RETURN_REASONS),
    note: z.string().nullable(),
    status: z.enum(RETURN_STATUSES),
    totalQty: quantityOutput,
    refundAmount: moneyOutput,
    refundMethod: z.enum(PAYMENT_METHODS).nullable(),
    refundAccountSheet: z.object({ id: z.uuid(), accountName: z.string() }).nullable(),
    refundDate: z.string().nullable(),
    items: z.array(returnItemSchema),
    createdBy: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    soldBatches: z
      .array(allocatedBatchSchema)
      .optional()
      .openapi({ description: 'Batches the original sale took its stock from (detail only)' }),
    restockedBatches: z
      .array(allocatedBatchSchema)
      .optional()
      .openapi({ description: 'Batches restocked items went back to (detail only)' }),
  }),
);

export const returnableSchema = registry.register(
  'ReturnableSale',
  z.object({
    saleId: z.uuid(),
    invoiceNo: z.string(),
    received: moneyOutput,
    refunded: moneyOutput,
    discountPercent: z.string().openapi({ description: 'Overall discount of the sale' }),
    items: z.array(
      z.object({
        productId: z.uuid(),
        product: ref.extend({ barcode: z.string().nullable() }).nullable(),
        sold: quantityOutput,
        replaced: quantityOutput.openapi({ description: 'Replacement pieces sent for this product' }),
        returned: quantityOutput,
        returnable: quantityOutput.openapi({ description: 'sold + replaced - returned' }),
        unlabelled: quantityOutput.openapi({
          description:
            'How many can come back without a label: pieces sold before labels were recorded (all of it for a product without labels)',
        }),
        unitPrice: moneyOutput.openapi({
          description:
            'What one unit really cost the customer: its line total after the product discount, less its share of the overall discount (shared by price)',
        }),
        trackSerials: z.boolean(),
        serials: z.array(z.string()).openapi({ description: 'Labels sold on the sale and not returned yet' }),
      }),
    ),
  }),
);

export type CreateReturnInput = z.output<typeof createReturnSchema>;
export type RefundInput = z.output<typeof refundInputSchema>;
export type ResolveItemInput = z.output<typeof resolveItemSchema>;
export type ReturnListQuery = z.output<typeof returnListQuerySchema>;
export type LabReturnsQuery = z.output<typeof labReturnsQuerySchema>;
export type LabDecision = z.output<typeof labDecisionSchema>;
