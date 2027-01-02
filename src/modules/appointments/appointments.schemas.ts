import { z } from 'zod';
import {
  branchQuerySchema,
  dataEnvelope,
  errorResponses,
  idParamsSchema,
  jsonContent,
  pageEnvelope,
  pageMetaSchema,
} from '../../lib/http';
import { registry } from '../../lib/openapi';
import { securedDocs } from '../../lib/openapi-crud';
import { listQuerySchema } from '../../lib/pagination';
import {
  atLeastOneField,
  dateInput,
  moneyInput,
  moneyOutput,
  optionalText,
  today,
} from '../../lib/validation';
import { ACCOUNT_TYPES } from '../accounts/account-sheet.entity';
import { BHRT_STATUSES } from '../patients/patient.entity';
import { patientFields } from '../patients/patients.schemas';
import {
  APPOINTMENT_MODES,
  APPOINTMENT_SOURCES,
  APPOINTMENT_STATUSES,
  VISIT_TYPES,
} from './appointment.entity';
import { APP_ACCESS_STATUSES } from '../patient-app/app-access';
import { PAYMENT_METHODS } from './appointment-payment.entity';

export const timeInput = z
  .string()
  .trim()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Use HH:mm')
  .transform((v) => (v.length === 5 ? `${v}:00` : v))
  .openapi({ example: '10:30' });

export const patientAppAccessSchema = registry.register(
  'AppointmentPatientApp',
  z
    .object({
      status: z.enum(APP_ACCESS_STATUSES),
      lastLoginAt: z.iso.datetime().nullable(),
    })
    .openapi({ description: 'Whether the patient uses the patient app' }),
);

const paymentDate = dateInput.refine((d) => d <= today(), 'The payment date cannot be in the future');

const positiveMoney = moneyInput.refine((v) => Number(v) > 0, 'Must be greater than zero');

const senderFields = {
  senderBank: optionalText(150),
  senderAccountTitle: optionalText(150),
  senderAccountNo: optionalText(100),
};

export const paymentInputSchema = registry.register(
  'AppointmentPaymentInput',
  z.object({
    method: z.enum(PAYMENT_METHODS),
    amount: positiveMoney,
    date: paymentDate.optional(),
    accountSheetId: z.uuid().openapi({ description: 'The receiving account sheet' }),
    ...senderFields,
    proofIndex: z
      .number()
      .int()
      .min(0)
      .max(9)
      .optional()
      .openapi({ description: 'Index of the screenshot in the "paymentProofs" files (online payments)' }),
  }),
);

const discountFields = {
  discountAmount: moneyInput.optional().openapi({
    description:
      'Discount on the fee, entered by hand (capped at the fee). Unpaid fee stays as remaining. Left out on edit: the discount stays.',
  }),
  discountRequestId: z.uuid().optional().openapi({
    description: "The Super Admin's approved appointment discount request, needed above 5%",
  }),
};

const timeRangeValid = (v: { timeFrom?: string; timeTo?: string }) =>
  !v.timeFrom || !v.timeTo || v.timeTo > v.timeFrom;
const timeRangeIssue = { message: 'Time to must be after time from', path: ['timeTo'] };

export const createAppointmentSchema = registry.register(
  'CreateAppointment',
  z
    .object({
      patientId: z.uuid().optional(),
      patient: patientFields.optional().openapi({ description: 'Create the patient inline, as posSoft did' }),
      doctorId: z.uuid(),
      date: dateInput,
      timeFrom: timeInput,
      timeTo: timeInput,
      mode: z.enum(APPOINTMENT_MODES),
      visitType: z.enum(VISIT_TYPES),
      issues: optionalText(20000),
      fee: moneyInput
        .optional()
        .openapi({ description: "Appointment fee. Defaults to the doctor's consultation fee" }),
      medicalRecord: z
        .object({ note: optionalText(20000), date: dateInput.optional() })
        .optional()
        .openapi({ description: 'Optional medical record; its files go in "medicalRecordFiles"' }),
      payments: z.array(paymentInputSchema).max(10).default([]),
      ...discountFields,
      repeatOfId: z.uuid().optional().openapi({
        description:
          'Book a repeat visit of an earlier completed appointment of the same patient. It is numbered APP#<number>.<repeat>, its fee is 0 and it takes no payments.',
      }),
    })
    .refine((v) => (v.patientId ? 1 : 0) + (v.patient ? 1 : 0) === 1, {
      message: 'Provide either patientId or patient',
      path: ['patientId'],
    })
    .refine(timeRangeValid, timeRangeIssue)
    .refine((v) => !v.repeatOfId || v.patientId, {
      message: 'A repeat visit is for an existing patient',
      path: ['patientId'],
    })
    .refine((v) => !v.repeatOfId || v.payments.length === 0, {
      message: 'A repeat visit has no fee, so it takes no payments',
      path: ['payments'],
    }),
);

