import { z } from 'zod';
import { registry } from '../../lib/openapi';
import { listQuerySchema } from '../../lib/pagination';
import {
  dateInput,
  moneyOutput,
  optionalText,
  positiveQuantityInput,
  quantityOutput,
  requiredText,
} from '../../lib/validation';
import { PAYMENT_METHODS } from '../appointments/appointment-payment.entity';
import { serialsInput } from '../inventory/inventory-items.schemas';
import { EXCHANGE_STATUSES } from './sale-exchange.entity';

const uniqueProducts = <T extends { productId: string }>(items: T[]) =>
  new Set(items.map((i) => i.productId)).size === items.length;

const returnedInput = z
  .array(z.object({ productId: z.uuid(), qty: positiveQuantityInput, serials: serialsInput.optional() }))
  .min(1)
  .max(50)
  .refine(uniqueProducts, { message: 'Each product can appear once' });

const givenInput = z
  .array(z.object({ productId: z.uuid(), qty: positiveQuantityInput }))
  .min(1)
  .max(50)
  .refine(uniqueProducts, { message: 'Each product can appear once' });

export const exchangeQuoteInputSchema = registry.register(
  'ExchangeQuoteInput',
  z.object({
    returned: z
      .array(z.object({ productId: z.uuid(), qty: positiveQuantityInput }))
      .min(1)
      .max(50)
      .refine(uniqueProducts, { message: 'Each product can appear once' }),
    given: givenInput,
  }),
);

export const extraPaymentInputSchema = registry.register(
  'ExchangeExtraPaymentInput',
  z.object({
    method: z.enum(PAYMENT_METHODS),
    accountSheetId: z.uuid(),
    senderBank: optionalText(150),
    senderAccountTitle: optionalText(150),
    senderAccountNo: optionalText(100),
  }),
);

export const createExchangeSchema = registry.register(
  'CreateSaleExchange',
  z.object({
    date: dateInput.optional(),
    note: requiredText(1, 2000),
    returned: returnedInput.openapi({
      description: 'Products of the sale the patient sends back. Labelled pieces need their labels.',
    }),
    given: givenInput.openapi({ description: 'Products sent instead, at their current price' }),
    method: z.enum(PAYMENT_METHODS).openapi({
      description: 'Method of the money moved from the old sale to the new one',
    }),
    accountSheetId: z.uuid().openapi({
      description:
        'Account the old sale is refunded from and the new sale is paid into (and the difference refunded from)',
    }),
    refundDifference: z.boolean().optional().openapi({
      description: 'When the new products cost less: true refunds the difference to the patient',
    }),
    extraPayment: extraPaymentInputSchema.optional().openapi({
      description: 'Required when the new products cost more: how the patient paid the difference',
    }),
  }),
);

export const decideExchangeSchema = registry.register(
  'DecideSaleExchange',
  z.object({ note: optionalText(1000) }),
);

export const exchangeListQuerySchema = listQuerySchema(
  ['date', 'createdAt', 'exchangeNo'],
  '-createdAt',
).extend({
  status: z.enum(EXCHANGE_STATUSES).optional(),
  saleId: z.uuid().optional(),
  from: dateInput.optional(),
  to: dateInput.optional(),
  branchId: z.uuid().optional(),
});

const product = z.object({ id: z.uuid(), name: z.string(), barcode: z.string().nullable() });
const account = z.object({ id: z.uuid(), accountName: z.string() });

const quoteLine = z.object({
  productId: z.uuid(),
  name: z.string(),
  qty: quantityOutput,
  unitPrice: moneyOutput,
  total: moneyOutput,
});

const settlementSchema = z.object({
  transfer: moneyOutput.openapi({
    description: 'Refunded on the return and paid on the new sale from the same account (no money moves)',
  }),
  extra: moneyOutput.openapi({ description: 'The patient pays this difference' }),
  cashBack: moneyOutput.openapi({ description: 'Refunded to the patient as the difference' }),
  refund: moneyOutput.openapi({ description: 'Refund recorded on the return: transfer + cashBack' }),
});

export const exchangeQuoteSchema = registry.register(
  'SaleExchangeQuote',
  z.object({
    returnedValue: moneyOutput,
    givenValue: moneyOutput,
    difference: moneyOutput.openapi({ description: 'givenValue - returnedValue; negative when cheaper' }),
    returned: z.array(quoteLine),
    given: z.array(quoteLine),
  }),
);

export const exchangeableSchema = registry.register(
  'SaleExchangeable',
  z.object({
    saleId: z.uuid(),
    invoiceNo: z.string(),
    allowed: z.boolean(),
    blockedReason: z.string().nullable(),
    items: z.array(
      z.object({
        productId: z.uuid(),
        name: z.string(),
        sold: quantityOutput,
        exchangeable: quantityOutput,
        unitPrice: moneyOutput.openapi({ description: 'Price paid per piece after the sale discount' }),
        trackSerials: z.boolean(),
        unlabelled: quantityOutput.openapi({ description: 'How many can be sent back without a label' }),
        serials: z.array(z.string()),
      }),
    ),
  }),
);

const itemSchema = z.object({
  id: z.uuid(),
  productId: z.uuid(),
  product: product.nullable(),
  qty: quantityOutput,
  unitPrice: moneyOutput,
  total: moneyOutput,
  serials: z.array(z.string()),
});

export const saleExchangeSchema = registry.register(
  'SaleExchange',
  z.object({
    id: z.uuid(),
    branchId: z.uuid(),
    exchangeSeq: z.number().int(),
    exchangeNo: z.string().openapi({ description: 'Invoice number and EX number, e.g. LHR-000123-EX1' }),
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
      })
      .nullable(),
    date: z.string(),
    note: z.string(),
    status: z.enum(EXCHANGE_STATUSES),
    returnedValue: moneyOutput,
    givenValue: moneyOutput,
    difference: moneyOutput,
    method: z.enum(PAYMENT_METHODS),
    accountSheet: account.nullable(),
    refundDifference: z.boolean(),
    extraPayment: z
      .object({
        method: z.enum(PAYMENT_METHODS),
        accountSheet: account.nullable(),
        senderBank: z.string().nullable(),
        senderAccountTitle: z.string().nullable(),
        senderAccountNo: z.string().nullable(),
      })
      .nullable(),
    settlement: settlementSchema,
    returned: z.array(itemSchema),
    given: z.array(itemSchema),
    decidedBy: z.uuid().nullable(),
    decidedAt: z.iso.datetime().nullable(),
    decisionNote: z.string().nullable(),
    saleReturnId: z.uuid().nullable(),
    returnNo: z.string().nullable(),
    newSaleId: z.uuid().nullable(),
    newInvoiceNo: z.string().nullable(),
    createdBy: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
);

export type ExchangeQuoteInput = z.output<typeof exchangeQuoteInputSchema>;
export type CreateExchangeInput = z.output<typeof createExchangeSchema>;
export type ExchangeListQuery = z.output<typeof exchangeListQuerySchema>;
