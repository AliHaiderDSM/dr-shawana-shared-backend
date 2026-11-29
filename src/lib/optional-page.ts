import { z } from 'zod';
import { pageMetaSchema } from './http';
import { MAX_PAGE_SIZE } from './pagination';

export const optionalPageFields = {
  page: z.coerce
    .number()
    .int()
    .min(1)
    .optional()
    .openapi({ description: 'Send to get one page and `meta`; leave out for the whole list' }),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).optional(),
};

export const optionalPageEnvelope = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), meta: pageMetaSchema.optional() });

export interface OptionalPage {
  page?: number;
  pageSize?: number;
}