export const updateAppointmentSchema = registry.register(
  'UpdateAppointment',
  atLeastOneField(
    z.object({
      branchId: z.uuid().openapi({
        description:
          'Move the appointment to another branch. Needs doctorId of that branch, and a receiving account for every existing payment and refund.',
      }),
      patientId: z.uuid(),
      doctorId: z.uuid(),
      date: dateInput,
      timeFrom: timeInput,
      timeTo: timeInput,
      mode: z.enum(APPOINTMENT_MODES),
      visitType: z.enum(VISIT_TYPES),
      issues: z.string().trim().max(20000).nullable(),
      fee: moneyInput,
      paymentAccounts: z
        .array(z.object({ paymentId: z.uuid(), accountSheetId: z.uuid() }))
        .openapi({ description: 'When moving branch: the new-branch account for each existing payment' }),
      refundAccounts: z
        .array(z.object({ refundId: z.uuid(), accountSheetId: z.uuid() }))
        .openapi({ description: 'When moving branch: the new-branch account for each existing refund' }),
      ...discountFields,
    }),
  ).refine(timeRangeValid, timeRangeIssue),
);

export const branchAccountsQuerySchema = z.object({ forBranchId: z.uuid() });

export const branchAccountSchema = registry.register(
  'BranchAccountSheet',
  z.object({
    id: z.uuid(),
    accountName: z.string(),
    accountCode: z.string(),
    type: z.enum(ACCOUNT_TYPES),
    bankName: z.string().nullable(),
  }),
);

export const appointmentStatusSchema = registry.register(
  'AppointmentStatusChange',
  z.object({
    status: z.enum(APPOINTMENT_STATUSES),
    remark: optionalText(20000),
  }),
);

export const updatePaymentSchema = registry.register(
  'UpdateAppointmentPayment',
  atLeastOneField(
    z.object({
      method: z.enum(PAYMENT_METHODS),
      amount: positiveMoney,
      date: paymentDate,
      accountSheetId: z.uuid(),
      senderBank: z.string().trim().max(150).nullable(),
      senderAccountTitle: z.string().trim().max(150).nullable(),
      senderAccountNo: z.string().trim().max(100).nullable(),
    }),
  ),
);

export const createPaymentSchema = paymentInputSchema.omit({ proofIndex: true });

const filterFields = {
  doctorId: z.uuid().optional(),
  patientId: z.uuid().optional(),
  status: z.enum(APPOINTMENT_STATUSES).optional(),
  mode: z.enum(APPOINTMENT_MODES).optional(),
  bhrtStatus: z.enum(BHRT_STATUSES).optional(),
  branchId: z.uuid().optional(),
};

export const appointmentListQuerySchema = listQuerySchema(
  ['date', 'createdAt', 'appointmentNo'],
  '-date',
).extend({
  ...filterFields,
  patientNo: z.coerce.number().int().positive().optional(),
  branchId: z.uuid().optional().openapi({ description: 'All-branches view: filter by one branch' }),
  from: dateInput.optional(),
  to: dateInput.optional(),
  visitType: z.enum(VISIT_TYPES).optional(),
  createdBy: z.uuid().optional(),
  enteredBy: z.string().trim().min(1).max(150).optional().openapi({
    description: 'Entry By name: the staff member who booked it, or the posSoft user for imported ones',
  }),
  createdOn: dateInput
    .optional()
    .openapi({ description: 'Booking date (posSoft "appointment date" filter)' }),
  repeat: z
    .enum(['true', 'false'])
    .optional()
    .openapi({ description: 'true: only repeat visits, false: only main appointments' }),
  deleted: z
    .enum(['true', 'false'])
    .optional()
    .openapi({ description: 'true: only deleted appointments (branch admin / super admin only)' }),
});

