import { z } from 'zod';
import {
  branchQuerySchema,
  dataEnvelope,
  errorResponses,
  idParamsSchema,
  jsonContent,
  pageEnvelope,
} from '../../lib/http';
import { VISIT_TYPES } from '../appointments/appointment.entity';
import { registry } from '../../lib/openapi';
import { securedDocs } from '../../lib/openapi-crud';
import { listQuerySchema } from '../../lib/pagination';
import { atLeastOneField, dateInput, optionalText, optionalUuid, requiredText } from '../../lib/validation';
import { PRESCRIPTION_CATEGORIES } from './prescription-catalog-item.entity';
import { FOLLOWUP_CHANGE_SOURCES, TEMPLATE_VERSIONS } from './prescription.entity';
import { APP_ACCESS_STATUSES } from '../patient-app/app-access';
import {
  CLINICAL_PROGRESS,
  COMPLAINTS,
  MENOPAUSE_STAGES,
  MENOPAUSE_TYPES,
  DIAGNOSES,
  TREATMENT_PLAN,
  TREATMENT_ADHERENCE,
} from '../consultations/section-schemas';
import {
  AFFORDABILITY_LEVELS,
  CONSULTATION_CATEGORIES,
  FINANCIAL_ASSISTANCE_LEVELS,
  STORED_CONSULTATION_CATEGORIES,
  UNAFFORDABLE_ITEMS,
} from '../consultations/consultation.entity';

export const followupChangeSchema = registry.register(
  'FollowupChange',
  z
    .object({
      via: z.enum(FOLLOWUP_CHANGE_SOURCES).openapi({ description: 'dashboard or app (the doctor app)' }),
      at: z.iso.datetime(),
      by: z.string().nullable().openapi({ description: 'Name of the staff member who changed it' }),
    })
    .nullable()
    .openapi({
      description:
        'Last change of the follow up date after the prescription was written; null if never changed',
    }),
);

const catalogFields = z.object({
  category: z.enum(PRESCRIPTION_CATEGORIES),
  groupName: requiredText(1, 150),
  name: requiredText(1, 255),
  defaultDose: optionalText(2000),
  defaultInstructions: optionalText(5000),
  productId: optionalUuid,
  sortOrder: z.number().int().min(0).max(100000).optional(),
  isActive: z.boolean().optional(),
});

export const createCatalogItemSchema = registry.register('CreatePrescriptionCatalogItem', catalogFields);
export const updateCatalogItemSchema = registry.register(
  'UpdatePrescriptionCatalogItem',
  atLeastOneField(catalogFields),
);
export const catalogQuerySchema = z.object({
  category: z.enum(PRESCRIPTION_CATEGORIES).optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  branchId: z.uuid().optional(),
});

const itemInput = z
  .object({
    catalogItemId: z.uuid().optional(),
    category: z.enum(PRESCRIPTION_CATEGORIES).optional(),
    groupName: z.string().trim().min(1).max(150).optional(),
    name: z.string().trim().min(1).max(255).optional(),
    dose: optionalText(2000),
    instructions: optionalText(5000),
    optional: z.boolean().optional(),
  })
  .refine((v) => v.catalogItemId || (v.name && v.category), {
    message: 'Pick a catalog item, or give a name and category',
    path: ['catalogItemId'],
  });

const notesSchema = z.object({
  blood: optionalText(5000),
  imaging: optionalText(5000),
  supplements: optionalText(5000),
  skinCare: optionalText(5000),
  hairCare: optionalText(5000),
});

const prescriptionFields = {
  date: dateInput.optional(),
  diagnosis: requiredText(1, 5000),
  notes: notesSchema.default({}),
  planTreatment: optionalText(50000),
  followupDate: dateInput,
  items: z.array(itemInput).max(200).default([]),
};

const followupAfterVisit = (v: { date?: string; followupDate?: string }) =>
  !v.date || !v.followupDate || v.followupDate >= v.date;
const followupMessage = {
  message: 'The follow up date cannot be before the prescription date',
  path: ['followupDate'],
};

export const createPrescriptionSchema = registry.register(
  'CreatePrescription',
  z
    .object({
      patientId: z.uuid().optional(),
      doctorId: z.uuid().optional().openapi({ description: 'Required unless the user is a doctor' }),
      consultationId: z.uuid().optional().openapi({ description: 'Patient and doctor are taken from it' }),
      ...prescriptionFields,
    })
    .refine((v) => v.patientId || v.consultationId, {
      message: 'Provide patientId or consultationId',
      path: ['patientId'],
    })
    .refine(followupAfterVisit, followupMessage),
);

