import { z } from 'zod';
import { dataEnvelope, errorResponses, jsonContent } from '../../lib/http';
import { registry } from '../../lib/openapi';
import { securedDocs } from '../../lib/openapi-crud';
import { STORED_CONSULTATION_CATEGORIES } from '../consultations/consultation.entity';
import { patientOptionSchema, patientSchema } from '../patients/patients.schemas';

export const patientActivitySearchSchema = z.object({
  search: z.string().trim().min(1).max(100).optional(),
});

export const patientActivityParamsSchema = z.object({ patientId: z.uuid() });

export const patientActivityQuerySchema = z.object({
  category: z.enum(STORED_CONSULTATION_CATEGORIES).optional(),
});

const activityAppointmentSchema = z.object({
  id: z.uuid(),
  appointmentNo: z.number().int(),
  repeatNo: z.number().int().nullable(),
  date: z.iso.date(),
  timeFrom: z.string(),
  status: z.string(),
  visitType: z.string(),
  mode: z.string(),
  branchId: z.uuid(),
  branchName: z.string(),
  branchCode: z.string(),
  doctor: z.string().nullable(),
  received: z.string().openapi({ description: 'Money received for the appointment (sum of its payments)' }),
  consultationId: z.uuid().nullable(),
  category: z.enum(STORED_CONSULTATION_CATEGORIES).nullable(),
});

const activitySaleSchema = z.object({
  id: z.uuid(),
  invoiceNo: z.string(),
  saleType: z.string(),
  date: z.iso.date(),
  total: z.string(),
  paymentStatus: z.string(),
  received: z.string(),
  remaining: z.string(),
  branchName: z.string(),
  branchCode: z.string(),
});

export const patientActivitySchema = registry.register(
  'PatientActivity',
  z.object({
    patient: patientSchema,
    appointments: z.array(activityAppointmentSchema),
    sales: z.array(activitySaleSchema),
    summary: z.object({
      appointments: z.number().int(),
      sales: z.number().int(),
      salesTotal: z.string(),
      categoryCounts: z.record(z.enum(STORED_CONSULTATION_CATEGORIES), z.number().int()),
    }),
  }),
);

const docs = securedDocs('Patient activity');

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/admin/patient-activity',
  summary: 'Super admin: search patients across every branch for the activity view',
  request: { query: patientActivitySearchSchema },
  responses: {
    200: { description: 'Patients', ...jsonContent(dataEnvelope(z.array(patientOptionSchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/admin/patient-activity/{patientId}',
  summary: 'Super admin: a patient appointments and sales across every branch, with the visit category',
  request: { params: patientActivityParamsSchema, query: patientActivityQuerySchema },
  responses: {
    200: { description: 'Activity', ...jsonContent(dataEnvelope(patientActivitySchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/patient-activity/{patientId}',
  summary: 'A patient appointments and sales in this branch (a doctor sees only their own appointments)',
  request: { params: patientActivityParamsSchema, query: patientActivityQuerySchema },
  responses: {
    200: { description: 'Activity', ...jsonContent(dataEnvelope(patientActivitySchema)) },
    ...errorResponses,
  },
});