export const otherBranchesQuerySchema = appointmentListQuerySchema.extend({
  mine: z
    .enum(['true', 'false'])
    .optional()
    .openapi({ description: 'true: only the appointments the caller booked' }),
});

export const appointmentSummaryQuerySchema = z
  .object({
    from: dateInput.optional().openapi({ description: 'Left out with to: every date' }),
    to: dateInput.optional(),
    doctorId: z.uuid().optional(),
    branchId: z.uuid().optional(),
    status: z
      .enum(APPOINTMENT_STATUSES)
      .optional()
      .openapi({ description: 'Cancelled are left out unless asked' }),
    mode: z.enum(APPOINTMENT_MODES).optional(),
    visitType: z.enum(VISIT_TYPES).optional(),
    bhrtStatus: z.enum(BHRT_STATUSES).optional(),
    repeat: z.enum(['true', 'false']).optional(),
    search: z.string().trim().max(100).optional(),
    enteredBy: z.string().trim().min(1).max(150).optional(),
    patientNo: z.coerce.number().int().positive().optional(),
    createdOn: dateInput.optional().openapi({ description: 'Booking date, as on the list' }),
  })
  .refine((v) => !v.from || !v.to || v.to >= v.from, {
    message: '"to" must not be before "from"',
    path: ['to'],
  });

export const entryNamesQuerySchema = z.object({
  otherBranches: z
    .enum(['true', 'false'])
    .optional()
    .openapi({ description: 'true: names from the other branches (book-for-all-branches staff)' }),
});

export const appointmentSummarySchema = registry.register(
  'AppointmentSummary',
  z.object({
    appointments: z.number().int().openapi({ description: 'Main appointments, repeats left out' }),
    repeats: z.number().int().openapi({ description: 'Repeat visits like APP#4.1' }),
    newPatients: z.number().int().openapi({ description: 'Patients whose first visit falls in the period' }),
    patientsSeen: z.number().int().openapi({
      description: 'Different patients among these appointments, repeats included (each patient once)',
    }),
  }),
);