export const updatePrescriptionSchema = registry.register(
  'UpdatePrescription',
  atLeastOneField(
    z.object({
      date: dateInput,
      diagnosis: requiredText(1, 5000),
      notes: notesSchema,
      planTreatment: z.string().trim().max(50000).nullable(),
      followupDate: dateInput,
      items: z.array(itemInput).max(200),
    }),
  ).refine(followupAfterVisit, followupMessage),
);

export const FOLLOW_UP_STATES = ['upcoming', 'overdue', 'not_booked', 'booked', 'done'] as const;

export const FOLLOW_UP_DATE_FILTERS = ['with_date', 'no_date', 'all'] as const;
export const FOLLOW_UP_PATIENT_FILTERS = ['prescribed', 'new', 'all'] as const;

export const FOLLOW_UP_APPOINTMENTS = ['booked', 'not_booked', 'visited'] as const;
export const LAST_MESSAGE_WINDOWS = ['today', 'week', 'month', 'older', 'never'] as const;
export const FOLLOW_UP_FLAGS = [
  'loyal_patient',
  'financial_assistance',
  ...FINANCIAL_ASSISTANCE_LEVELS.map((level) => `financial_assistance:${level}` as const),
  ...AFFORDABILITY_LEVELS.map((level) => `affordability:${level}` as const),
  ...UNAFFORDABLE_ITEMS.map((item) => `unaffordable:${item}` as const),
  ...CONSULTATION_CATEGORIES.map((category) => `category:${category}` as const),
] as const;

export const CLINICAL_FILTER_KEYS = [
  'menopauseStage',
  'menopauseType',
  'diagnosis',
  'complaint',
  'adherence',
  'progress',
  'treatment',
] as const;

const clinicalFilter = (values: readonly [string, ...string[]], label: string) =>
  z
    .enum(values)
    .optional()
    .openapi({
      description: `Super admin only: ${label} in the latest Clinical Remarks of the patient in the branch`,
    });

export const followUpListQuerySchema = listQuerySchema(
  ['followupDate', 'date', 'lastMessageAt'],
  'followupDate',
).extend({
  from: dateInput.optional(),
  to: dateInput.optional(),
  doctorId: z.uuid().optional(),
  state: z.enum(FOLLOW_UP_STATES).optional().openapi({
    description:
      'upcoming: the follow up date is today or later; overdue: the date has passed and no appointment was booked; not_booked: no appointment after the prescription yet; booked: the next appointment is booked; done: the next appointment is completed (the follow up happened)',
  }),
  menopauseStage: clinicalFilter(MENOPAUSE_STAGES, 'menopause stage'),
  menopauseType: clinicalFilter(MENOPAUSE_TYPES, 'menopause type'),
  diagnosis: clinicalFilter(DIAGNOSES, 'other clinical diagnosis'),
  complaint: clinicalFilter(COMPLAINTS, 'complaint'),
  adherence: clinicalFilter(TREATMENT_ADHERENCE, 'treatment adherence'),
  progress: clinicalFilter(CLINICAL_PROGRESS, 'clinical progress'),
  treatment: clinicalFilter(
    TREATMENT_PLAN,
    'treatment plan (therapies, or an Other item: labs ordered, imaging ordered, lifestyle counseling, referred to specialist)',
  ),
  followup: z.enum(FOLLOW_UP_DATE_FILTERS).default('with_date').openapi({
    description:
      'with_date (default): only patients whose latest prescription has a follow up date; no_date: only those without one; all: both. Patients without a prescription are not affected by with_date',
  }),
  patients: z.enum(FOLLOW_UP_PATIENT_FILTERS).default('prescribed').openapi({
    description:
      'prescribed (default): patients with a prescription; new: patients with an appointment up to today (not cancelled) but no prescription yet; all: both. Doctors see only their own',
  }),
  city: z.string().trim().max(100).optional().openapi({ description: 'Part of the patient city' }),
  occupation: z.string().trim().max(150).optional().openapi({ description: 'Occupation, any case' }),
  husbandOccupation: z
    .string()
    .trim()
    .max(150)
    .optional()
    .openapi({ description: "Husband's occupation, any case" }),
  lastVisitType: z.enum(VISIT_TYPES).optional().openapi({
    description:
      'Type of the last visit (latest completed appointment): new or followup. Patients without one are left out',
  }),
  visitFrom: dateInput.optional().openapi({
    description:
      'Last visit (lastVisit: the latest completed appointment) on or after this date. With patients=all it is the appointment date instead: every patient with an appointment of any status, cancelled too, in the range',
  }),
  visitTo: dateInput.optional().openapi({
    description: 'Last visit (lastVisit: the latest completed appointment) on or before this date',
  }),
  appointmentFrom: dateInput
    .optional()
    .openapi({ description: 'Next appointment on or after this date (hides rows without one)' }),
  appointmentTo: dateInput
    .optional()
    .openapi({ description: 'Next appointment on or before this date (hides rows without one)' }),
  appointment: z.enum(FOLLOW_UP_APPOINTMENTS).optional().openapi({
    description:
      'booked: the next appointment is booked and not done yet; not_booked: no appointment after the prescription; visited: the next appointment is completed',
  }),
  app: z.enum(APP_ACCESS_STATUSES).optional().openapi({
    description:
      'active: uses the patient app; invited: has a clinic code but has not logged in yet; not_invited: no app and no valid code; disabled: app access turned off',
  }),
  flag: z.enum(FOLLOW_UP_FLAGS).optional().openapi({
    description:
      'Patient flag from the latest consultation: loyal_patient, financial_assistance (any level) or financial_assistance:<off_25, off_50, complimentary>, affordability:<no_budget_constraints, limited_budget, unable_to_afford>, unaffordable:<medication, follow_up_appointment, skincare, supplements>, category:<celebrity, male_patient, transgender, cancer_survivor, medical_professional, vip, complex_case, challenging, bitter, overseas>',
  }),
  lastMessage: z.enum(LAST_MESSAGE_WINDOWS).optional().openapi({
    description:
      'When the patient last wrote in chat (to any doctor): today, week (last 7 days), month (last 30 days), older (more than 30 days ago) or never',
  }),
});

