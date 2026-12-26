import { z } from 'zod';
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
import { listQuerySchema } from '../../lib/pagination';
import { dateInput } from '../../lib/validation';
import { SECTION_KEYS } from './consultation-section.entity';
import {
  AFFORDABILITY_LEVELS,
  CONSULTATION_CATEGORIES,
  CONSULTATION_STATUSES,
  FINANCIAL_ASSISTANCE_LEVELS,
  STORED_CONSULTATION_CATEGORIES,
  UNAFFORDABLE_ITEMS,
} from './consultation.entity';
import { SECTION_SCHEMAS } from './section-schemas';

export const consultationListQuerySchema = listQuerySchema(['date', 'createdAt'], '-date').extend({
  patientId: z.uuid().optional(),
  doctorId: z.uuid().optional(),
  status: z.enum(CONSULTATION_STATUSES).optional(),
  from: dateInput.optional(),
  to: dateInput.optional(),
  branchId: z.uuid().optional(),
});

export const sectionParamsSchema = z.object({ id: z.uuid(), key: z.enum(SECTION_KEYS) });
export const consultationStatusSchema = registry.register(
  'ConsultationStatusChange',
  z.object({ status: z.enum(CONSULTATION_STATUSES) }),
);
export const consultationCategorySchema = registry.register(
  'ConsultationCategoryChange',
  z.object({ category: z.enum(CONSULTATION_CATEGORIES).nullable() }),
);

const patientFlagFields = {
  loyalPatient: z.boolean(),
  affordability: z.enum(AFFORDABILITY_LEVELS).nullable().openapi({ description: 'Treatment affordability' }),
  unaffordableItem: z.enum(UNAFFORDABLE_ITEMS).nullable().openapi({
    description: 'What the patient cannot afford; only with affordability unable_to_afford',
  }),
  financialAssistance: z.enum(FINANCIAL_ASSISTANCE_LEVELS).nullable().openapi({
    description: 'Financial assistance level (25% off, 50% off or complimentary); null when not eligible',
  }),
};

export const patientFlagsSchema = registry.register('ConsultationPatientFlags', z.object(patientFlagFields));

export const patientFlagsChangeSchema = registry.register(
  'ConsultationPatientFlagsChange',
  z
    .object({
      loyalPatient: patientFlagFields.loyalPatient.optional(),
      affordability: patientFlagFields.affordability.optional(),
      unaffordableItem: patientFlagFields.unaffordableItem.optional(),
      financialAssistance: patientFlagFields.financialAssistance.optional(),
    })
    .refine((v) => Object.values(v).some((value) => value !== undefined), {
      message: 'Send at least one flag',
    }),
);

export type PatientFlagsChange = z.output<typeof patientFlagsChangeSchema>;

export type ConsultationListQuery = z.output<typeof consultationListQuerySchema>;

const ref = z.object({ id: z.uuid(), name: z.string() });

const mrsScoresSchema = z.object({
  somatic: z.number(),
  psychological: z.number(),
  urogenital: z.number(),
  total: z.number(),
  percentage: z.number(),
  severity: z.enum(['none', 'mild', 'moderate', 'severe']),
});

const sectionViewSchema = z
  .object({
    data: z.record(z.string(), z.unknown()),
    scores: mrsScoresSchema.optional(),
    updatedBy: z.uuid().nullable(),
    updatedAt: z.iso.datetime(),
  })
  .nullable();

const consultationSummarySchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  status: z.enum(CONSULTATION_STATUSES),
  category: z.enum(STORED_CONSULTATION_CATEGORIES).nullable(),
  flags: patientFlagsSchema,
  appointmentId: z.uuid(),
  appointment: z
    .object({
      id: z.uuid(),
      appointmentNo: z.number().int(),
      repeatNo: z.number().int().nullable(),
      date: z.iso.date(),
      timeFrom: z.string(),
      visitType: z.string(),
      mode: z.string(),
      status: z.string(),
    })
    .nullable(),
  patientId: z.uuid(),
  patient: z
    .object({
      id: z.uuid(),
      patientNo: z.number().int(),
      name: z.string(),
      phone: z.string(),
      age: z.number().nullable(),
      city: z.string(),
      bhrtStatus: z.string(),
    })
    .nullable(),
  doctorId: z.uuid(),
  doctor: ref.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});

export const consultationSchema = registry.register(
  'Consultation',
  consultationSummarySchema.extend({
    availableSections: z.array(z.enum(SECTION_KEYS)),
    sections: z.object(Object.fromEntries(SECTION_KEYS.map((k) => [k, sectionViewSchema]))),
  }),
);

