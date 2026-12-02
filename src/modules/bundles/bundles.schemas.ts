import { z } from 'zod';
import { branchQuerySchema, dataEnvelope, errorResponses, idParamsSchema, jsonContent } from '../../lib/http';
import { registry } from '../../lib/openapi';
import { registerCrudDocs, securedDocs } from '../../lib/openapi-crud';
import { listQuerySchema } from '../../lib/pagination';
import {
  moneyInput,
  moneyOutput,
  positiveQuantityInput,
  quantityOutput,
  requiredText,
} from '../../lib/validation';

const bundleItemInput = z.object({
  productId: z.uuid(),
  qty: positiveQuantityInput.optional(),
  price: moneyInput,
});

const bundleItems = z
  .array(bundleItemInput)
  .min(1)
  .max(100)
  .refine(
    (items) => new Set(items.map((i) => i.productId)).size === items.length,
    'Each product can appear once',
  );

export const createBundleSchema = registry.register(
  'CreateBundle',
  z.object({ name: requiredText(1, 150), items: bundleItems }),
);

export const updateBundleSchema = registry.register(
  'UpdateBundle',
  z
    .object({ name: requiredText(1, 150), items: bundleItems })
    .partial()
    .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to update'),
);

export const bundleListQuerySchema = listQuerySchema(['name', 'createdAt', 'totalPrice'], 'name').extend({
  branchId: z.uuid().optional(),
});

export const bundleSchema = registry.register(
  'Bundle',
  z.object({
    id: z.uuid(),
    branchId: z.uuid(),
    name: z.string(),
    totalPrice: moneyOutput,
    imagePath: z.string().nullable(),
    imageUrl: z.string().nullable(),
    items: z.array(
      z.object({
        id: z.uuid(),
        productId: z.uuid(),
        productName: z.string().nullable(),
        qty: quantityOutput,
        price: moneyOutput,
      }),
    ),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
);

export const shareBundleSchema = registry.register(
  'ShareBundle',
  z.object({ branchIds: z.array(z.uuid()).optional() }),
);

export const shareBundleResultSchema = registry.register(
  'ShareBundleResult',
  z.object({
    bundle: z.string(),
    shared: z.array(
      z.object({
        branchId: z.uuid(),
        branchName: z.string(),
        bundleId: z.uuid(),
        action: z.enum(['created', 'updated']),
      }),
    ),
    skipped: z.array(
      z.object({ branchId: z.uuid(), branchName: z.string(), missing: z.array(z.string()) }),
    ),
  }),
);

export type CreateBundleInput = z.output<typeof createBundleSchema>;
export type UpdateBundleInput = z.output<typeof updateBundleSchema>;
export type ShareBundleInput = z.output<typeof shareBundleSchema>;
export type BundleItemInput = z.output<typeof bundleItemInput>;

registry.registerPath({
  ...securedDocs('Bundles'),
  method: 'post',
  path: '/branch/bundles/{id}/share',
  summary: 'Super Admin: copy this bundle to every other active branch that has its products',
  request: {
    params: idParamsSchema,
    query: branchQuerySchema,
    body: jsonContent(shareBundleSchema),
  },
  responses: {
    200: { description: 'Share result', ...jsonContent(dataEnvelope(shareBundleResultSchema)) },
    ...errorResponses,
  },
});

registerCrudDocs({
  path: '/branch/bundles',
  tag: 'Bundles',
  noun: 'bundle',
  entity: bundleSchema,
  create: createBundleSchema,
  update: updateBundleSchema,
  listQuery: bundleListQuerySchema,
  options: z.object({ id: z.uuid(), name: z.string(), totalPrice: moneyOutput }),
  imageUpload: true,
});