export const followUpSchema = registry.register(
  'FollowUpPatient',
  z.object({
    prescriptionId: z.uuid().nullable().openapi({ description: 'Null for a patient without a prescription' }),
    prescriptionNo: z.number().int().nullable(),
    consultationId: z.uuid().nullable(),
    date: z.iso.date().openapi({
      description: 'Date of the latest prescription, or of the latest appointment when there is none',
    }),
    lastVisit: z.iso.date().openapi({
      description:
        'Last visit: date of the latest completed appointment of the patient in the branch (with that doctor when the list is one doctor). Falls back to date when there is none. visitFrom, visitTo and sort=date use it',
    }),
    followupDate: z.iso
      .date()
      .nullable()
      .openapi({ description: 'null when the prescription has no follow up date' }),
    followupChange: followupChangeSchema,
    patient: z.object({
      id: z.uuid(),
      patientNo: z.number().int(),
      name: z.string(),
      phone: z.string(),
      city: z.string().nullable(),
      occupation: z
        .string()
        .nullable()
        .openapi({ description: 'From the latest basic information that has one' }),
      husbandOccupation: z.string().nullable(),
      app: z
        .object({ status: z.enum(APP_ACCESS_STATUSES), lastLoginAt: z.iso.datetime().nullable() })
        .openapi({ description: 'Whether the patient uses the patient app' }),
      flags: z
        .object({
          loyalPatient: z.boolean(),
          affordability: z.enum(AFFORDABILITY_LEVELS).nullable(),
          unaffordableItem: z.enum(UNAFFORDABLE_ITEMS).nullable(),
          financialAssistance: z.enum(FINANCIAL_ASSISTANCE_LEVELS).nullable(),
          category: z.enum(STORED_CONSULTATION_CATEGORIES).nullable(),
        })
        .openapi({ description: 'Patient flags from the latest consultation in this branch' }),
      lastMessageAt: z.iso
        .datetime()
        .nullable()
        .openapi({ description: 'When the patient last wrote in chat to any doctor; null if never' }),
    }),
    labResultsUploaded: z.boolean().openapi({
      description:
        'The latest Clinical Remarks have Labs ordered and a medical record was uploaded after that visit was saved',
    }),
    followUpDone: z
      .boolean()
      .openapi({ description: 'The next appointment after the prescription is completed' }),
    doctor: z.object({ id: z.uuid(), name: z.string() }),
    branch: z
      .object({ id: z.uuid(), code: z.string(), name: z.string() })
      .openapi({ description: 'Branch of the prescription' }),
    nextAppointment: z
      .object({ id: z.uuid(), date: z.iso.date(), timeFrom: z.string(), status: z.string() })
      .nullable()
      .openapi({
        description:
          'First appointment of the patient in the prescription branch after the prescription, if any',
      }),
    rangeAppointment: z
      .object({ id: z.uuid(), date: z.iso.date(), timeFrom: z.string(), status: z.string() })
      .nullable()
      .openapi({
        description:
          'With patients=all and visitFrom or visitTo: the latest appointment of the patient in that range (any status, cancelled too). Otherwise null',
      }),
  }),
);