for (const [key, schema] of Object.entries(SECTION_SCHEMAS)) {
  registry.register(`Section_${key}`, schema as z.ZodType);
}

const common = securedDocs('Consultations');
const byId = { params: idParamsSchema, query: branchQuerySchema };
const detail = (description: string) => ({ description, ...jsonContent(dataEnvelope(consultationSchema)) });

registry.registerPath({
  ...common,
  method: 'post',
  path: '/branch/appointments/{id}/consultation',
  summary:
    'Open the consultation (posSoft "Remarks") of an appointment; returns the existing one if already open',
  request: byId,
  responses: { 200: detail('Existing'), 201: detail('Opened'), ...errorResponses },
});

registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/appointments/{id}/consultation',
  summary: 'The consultation of an appointment',
  request: byId,
  responses: { 200: detail('Consultation'), ...errorResponses },
});

const consultationReportSchema = registry.register(
  'ConsultationReportRow',
  consultationSummarySchema.extend({
    report: z.object({
      age: z.number().int().nullable(),
      city: z.string().nullable(),
      country: z.string().nullable(),
      bmi: z.number().nullable(),
      bmiCategory: z.string().nullable(),
      menopauseStage: z.array(z.string()),
      menopauseType: z.array(z.string()),
      ageAtMenopause: z.string().nullable(),
      mrs: z.record(z.string(), z.number().nullable()).nullable(),
      mrsScores: z
        .object({
          somatic: z.number(),
          psychological: z.number(),
          urogenital: z.number(),
          total: z.number(),
          percentage: z.number(),
          severity: z.string(),
        })
        .nullable(),
      fsh: z.string().nullable(),
      estradiol: z.string().nullable(),
      totalTestosterone: z.string().nullable(),
      progesterone: z.array(z.string()),
      estradiolTreatment: z.array(z.string()),
      vaginal: z.array(z.string()),
      testosterone: z.array(z.string()),
      symptoms: z
        .record(z.string(), z.number().int().nullable())
        .openapi({ description: 'Ticked additional symptoms with their severity 0–3 (null when not rated)' }),
      stillOnTreatment: z.enum(['yes', 'no']).nullable(),
    }),
  }),
);

registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/consultations/report',
  summary:
    'Patient history report (posSoft): each visit with BMI, menopause status, MRS items and scores, FSH, estradiol, total testosterone and the BHRT treatments of its prescription',
  request: { query: consultationListQuerySchema },
  responses: {
    200: { description: 'Page', ...jsonContent(pageEnvelope(consultationReportSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/consultations',
  summary: 'List consultations (doctors see only their own)',
  request: { query: consultationListQuerySchema },
  responses: {
    200: { description: 'Page', ...jsonContent(pageEnvelope(consultationSummarySchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/consultations/{id}',
  summary: 'Consultation with every section; availableSections lists the tabs to show',
  request: byId,
  responses: { 200: detail('Consultation'), ...errorResponses },
});

registry.registerPath({
  ...common,
  method: 'put',
  path: '/branch/consultations/{id}/sections/{key}',
  summary:
    'Save one section (replaces it). The body is the section schema Section_<key> in docs/CLINICAL_FIELDS.md. basic_info also updates the patient name, age, city and country; referral updates the date of birth.',
  request: {
    params: sectionParamsSchema,
    query: branchQuerySchema,
    body: jsonContent(z.record(z.string(), z.unknown())),
  },
  responses: {
    200: {
      description: 'Saved',
      ...jsonContent(
        dataEnvelope(
          z.object({
            key: z.enum(SECTION_KEYS),
            section: sectionViewSchema,
            availableSections: z.array(z.enum(SECTION_KEYS)),
          }),
        ),
      ),
    },
    422: { ...errorResponses[409], description: 'Section not available for this consultation' },
    ...errorResponses,
  },
});

registry.registerPath({
  ...common,
  method: 'post',
  path: '/branch/consultations/{id}/status',
  summary: 'Mark a consultation open or completed',
  request: { ...byId, body: jsonContent(consultationStatusSchema) },
  responses: { 200: detail('Updated'), ...errorResponses },
});

registry.registerPath({
  ...common,
  method: 'post',
  path: '/branch/consultations/{id}/category',
  summary: 'Set the visit category (celebrity, male patient, VIP, …) or clear it',
  request: { ...byId, body: jsonContent(consultationCategorySchema) },
  responses: { 200: detail('Updated'), ...errorResponses },
});

registry.registerPath({
  ...common,
  method: 'patch',
  path: '/branch/consultations/{id}/flags',
  summary:
    'Set patient flags: Loyal Patient, treatment affordability (with what the patient cannot afford) and financial assistance level. Send only what changes; choosing another affordability clears unaffordableItem.',
  request: { ...byId, body: jsonContent(patientFlagsChangeSchema) },
  responses: { 200: detail('Updated'), ...errorResponses },
});

registry.registerPath({
  ...common,
  method: 'delete',
  path: '/branch/consultations/{id}',
  summary: 'Remove a consultation and its sections (soft delete)',
  request: byId,
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});

registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/consultations/{id}/referral-letter',
  summary: 'Data for the "Referred to Specialist" letter',
  request: byId,
  responses: {
    200: {
      description: 'Letter data',
      ...jsonContent(
        dataEnvelope(
          z.object({
            company: z
              .object({
                name: z.string(),
                phone: z.string().nullable(),
                email: z.string().nullable(),
                logoPath: z.string().nullable(),
              })
              .nullable(),
            referral: z.record(z.string(), z.unknown()),
            patient: z.object({
              patientNo: z.number().int(),
              name: z.string(),
              phone: z.string(),
              dateOfBirth: z.iso.date().nullable(),
            }),
            doctor: ref.nullable(),
          }),
        ),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/patients/{id}/mrs-history',
  summary:
    'Each visit of the patient with its MRS scores and the additional symptoms of the same visit (this branch)',
  request: byId,
  responses: {
    200: {
      description: 'History',
      ...jsonContent(
        dataEnvelope(
          z.array(
            z.object({
              consultationId: z.uuid(),
              date: z.iso.date().openapi({ description: 'MRS date of the visit, or the appointment date' }),
              scores: mrsScoresSchema.nullable(),
              symptoms: z.array(z.object({ key: z.string(), severity: z.number().int().nullable() })),
              otherSymptoms: z.string().nullable(),
            }),
          ),
        ),
      ),
    },
    ...errorResponses,
  },
});

export const consultationHistorySchema = registry.register(
  'ConsultationHistory',
  z.object({
    visits: z.array(
      z.object({
        id: z.uuid(),
        appointmentNo: z.number().int(),
        repeatNo: z.number().int().nullable(),
        date: z.iso.date(),
        visitType: z.string(),
        status: z.string(),
        issues: z.string().nullable(),
        remark: z.string().nullable(),
        thisVisit: z.boolean().openapi({ description: 'The appointment of this consultation' }),
        plan: z.string().nullable().openapi({
          description: 'Plan from the Clinical remarks of that visit (HTML: p, strong, em, u, s, ul, ol, li)',
        }),
        doctor: z.string().nullable(),
      }),
    ),
    prescriptions: z.array(
      z.object({
        id: z.uuid(),
        prescriptionNo: z.number().int(),
        date: z.iso.date(),
        doctor: z.string().nullable(),
        thisVisit: z.boolean(),
        previous: z.boolean(),
      }),
    ),
    previousSymptoms: z
      .object({
        appointmentNo: z.number().int(),
        repeatNo: z.number().int().nullable(),
        date: z.iso.date(),
        symptoms: z.array(z.string()),
        severity: z.record(z.string(), z.number()),
      })
      .nullable(),
  }),
);

const previousEntrySchema = z.object({
  consultationId: z.uuid(),
  appointmentNo: z.number().int(),
  repeatNo: z.number().int().nullable(),
  date: z.string(),
  data: z.record(z.string(), z.unknown()),
});

registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/consultations/{id}/previous',
  summary:
    'Saved sections of the patient’s earlier visits (up to this visit date), newest first, per section key. Used to start a new visit from the last values and to show each field’s history.',
  request: byId,
  responses: {
    200: {
      description: 'Earlier sections',
      ...jsonContent(
        dataEnvelope(
          z.object({ sections: z.partialRecord(z.enum(SECTION_KEYS), z.array(previousEntrySchema)) }),
        ),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...common,
  method: 'get',
  path: '/branch/consultations/{id}/history',
  summary:
    'The patient’s other appointments with the plan from their clinical remarks, every prescription (previous or new), and the additional symptoms of the last earlier visit',
  request: byId,
  responses: {
    200: { description: 'History', ...jsonContent(dataEnvelope(consultationHistorySchema)) },
    ...errorResponses,
  },
});
