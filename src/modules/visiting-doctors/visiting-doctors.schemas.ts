import { z } from 'zod';
import { dataEnvelope, errorResponses, jsonContent, pageMetaSchema } from '../../lib/http';
import { registry } from '../../lib/openapi';
import { securedDocs } from '../../lib/openapi-crud';
import { listQuerySchema } from '../../lib/pagination';
import { dateInput, moneyOutput } from '../../lib/validation';
import { DOCTOR_STATUSES } from '../doctors/doctor.entity';
import { doctorVisitSchema } from '../doctors/doctors.schemas';
import { PAYMENT_STATUSES, SALE_TYPES } from '../sales/sale.entity';

export const addVisitingDoctorSchema = registry.register(
  'AddVisitingDoctor',
  z.object({ doctorId: z.uuid() }),
);

export const visitInputSchema = registry.register(
  'DoctorVisitInput',
  z
    .object({
      branchId: z.uuid(),
      from: dateInput,
      to: dateInput.nullable().openapi({ description: 'null: until further notice' }),
    })
    .refine((v) => v.to === null || v.to >= v.from, {
      path: ['to'],
      message: 'The last day cannot be before the first day',
    }),
);

export const visitParamsSchema = z.object({ id: z.uuid(), visitId: z.uuid() });

const periodFields = {
  from: dateInput.optional(),
  to: dateInput.optional(),
  branchId: z.uuid().optional(),
};

export const visitingDoctorPeriodSchema = z
  .object(periodFields)
  .refine((v) => !v.from || !v.to || v.to >= v.from, {
    path: ['to'],
    message: 'The last day cannot be before the first day',
  });

export const visitingDoctorSalesQuerySchema = listQuerySchema(['date']).extend(periodFields);

export type VisitInput = z.output<typeof visitInputSchema>;
export type VisitingDoctorPeriod = z.output<typeof visitingDoctorPeriodSchema>;
export type VisitingDoctorSalesQuery = z.output<typeof visitingDoctorSalesQuerySchema>;

const visitingDoctorSchema = registry.register(
  'VisitingDoctor',
  z.object({
    id: z.uuid(),
    name: z.string(),
    phone: z.string().nullable(),
    status: z.enum(DOCTOR_STATUSES),
    homeBranch: z.string(),
    currentVisit: z.object(doctorVisitSchema.shape).nullable(),
    visits: z.array(doctorVisitSchema),
  }),
);

const figureFields = {
  sales: moneyOutput.openapi({ description: 'Money received on sales in the period, less refunds' }),
  officeSales: moneyOutput,
  onlineSales: moneyOutput,
  estimatedSales: moneyOutput.openapi({
    description:
      'Part of sales where no doctor was saved; counted because the patient had an appointment with this doctor',
  }),
  appointmentPayments: moneyOutput,
  appointments: z.number().int(),
  salesCount: z.number().int(),
};

const visitingDoctorSummarySchema = registry.register(
  'VisitingDoctorSummary',
  z.object({
    period: z.object({ from: z.iso.date(), to: z.iso.date() }),
    doctorId: z.uuid(),
    doctor: z.string(),
    currentVisit: z.object(doctorVisitSchema.shape).nullable(),
    totals: z.object(figureFields),
    branches: z.array(
      z.object({
        branchId: z.uuid(),
        branch: z.string(),
        branchName: z.string(),
        ...figureFields,
        active: z.boolean(),
      }),
    ),
  }),
);

const visitingDoctorSaleSchema = registry.register(
  'VisitingDoctorSale',
  z.object({
    id: z.uuid(),
    branchId: z.uuid(),
    branchCode: z.string(),
    branchName: z.string(),
    invoiceNo: z.string(),
    date: z.iso.date(),
    saleType: z.enum(SALE_TYPES),
    patientId: z.uuid(),
    patientNo: z.number().int(),
    patient: z.string(),
    phone: z.string().nullable(),
    total: moneyOutput,
    received: moneyOutput,
    remaining: moneyOutput,
    paymentStatus: z.enum(PAYMENT_STATUSES),
    estimated: z.boolean().openapi({
      description: 'true: no doctor was saved on the sale; counted because the patient saw this doctor',
    }),
  }),
);

const docs = securedDocs('Visiting doctors');
const base = '/admin/visiting-doctors';
const byId = z.object({ id: z.uuid() });
const listed = {
  description: 'Every visiting doctor with the schedule',
  ...jsonContent(dataEnvelope(z.array(visitingDoctorSchema))),
};
const removed = { description: 'Removed' };

registry.registerPath({
  ...docs,
  method: 'get',
  path: base,
  summary: 'Super Admin: doctors who work in every branch, with their schedule',
  responses: { 200: listed, ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: base,
  summary: 'Super Admin: let a doctor work in every branch',
  request: { body: jsonContent(addVisitingDoctorSchema) },
  responses: { 200: listed, ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'delete',
  path: `${base}/{id}`,
  summary: 'Super Admin: return a doctor to their own branch only',
  request: { params: byId },
  responses: { 204: removed, ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'post',
  path: `${base}/{id}/visits`,
  summary: 'Super Admin: add a stay; physical appointments on those dates are booked only at that branch',
  request: { params: byId, body: jsonContent(visitInputSchema) },
  responses: { 200: listed, ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'put',
  path: `${base}/{id}/visits/{visitId}`,
  summary: 'Super Admin: change a stay',
  request: { params: visitParamsSchema, body: jsonContent(visitInputSchema) },
  responses: { 200: listed, ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'delete',
  path: `${base}/{id}/visits/{visitId}`,
  summary: 'Super Admin: remove a stay',
  request: { params: visitParamsSchema },
  responses: { 204: removed, ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: `${base}/{id}/summary`,
  summary: 'Super Admin: sales and appointments of a visiting doctor, in all and per branch',
  request: { params: byId, query: z.object(periodFields) },
  responses: {
    200: { description: 'Summary', ...jsonContent(dataEnvelope(visitingDoctorSummarySchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: `${base}/{id}/sales`,
  summary: 'Super Admin: sales of a visiting doctor across every branch',
  request: { params: byId, query: visitingDoctorSalesQuerySchema },
  responses: {
    200: {
      description: 'Page',
      ...jsonContent(z.object({ data: z.array(visitingDoctorSaleSchema), meta: pageMetaSchema })),
    },
    ...errorResponses,
  },
});