export const prescriptionListQuerySchema = listQuerySchema(
  ['date', 'createdAt', 'prescriptionNo'],
  '-date',
).extend({
  patientId: z.uuid().optional(),
  patientNo: z.coerce.number().int().positive().optional(),
  doctorId: z.uuid().optional(),
  consultationId: z.uuid().optional(),
  templateVersion: z.enum(TEMPLATE_VERSIONS).optional(),
  from: dateInput.optional(),
  to: dateInput.optional(),
  branchId: z.uuid().optional(),
});

export type CreateCatalogItemInput = z.output<typeof createCatalogItemSchema>;
export type UpdateCatalogItemInput = z.output<typeof updateCatalogItemSchema>;
export type CatalogQuery = z.output<typeof catalogQuerySchema>;
export type PrescriptionItemInput = z.output<typeof itemInput>;
export type CreatePrescriptionInput = z.output<typeof createPrescriptionSchema>;
export type UpdatePrescriptionInput = z.output<typeof updatePrescriptionSchema>;
export type PrescriptionListQuery = z.output<typeof prescriptionListQuerySchema>;
export type FollowUpListQuery = z.output<typeof followUpListQuerySchema>;

const ref = z.object({ id: z.uuid(), name: z.string() });

export const catalogItemSchema = registry.register(
  'PrescriptionCatalogItem',
  z.object({
    id: z.uuid(),
    code: z.string(),
    category: z.enum(PRESCRIPTION_CATEGORIES),
    groupName: z.string(),
    name: z.string(),
    defaultDose: z.string().nullable(),
    defaultInstructions: z.string().nullable(),
    productId: z.uuid().nullable(),
    sortOrder: z.number().int(),
    isActive: z.boolean(),
  }),
);

const itemSchema = z.object({
  id: z.uuid(),
  catalogItemId: z.uuid().nullable(),
  category: z.enum(PRESCRIPTION_CATEGORIES),
  groupName: z.string(),
  name: z.string(),
  dose: z.string().nullable(),
  instructions: z.string().nullable(),
  optional: z.boolean(),
  sortOrder: z.number().int(),
});