export const calendarQuerySchema = z
  .object({
    from: dateInput,
    to: dateInput,
    doctorId: z.uuid().optional(),
    status: z.enum(APPOINTMENT_STATUSES).optional(),
    branchId: z.uuid().optional(),
  })
  .refine((v) => v.to >= v.from, { message: '"to" must not be before "from"', path: ['to'] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 62, {
    message: 'The calendar range can be at most 62 days',
    path: ['to'],
  });

export const paymentReportQuerySchema = listQuerySchema(['date'], '-date').extend({
  ...filterFields,
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM')
    .optional(),
  from: dateInput.optional(),
  to: dateInput.optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  accountSheetId: z.uuid().optional(),
  city: z.string().trim().max(100).optional(),
});

export const attachmentParamsSchema = z.object({ id: z.uuid(), attachmentId: z.uuid() });
export const paymentParamsSchema = z.object({ id: z.uuid(), paymentId: z.uuid() });
export const refundParamsSchema = z.object({ id: z.uuid(), refundId: z.uuid() });

export const refundInputSchema = registry.register(
  'AppointmentRefundInput',
  z.object({
    amount: positiveMoney,
    method: z.enum(PAYMENT_METHODS),
    accountSheetId: z.uuid().openapi({ description: 'The account the money is paid back from' }),
    date: dateInput.optional().openapi({ description: 'Today when left out' }),
    note: optionalText(500),
  }),
);

const refSchema = z.object({ id: z.uuid(), name: z.string() });
const fileSchema = z.object({
  id: z.uuid(),
  originalName: z.string(),
  contentType: z.string(),
  sizeBytes: z.number().int(),
  createdAt: z.iso.datetime(),
});

export const paymentSchema = registry.register(
  'AppointmentPayment',
  z.object({
    id: z.uuid(),
    appointmentId: z.uuid(),
    method: z.enum(PAYMENT_METHODS),
    amount: moneyOutput,
    date: z.iso.date(),
    accountSheetId: z.uuid(),
    accountSheet: z.object({ id: z.uuid(), accountName: z.string(), accountCode: z.string() }).nullable(),
    senderBank: z.string().nullable(),
    senderAccountTitle: z.string().nullable(),
    senderAccountNo: z.string().nullable(),
    hasProof: z.boolean(),
    proofOriginalName: z.string().nullable(),
    createdBy: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  }),
);

const appointmentBase = {
  id: z.uuid(),
  appointmentNo: z.number().int().openapi({ description: 'Shown as APP#<number>' }),
  repeatNo: z
    .number()
    .int()
    .nullable()
    .openapi({ description: 'Set on a repeat visit, shown as APP#<appointmentNo>.<repeatNo>' }),
  repeatOfId: z.uuid().nullable().openapi({ description: 'The appointment this visit repeats' }),
  branchId: z.uuid(),
  patientId: z.uuid(),
  patient: z
    .object({
      id: z.uuid(),
      patientNo: z.number().int(),
      name: z.string(),
      phone: z.string(),
      city: z.string(),
      bhrtStatus: z.string(),
      app: patientAppAccessSchema,
    })
    .nullable(),
  patientCity: z.string().nullable(),
  doctorId: z.uuid(),
  doctor: refSchema.nullable(),
  date: z.iso.date(),
  timeFrom: z.string().openapi({ example: '10:30:00' }),
  timeTo: z.string().openapi({ example: '11:00:00' }),
  mode: z.enum(APPOINTMENT_MODES),
  visitType: z.enum(VISIT_TYPES),
  issues: z.string().nullable(),
  remark: z.string().nullable(),
  status: z.enum(APPOINTMENT_STATUSES),
  source: z.enum(APPOINTMENT_SOURCES),
  fee: moneyOutput,
  discountAmount: moneyOutput,
  discountPercent: z.string().openapi({ example: '28.57' }),
  netFee: moneyOutput.openapi({ description: 'Fee minus discount' }),
  receivedAmount: moneyOutput,
  remainingAmount: moneyOutput.openapi({ description: 'Net fee minus received, never below zero' }),
  paymentStatus: z.enum(['paid', 'partial', 'unpaid']).openapi({
    description: 'paid: fee fully received; partial: an advance was received; unpaid: nothing yet',
  }),
  paymentMethods: z.array(z.enum(PAYMENT_METHODS)),
  createdBy: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
};

export const appointmentSchema = registry.register(
  'Appointment',
  z.object({
    ...appointmentBase,
    createdByName: z
      .string()
      .nullable()
      .optional()
      .openapi({ description: 'Staff member who entered the appointment (list only)' }),
    deletedAt: z.iso
      .datetime()
      .nullable()
      .optional()
      .openapi({ description: 'When the appointment was deleted (deleted view only)' }),
    deletedByName: z
      .string()
      .nullable()
      .optional()
      .openapi({ description: 'Staff member who deleted the appointment (deleted view only)' }),
  }),
);

export const refundSchema = registry.register(
  'AppointmentRefund',
  z.object({
    id: z.uuid(),
    appointmentId: z.uuid(),
    amount: moneyOutput,
    method: z.enum(PAYMENT_METHODS),
    date: z.iso.date(),
    accountSheetId: z.uuid(),
    accountSheet: z.object({ id: z.uuid(), accountName: z.string(), accountCode: z.string() }).nullable(),
    note: z.string().nullable(),
    createdBy: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
  }),
);

export const appointmentDetailSchema = registry.register(
  'AppointmentDetail',
  z.object({
    ...appointmentBase,
    branch: z
      .object({
        id: z.uuid(),
        name: z.string(),
        code: z.string(),
        city: z.string().nullable(),
        address: z.string().nullable(),
        phone: z.string().nullable(),
      })
      .nullable()
      .openapi({ description: 'The branch the appointment belongs to (printed on the slip)' }),
    payments: z.array(paymentSchema),
    refunds: z.array(refundSchema),
    refundedAmount: moneyOutput,
    attachments: z.array(fileSchema),
    medicalRecords: z.array(
      z.object({ id: z.uuid(), date: z.iso.date(), note: z.string().nullable(), files: z.array(fileSchema) }),
    ),
  }),
);

export const calendarEntrySchema = registry.register(
  'CalendarEntry',
  z.object({
    id: z.uuid(),
    appointmentNo: z.number().int(),
    repeatNo: z.number().int().nullable(),
    date: z.iso.date(),
    timeFrom: z.string(),
    timeTo: z.string(),
    status: z.enum(APPOINTMENT_STATUSES),
    mode: z.enum(APPOINTMENT_MODES),
    visitType: z.enum(VISIT_TYPES),
    patient: z.object({
      id: z.uuid(),
      patientNo: z.number().int(),
      name: z.string(),
      app: patientAppAccessSchema,
    }),
    doctor: refSchema,
  }),
);

export const paymentReportRowSchema = registry.register(
  'AppointmentPaymentReportRow',
  z.object({
    appointmentId: z.uuid(),
    appointmentNo: z.number().int(),
    repeatNo: z.number().int().nullable(),
    date: z.iso.date(),
    timeFrom: z.string(),
    timeTo: z.string(),
    status: z.enum(APPOINTMENT_STATUSES),
    mode: z.enum(APPOINTMENT_MODES),
    patientCity: z.string().nullable(),
    patient: z.object({ id: z.uuid(), name: z.string(), phone: z.string(), bhrtStatus: z.string() }),
    doctor: refSchema,
    methods: z.array(z.enum(PAYMENT_METHODS)),
    lastPaymentDate: z.iso.date(),
    amount: moneyOutput,
  }),
);

export type CreateAppointmentInput = z.output<typeof createAppointmentSchema>;
export type UpdateAppointmentInput = z.output<typeof updateAppointmentSchema>;
export type BranchAccountsQuery = z.output<typeof branchAccountsQuerySchema>;
export type AppointmentStatusInput = z.output<typeof appointmentStatusSchema>;
export type AppointmentListQuery = z.output<typeof appointmentListQuerySchema>;
export type CalendarQuery = z.output<typeof calendarQuerySchema>;
export type AppointmentSummaryQuery = z.output<typeof appointmentSummaryQuerySchema>;
export type PaymentInput = z.output<typeof paymentInputSchema>;
export type UpdatePaymentInput = z.output<typeof updatePaymentSchema>;
export type RefundInput = z.output<typeof refundInputSchema>;
export type PaymentReportQuery = z.output<typeof paymentReportQuerySchema>;

const signedUrl = {
  description: 'Signed URL',
  ...jsonContent(dataEnvelope(z.object({ url: z.string(), expiresIn: z.number() }))),
};
const binary = z.string().openapi({ format: 'binary' });
const withData = (payload: z.ZodType, files: Record<string, z.ZodType>) => ({
  content: {
    'application/json': { schema: payload },
    'multipart/form-data': {
      schema: z.object({ data: z.string().openapi({ description: 'JSON payload' }), ...files }),
    },
  },
});

export const appointmentOverviewSchema = registry.register(
  'AppointmentOverview',
  z.object({
    id: z.uuid(),
    appointmentNo: z.number().int(),
    repeatNo: z.number().int().nullable(),
    date: z.string(),
    timeFrom: z.string(),
    timeTo: z.string(),
    status: z.enum(APPOINTMENT_STATUSES),
    mode: z.enum(APPOINTMENT_MODES),
    visitType: z.enum(VISIT_TYPES),
    fee: moneyOutput,
    discountAmount: moneyOutput,
    createdAt: z.iso.datetime(),
    createdByName: z.string().nullable(),
    deletedAt: z.iso.datetime().nullable().optional(),
    deletedByName: z.string().nullable().optional(),
    patient: z
      .object({
        id: z.uuid(),
        patientNo: z.number().int(),
        name: z.string(),
        phone: z.string(),
        city: z.string().nullable(),
        app: patientAppAccessSchema,
      })
      .nullable(),
    doctor: z.object({ id: z.uuid(), name: z.string() }).nullable(),
    branch: z.object({ id: z.uuid(), code: z.string(), name: z.string() }).nullable(),
  }),
);

export const otherBranchAppointmentSchema = registry.register(
  'OtherBranchAppointment',
  appointmentSchema.extend({
    bookedByMe: z.boolean().openapi({ description: 'The caller booked this appointment' }),
    branch: z.object({ id: z.uuid(), code: z.string(), name: z.string() }).nullable(),
  }),
);

export const appointmentOverviewSummarySchema = registry.register(
  'AppointmentOverviewSummary',
  z.object({
    total: z.number().int(),
    booked: z.number().int(),
    completed: z.number().int(),
    cancelled: z.number().int(),
  }),
);

const appointmentDocs = securedDocs('Appointments');
const paymentDocs = securedDocs('Appointment payments');
const item = '/branch/appointments/{id}';
const byIdRequest = { params: idParamsSchema, query: branchQuerySchema };
const detail = (description: string) => ({
  description,
  ...jsonContent(dataEnvelope(appointmentDetailSchema)),
});
const onePayment = (description: string) => ({ description, ...jsonContent(dataEnvelope(paymentSchema)) });
const paymentRequest = { params: paymentParamsSchema, query: branchQuerySchema };

registry.registerPath({
  ...paymentDocs,
  method: 'post',
  path: `${item}/refunds`,
  summary:
    'Super Admin pays back money of a cancelled appointment (at most what was received less earlier refunds)',
  request: { ...byIdRequest, body: jsonContent(refundInputSchema) },
  responses: {
    201: { description: 'Refunded', ...jsonContent(dataEnvelope(refundSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...paymentDocs,
  method: 'delete',
  path: `${item}/refunds/{refundId}`,
  summary: 'Super Admin removes a refund entered by mistake',
  request: { params: refundParamsSchema, query: branchQuerySchema },
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/branch/appointments',
  summary: 'List appointments (doctors see only their own)',
  request: { query: appointmentListQuerySchema },
  responses: {
    200: { description: 'Page', ...jsonContent(pageEnvelope(appointmentSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/branch/appointments/booking-branches',
  summary: 'Other active branches the caller may book appointments for',
  responses: {
    200: {
      description: 'Branches',
      ...jsonContent(dataEnvelope(z.array(z.object({ id: z.uuid(), code: z.string(), name: z.string() })))),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/branch/appointments/entry-names',
  summary: 'Names for the Entry By filter: staff who booked appointments and posSoft users of imported ones',
  request: { query: entryNamesQuerySchema },
  responses: {
    200: { description: 'Names', ...jsonContent(dataEnvelope(z.array(z.string()))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/branch/appointments/booking-doctors',
  summary: 'Doctors of the other active branches, for the other-branches doctor filter',
  responses: {
    200: {
      description: 'Doctors',
      ...jsonContent(
        dataEnvelope(
          z.array(
            z.object({
              id: z.uuid(),
              name: z.string(),
              branchId: z.uuid(),
              branchCode: z.string(),
              visiting: z.boolean(),
              consultationFee: z.string().openapi({ description: 'Fee of a new visit with this doctor' }),
            }),
          ),
        ),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/branch/appointments/branch-accounts',
  summary: 'Account sheets of a branch, for mapping payments when moving an appointment there',
  request: { query: branchAccountsQuerySchema },
  responses: {
    200: { description: 'Accounts', ...jsonContent(dataEnvelope(z.array(branchAccountSchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/branch/appointments/other-branches',
  summary:
    'Appointments of every other branch, for staff with the book-for-all-branches option (mine=true: only their own bookings)',
  request: { query: otherBranchesQuerySchema },
  responses: {
    200: { description: 'Page', ...jsonContent(pageEnvelope(otherBranchAppointmentSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/admin/appointments',
  summary: 'Super Admin: appointments across every branch, with a branch filter',
  request: { query: appointmentListQuerySchema },
  responses: {
    200: { description: 'Page', ...jsonContent(pageEnvelope(appointmentOverviewSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/admin/appointments/summary',
  summary: 'Super Admin: appointment counts across every branch (total, booked, completed)',
  request: { query: appointmentListQuerySchema },
  responses: {
    200: { description: 'Counts', ...jsonContent(dataEnvelope(appointmentOverviewSummarySchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/admin/appointments/entry-names',
  summary: 'Super Admin: names for the Entry By filter across every branch',
  responses: {
    200: { description: 'Names', ...jsonContent(dataEnvelope(z.array(z.string()))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/branch/appointments/summary',
  summary: 'Counts for a period: main appointments, repeat visits and new patients (cancelled left out)',
  request: { query: appointmentSummaryQuerySchema },
  responses: {
    200: { description: 'Counts', ...jsonContent(dataEnvelope(appointmentSummarySchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: '/branch/appointments/calendar',
  summary: 'Appointments between two dates for a calendar (at most 62 days)',
  request: { query: calendarQuerySchema },
  responses: {
    200: { description: 'Entries', ...jsonContent(dataEnvelope(z.array(calendarEntrySchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'post',
  path: '/branch/appointments',
  summary:
    'Book an appointment. Send JSON, or multipart with "data" plus "medicalRecordFiles" and "paymentProofs" (online payments point to a screenshot with proofIndex). 409 when the time overlaps another appointment of the doctor.',
  request: {
    query: branchQuerySchema,
    body: withData(createAppointmentSchema, {
      medicalRecordFiles: z.array(binary).optional(),
      paymentProofs: z.array(binary).optional(),
    }),
  },
  responses: { 201: detail('Booked'), ...errorResponses },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: item,
  summary: 'Appointment with payments, remark files and medical records',
  request: byIdRequest,
  responses: { 200: detail('Appointment'), ...errorResponses },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'patch',
  path: item,
  summary: 'Edit an appointment (overlap is checked again)',
  request: { ...byIdRequest, body: jsonContent(updateAppointmentSchema) },
  responses: { 200: detail('Updated'), ...errorResponses },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'post',
  path: `${item}/status`,
  summary: 'posSoft "Remarks": set the status and remark, optionally with screenshots ("files")',
  request: { ...byIdRequest, body: withData(appointmentStatusSchema, { files: z.array(binary).optional() }) },
  responses: { 200: detail('Updated'), ...errorResponses },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'delete',
  path: item,
  summary: 'Remove an appointment and its payments (soft delete)',
  request: byIdRequest,
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: `${item}/attachments/{attachmentId}/url`,
  summary: 'Download link for a remark screenshot',
  request: { params: attachmentParamsSchema, query: branchQuerySchema },
  responses: { 200: signedUrl, ...errorResponses },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'delete',
  path: `${item}/attachments/{attachmentId}`,
  summary: 'Remove a remark screenshot',
  request: { params: attachmentParamsSchema, query: branchQuerySchema },
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});

registry.registerPath({
  ...appointmentDocs,
  method: 'get',
  path: `${item}/medical-records/files/{fileId}/url`,
  summary: 'Download link for a medical record file uploaded with this appointment',
  request: { params: z.object({ id: z.uuid(), fileId: z.uuid() }), query: branchQuerySchema },
  responses: { 200: signedUrl, ...errorResponses },
});

registry.registerPath({
  ...paymentDocs,
  method: 'get',
  path: '/branch/appointment-payments',
  summary:
    'posSoft "Appointment Payment Report": one row per appointment with the total of its matching payments',
  request: { query: paymentReportQuerySchema },
  responses: {
    200: {
      description: 'Page; meta.totalAmount is the total of every matching payment',
      ...jsonContent(
        z.object({
          data: z.array(paymentReportRowSchema),
          meta: pageMetaSchema.extend({ totalAmount: moneyOutput }),
        }),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...paymentDocs,
  method: 'get',
  path: `${item}/payments`,
  summary: 'Payments of an appointment',
  request: byIdRequest,
  responses: {
    200: { description: 'Payments', ...jsonContent(dataEnvelope(z.array(paymentSchema))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...paymentDocs,
  method: 'post',
  path: `${item}/payments`,
  summary: 'Add a payment. JSON, or multipart with "data" plus one "proof" screenshot (online only)',
  request: { ...byIdRequest, body: withData(createPaymentSchema, { proof: binary.optional() }) },
  responses: { 201: onePayment('Created'), ...errorResponses },
});

registry.registerPath({
  ...paymentDocs,
  method: 'patch',
  path: `${item}/payments/{paymentId}`,
  summary: 'Edit a payment (switching to cash clears the sender details and screenshot)',
  request: { ...paymentRequest, body: jsonContent(updatePaymentSchema) },
  responses: { 200: onePayment('Updated'), ...errorResponses },
});

registry.registerPath({
  ...paymentDocs,
  method: 'post',
  path: `${item}/payments/{paymentId}/proof`,
  summary: 'Upload or replace the screenshot of an online payment (multipart "proof")',
  request: {
    ...paymentRequest,
    body: { content: { 'multipart/form-data': { schema: z.object({ proof: binary }) } } },
  },
  responses: { 200: onePayment('Updated'), ...errorResponses },
});

registry.registerPath({
  ...paymentDocs,
  method: 'get',
  path: `${item}/payments/{paymentId}/proof-url`,
  summary: 'Download link for the payment screenshot',
  request: paymentRequest,
  responses: { 200: signedUrl, ...errorResponses },
});

registry.registerPath({
  ...paymentDocs,
  method: 'delete',
  path: `${item}/payments/{paymentId}`,
  summary: 'Remove a payment (soft delete)',
  request: paymentRequest,
  responses: { 204: { description: 'Removed' }, ...errorResponses },
});