export const prescriptionSchema = registry.register(
  'Prescription',
  z.object({
    id: z.uuid(),
    prescriptionNo: z.number().int().openapi({ description: 'Shown as PRE#<number>' }),
    branchId: z.uuid(),
    patientId: z.uuid(),
    patient: z
      .object({ id: z.uuid(), patientNo: z.number().int(), name: z.string(), phone: z.string() })
      .nullable(),
    doctorId: z.uuid(),
    doctor: ref.nullable(),
    consultationId: z.uuid().nullable(),
    date: z.iso.date(),
    diagnosis: z.string(),
    notes: z.record(z.string(), z.string().nullable()),
    planTreatment: z.string().nullable(),
    followupDate: z.iso.date().nullable(),
    followupChange: followupChangeSchema,
    templateVersion: z.enum(TEMPLATE_VERSIONS),
    items: z.array(itemSchema),
    createdBy: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
);

export const prescriptionOverviewSchema = registry.register(
  'PrescriptionOverview',
  prescriptionSchema.extend({
    branch: z.object({ id: z.uuid(), code: z.string(), name: z.string() }).nullable(),
  }),
);

const printSchema = registry.register(
  'PrescriptionPrint',
  z.object({
    company: z
      .object({ name: z.string(), phone: z.string().nullable(), logoPath: z.string().nullable() })
      .nullable(),
    doctor: z.object({
      name: z.string(),
      phone: z.string().nullable(),
      details: z.string().nullable(),
      signatureUrl: z.string().nullable(),
    }),
    patient: z.object({
      patientNo: z.number().int(),
      name: z.string(),
      phone: z.string(),
      age: z.number().nullable(),
      city: z.string(),
      country: z.string().nullable(),
    }),
    prescription: prescriptionSchema.omit({ items: true }),
    sections: z.array(
      z.object({
        category: z.enum(PRESCRIPTION_CATEGORIES),
        note: z.string().nullable(),
        groups: z.array(z.object({ groupName: z.string(), items: z.array(itemSchema) })),
      }),
    ),
  }),
);

const catalogDocs = securedDocs('Prescription catalog');
const docs = securedDocs('Prescriptions');
const byId = { params: idParamsSchema, query: branchQuerySchema };
const one = (description: string, schema: z.ZodType) => ({
  description,
  ...jsonContent(dataEnvelope(schema)),
});

registry.registerPath({
  ...catalogDocs,
  method: 'get',
  path: '/branch/prescription-catalog',
  summary: 'Prescription items of the branch in form order (active only unless includeInactive=true)',
  request: { query: catalogQuerySchema },
  responses: { 200: one('Catalog', z.array(catalogItemSchema)), ...errorResponses },
});
registry.registerPath({
  ...catalogDocs,
  method: 'post',
  path: '/branch/prescription-catalog',
  summary: 'Add a catalog item (Branch Admin)',
  request: { query: branchQuerySchema, body: jsonContent(createCatalogItemSchema) },
  responses: { 201: one('Created', catalogItemSchema), ...errorResponses },
});
registry.registerPath({
  ...catalogDocs,
  method: 'patch',
  path: '/branch/prescription-catalog/{id}',
  summary: 'Edit or deactivate a catalog item (Branch Admin)',
  request: { ...byId, body: jsonContent(updateCatalogItemSchema) },
  responses: { 200: one('Updated', catalogItemSchema), ...errorResponses },
});
registry.registerPath({
  ...catalogDocs,
  method: 'delete',
  path: '/branch/prescription-catalog/{id}',
  summary: 'Remove a catalog item (Branch Admin); old prescriptions keep their copy',
  request: byId,
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/prescriptions',
  summary: 'List prescriptions (doctors see only their own); search by PRE# or patient',
  request: { query: prescriptionListQuerySchema },
  responses: {
    200: { description: 'Page', ...jsonContent(pageEnvelope(prescriptionSchema)) },
    ...errorResponses,
  },
});
registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/prescriptions/follow-ups',
  summary:
    'Follow-up patients: the latest prescription of each patient with its follow up date, oldest date first, and whether the next appointment is booked (doctors see only their own; a super admin without branchId sees every branch)',
  request: { query: followUpListQuerySchema.extend({ branchId: z.uuid().optional() }) },
  responses: {
    200: { description: 'Page', ...jsonContent(pageEnvelope(followUpSchema)) },
    ...errorResponses,
  },
});
registry.registerPath({
  ...docs,
  method: 'get',
  path: '/admin/prescriptions',
  summary: 'All-branches access: prescriptions across every branch, with a branch filter',
  request: { query: prescriptionListQuerySchema },
  responses: {
    200: { description: 'Page', ...jsonContent(pageEnvelope(prescriptionOverviewSchema)) },
    ...errorResponses,
  },
});
registry.registerPath({
  ...docs,
  method: 'post',
  path: '/branch/prescriptions',
  summary: 'Write a prescription. Catalog items copy their name, dose and instructions unless overridden.',
  request: { query: branchQuerySchema, body: jsonContent(createPrescriptionSchema) },
  responses: { 201: one('Created', prescriptionSchema), ...errorResponses },
});
registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/prescriptions/{id}',
  summary: 'Get a prescription',
  request: byId,
  responses: { 200: one('Prescription', prescriptionSchema), ...errorResponses },
});
registry.registerPath({
  ...docs,
  method: 'patch',
  path: '/branch/prescriptions/{id}',
  summary: 'Edit a prescription; "items" replaces the item list. Audited.',
  request: { ...byId, body: jsonContent(updatePrescriptionSchema) },
  responses: { 200: one('Updated', prescriptionSchema), ...errorResponses },
});
registry.registerPath({
  ...docs,
  method: 'delete',
  path: '/branch/prescriptions/{id}',
  summary: 'Remove a prescription (soft delete, audited)',
  request: byId,
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});
registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/prescriptions/{id}/print',
  summary:
    'Data for the printed prescription, grouped in posSoft order, with a signed signature URL. Read only: any doctor (not only the writer) and anyone with consultations.view can open it, for prescriptions of this branch or of a patient who visited this branch',
  request: byId,
  responses: { 200: one('Print data', printSchema), ...errorResponses },
});
registry.registerPath({
  ...docs,
  method: 'get',
  path: '/admin/prescriptions/{id}/print',
  summary: 'All-branches access: print data for a prescription in any branch',
  request: { params: idParamsSchema },
  responses: { 200: one('Print data', printSchema), ...errorResponses },
});
