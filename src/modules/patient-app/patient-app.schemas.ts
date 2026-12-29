import { z } from 'zod';
import { branchQuerySchema, dataEnvelope, errorResponses, idParamsSchema, jsonContent } from '../../lib/http';
import { registry } from '../../lib/openapi';
import { securedDocs } from '../../lib/openapi-crud';
import { normalizePhone } from '../patients/phone';
import { PATIENT_REQUEST_CATEGORIES, PATIENT_REQUEST_STATUSES } from './patient-requests.service';
import { PUBLIC_SECTIONS } from '../patient-links/patient-links.service';

export const intakeParamsSchema = z.object({ key: z.enum(PUBLIC_SECTIONS) });

const phoneInput = z
  .string()
  .trim()
  .min(7)
  .max(30)
  .refine((v) => normalizePhone(v) !== null, 'Enter a valid phone number, e.g. 03001234567');
const device = z.string().trim().max(120).nullable().optional();

export const patientOtpSchema = registry.register('PatientOtp', z.object({ phone: phoneInput }));

export const patientLoginSchema = registry.register(
  'PatientLogin',
  z.object({
    phone: phoneInput,
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'The code has 6 digits'),
    device,
  }),
);

const passwordInput = z
  .string()
  .min(6, 'Use at least 6 characters')
  .max(72, 'Use at most 72 characters')
  .refine((v) => v.trim().length === v.length, 'Do not start or end with a space');
const codeInput = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'The code has 6 digits');

export const patientPasswordLoginSchema = registry.register(
  'PatientPasswordLogin',
  z.object({ phone: phoneInput, password: z.string().min(1, 'Enter your password').max(72), device }),
);

export const patientResetPasswordSchema = registry.register(
  'PatientResetPassword',
  z.object({ phone: phoneInput, code: codeInput, password: passwordInput, device }),
);

export const patientSetPasswordSchema = registry.register(
  'PatientSetPassword',
  z.object({ currentPassword: z.string().max(72).nullable().optional(), password: passwordInput }),
);

export const patientRefreshSchema = registry.register(
  'PatientRefresh',
  z.object({ refreshToken: z.string().min(20).max(200) }),
);

export const updatePatientProfileSchema = registry.register(
  'UpdatePatientProfile',
  z
    .object({
      name: z.string().trim().min(1, 'Enter your name').max(150).optional(),
      city: z.string().trim().min(1, 'Enter your city').max(100).optional(),
      country: z.string().trim().max(100).nullable().optional(),
      age: z.number().int().min(1).max(120).nullable().optional(),
      dateOfBirth: z.iso.date().nullable().optional(),
      weightKg: z.number().positive().max(400).nullable().optional(),
      heightCm: z.number().positive().max(260).nullable().optional(),
    })
    .refine((v) => Object.values(v).some((x) => x !== undefined), 'Change at least one field'),
);

export const createPatientRequestSchema = registry.register(
  'CreatePatientRequest',
  z.object({
    category: z.enum(PATIENT_REQUEST_CATEGORIES),
    subject: z.string().trim().min(3, 'Write a short subject').max(150),
    message: z.string().trim().min(10, 'Write at least 10 characters').max(4000),
  }),
);

export const uploadDocumentFieldsSchema = z.object({
  title: z.string().trim().max(200).optional(),
  type: z.enum(['medical_record', 'imaging']).default('medical_record').openapi({
    description: 'medical_record: lab or blood report; imaging: scans, kept in the records only',
  }),
});

export const patientFileParamsSchema = z.object({ fileId: z.uuid() });

export const patientRequestListQuerySchema = z.object({
  status: z.enum([...PATIENT_REQUEST_STATUSES, 'open']).optional(),
  patientId: z.uuid().optional(),
  branchId: z
    .union([z.uuid(), z.literal('')])
    .optional()
    .openapi({ description: 'Empty or left out = every branch the viewer may see' }),
  repliedBy: z.uuid().optional(),
  category: z.enum(PATIENT_REQUEST_CATEGORIES).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

export const updatePatientRequestSchema = registry.register(
  'UpdatePatientRequest',
  z.object({
    status: z.enum(PATIENT_REQUEST_STATUSES).optional(),
    reply: z.string().trim().max(4000).nullable().optional(),
    note: z.string().trim().max(500).nullable().optional(),
  }),
);

const sessionSchema = registry.register(
  'PatientSession',
  z.object({
    accessToken: z.string(),
    accessTokenExpiresAt: z.string(),
    refreshToken: z.string(),
    refreshTokenExpiresAt: z.string(),
  }),
);

const appAccessSchema = registry.register(
  'PatientAppAccess',
  z.object({
    status: z.enum(['not_invited', 'invited', 'active', 'disabled']),
    activatedAt: z.string().nullable(),
    lastLoginAt: z.string().nullable(),
    codeExpiresAt: z.string().nullable(),
    hasPassword: z.boolean().openapi({ description: 'The patient has made an app password' }),
    passwordSetAt: z
      .string()
      .nullable()
      .openapi({ description: 'When the password was last made or changed' }),
  }),
);

const historyEntry = z.object({
  status: z.enum(PATIENT_REQUEST_STATUSES),
  note: z.string().nullable(),
  message: z
    .string()
    .nullable()
    .openapi({ description: 'The patient message (when sent) or the reply given with this update' }),
  byPatient: z.boolean(),
  by: z.string().optional(),
  at: z.string(),
});

const staffRequestSchema = registry.register(
  'PatientRequest',
  z.object({
    id: z.uuid(),
    requestNo: z.string(),
    branch: z.object({ id: z.uuid(), name: z.string(), code: z.string() }),
    patient: z.object({ id: z.uuid(), patientNo: z.number().int(), name: z.string(), phone: z.string() }),
    category: z.enum(PATIENT_REQUEST_CATEGORIES),
    subject: z.string(),
    message: z.string(),
    status: z.enum(PATIENT_REQUEST_STATUSES),
    reply: z.string().nullable(),
    repliedAt: z.string().nullable(),
    repliedBy: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    history: z.array(historyEntry).optional(),
  }),
);

const staffDocs = securedDocs('Patient requests');
const appDocs = { tags: ['Patient app'] };
const patientDocs = { tags: ['Patient app'], security: [{ bearerAuth: [] }] };
const ok = (description: string, schema: z.ZodType = z.unknown()) => ({
  200: { description, ...jsonContent(dataEnvelope(schema)) },
  ...errorResponses,
});
const jsonBody = (schema: z.ZodType) => ({ body: { content: { 'application/json': { schema } } } });

registry.registerPath({
  ...appDocs,
  method: 'post',
  path: '/patient/auth/otp',
  summary:
    'Sends a 6-digit login code on WhatsApp to the phone number saved for the patient. It works once, for 5 minutes. 404 when the number is not registered. One code a minute and five an hour for a patient.',
  request: jsonBody(patientOtpSchema),
  responses: ok(
    'Code sent',
    z.object({
      phoneEnding: z.string(),
      expiresInSeconds: z.number().int(),
      resendInSeconds: z.number().int(),
    }),
  ),
});
registry.registerPath({
  ...appDocs,
  method: 'post',
  path: '/patient/auth/login',
  summary:
    'Patient login with the phone number and the 6-digit code from WhatsApp (5 minutes) or from the clinic (24 hours). A code works once and stops after 5 wrong tries. The session then stays open while the app is used (60 days from the last use).',
  request: jsonBody(patientLoginSchema),
  responses: ok('Session', sessionSchema),
});
registry.registerPath({
  ...appDocs,
  method: 'post',
  path: '/patient/auth/password-login',
  summary:
    'Patient login with the phone number and the password the patient made in the app. Ten wrong tries lock password login for 15 minutes.',
  request: jsonBody(patientPasswordLoginSchema),
  responses: ok('Session', sessionSchema),
});
registry.registerPath({
  ...appDocs,
  method: 'post',
  path: '/patient/auth/reset-password',
  summary:
    'Forgot password: the phone number, a new 6-digit code from WhatsApp or the clinic and a new password. Signs the patient out on other phones and opens a session here.',
  request: jsonBody(patientResetPasswordSchema),
  responses: ok('Session', sessionSchema),
});
registry.registerPath({
  ...patientDocs,
  method: 'post',
  path: '/patient/me/password',
  summary: 'Make or change the app password. Changing it needs the current password.',
  request: jsonBody(patientSetPasswordSchema),
  responses: { 204: { description: 'Password saved' }, ...errorResponses },
});
registry.registerPath({
  ...appDocs,
  method: 'post',
  path: '/patient/auth/refresh',
  summary: 'New access token for a refresh token; the refresh token is replaced',
  request: jsonBody(patientRefreshSchema),
  responses: ok('Session', sessionSchema),
});
registry.registerPath({
  ...patientDocs,
  method: 'post',
  path: '/patient/auth/logout',
  summary: 'End this device session',
  responses: { 204: { description: 'Logged out' }, ...errorResponses },
});
registry.registerPath({
  ...patientDocs,
  method: 'patch',
  path: '/patient/me',
  summary:
    'The patient edits name, city, country, age, date of birth, weight (kg) or height (cm) (not the phone). Marks the patient as updated from the app.',
  request: jsonBody(updatePatientProfileSchema),
  responses: ok('Profile'),
});
for (const [path, summary] of [
  ['/patient/me', 'Own profile and clinic contact'],
  ['/patient/overview', 'Home screen: next appointment, latest prescription, recent visits, open requests'],
  ['/patient/appointments', 'Own appointments in every branch, newest first'],
  ['/patient/history', 'Past visits with their prescriptions and document counts'],
  ['/patient/prescriptions', 'Own prescriptions, newest first'],
  [
    '/patient/treatment-plans',
    'Own plans of treatment written by the doctors, with their medicines and blood tests, newest first',
  ],
  ['/patient/documents', 'Own medical records and their files'],
  ['/patient/requests', 'Own requests to clinic management'],
] as const) {
  registry.registerPath({ ...patientDocs, method: 'get', path, summary, responses: ok(summary) });
}
for (const [path, summary] of [
  ['/patient/appointments/{id}', 'One own appointment with its prescriptions and documents'],
  ['/patient/prescriptions/{id}', 'One own prescription with its medicines'],
  ['/patient/requests/{id}', 'One own request with its status history and reply'],
] as const) {
  registry.registerPath({
    ...patientDocs,
    method: 'get',
    path,
    summary,
    request: { params: idParamsSchema },
    responses: ok(summary),
  });
}
registry.registerPath({
  ...patientDocs,
  method: 'post',
  path: '/patient/documents',
  summary:
    'Upload up to 5 reports (multipart "files": PDF, JPG, PNG or WebP, 10 MB each) with an optional "title" and "type" (medical_record for lab reports, imaging for scans). They are added to the medical records as uploaded by the patient.',
  responses: { 201: { description: 'Saved', ...jsonContent(dataEnvelope(z.unknown())) }, ...errorResponses },
});
registry.registerPath({
  ...patientDocs,
  method: 'get',
  path: '/patient/intake',
  summary:
    'The medical history form of the patient: basic information, this visit, past diagnoses and symptoms, for the next booked visit (else the latest booked one, else the latest completed one, read-only). editable is false once the doctor completes the visit.',
  responses: { 200: { description: 'Form', ...jsonContent(dataEnvelope(z.unknown())) }, ...errorResponses },
});
registry.registerPath({
  ...patientDocs,
  method: 'put',
  path: '/patient/intake/{key}',
  summary:
    'Save one part of the medical history form (basic_info, medical_history or additional_symptoms) into the consultation of that visit, where the doctor sees and edits it. Only the patient fields are taken; 409 once the doctor completed the visit.',
  request: {
    params: intakeParamsSchema,
    body: { content: { 'application/json': { schema: z.record(z.string(), z.unknown()) } } },
  },
  responses: { 200: { description: 'Form', ...jsonContent(dataEnvelope(z.unknown())) }, ...errorResponses },
});
registry.registerPath({
  ...patientDocs,
  method: 'get',
  path: '/patient/medicines',
  summary:
    'Medicines and supplements of every prescription, newest first. Other items (tests, BHRT, GLP, skin and hair care) stay on the prescription.',
  responses: {
    200: { description: 'Medicines', ...jsonContent(dataEnvelope(z.unknown())) },
    ...errorResponses,
  },
});
registry.registerPath({
  ...patientDocs,
  method: 'post',
  path: '/patient/documents/{id}/scan',
  summary:
    'Read an uploaded lab report with AI right after the upload. The blood test values go to the doctor’s blood work table and a summary is saved for the doctor. Imaging is skipped.',
  request: { params: idParamsSchema },
  responses: {
    200: {
      description: 'Scan result',
      ...jsonContent(
        dataEnvelope(
          z.object({
            scanned: z.boolean(),
            reason: z.string().nullable(),
            saved: z.number().int(),
            dates: z.array(z.iso.date()),
            summaryId: z.uuid().nullable(),
          }),
        ),
      ),
    },
    ...errorResponses,
  },
});
registry.registerPath({
  ...patientDocs,
  method: 'delete',
  path: '/patient/documents/{id}',
  summary: 'Delete a report the patient uploaded (reports from the clinic cannot be deleted here)',
  request: { params: idParamsSchema },
  responses: { 204: { description: 'Deleted' }, ...errorResponses },
});
registry.registerPath({
  ...patientDocs,
  method: 'delete',
  path: '/patient/documents/files/{fileId}',
  summary:
    'Delete one file of a report the patient uploaded. When it was the last file, the report goes too.',
  request: { params: patientFileParamsSchema },
  responses: { 204: { description: 'Deleted' }, ...errorResponses },
});
registry.registerPath({
  ...patientDocs,
  method: 'get',
  path: '/patient/documents/files/{fileId}/url',
  summary: 'Two-minute link to one own file',
  request: { params: patientFileParamsSchema },
  responses: ok('Signed URL', z.object({ url: z.string(), expiresIn: z.number() })),
});
registry.registerPath({
  ...patientDocs,
  method: 'post',
  path: '/patient/requests',
  summary: 'Send a request to clinic management; it goes to the branch of the latest appointment',
  request: jsonBody(createPatientRequestSchema),
  responses: {
    201: { description: 'Created', ...jsonContent(dataEnvelope(z.unknown())) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...staffDocs,
  method: 'get',
  path: '/branch/patients/{id}/app-access',
  summary: 'Whether the patient can use the mobile app',
  request: { params: idParamsSchema, query: branchQuerySchema },
  responses: ok('Access', appAccessSchema),
});
registry.registerPath({
  ...staffDocs,
  method: 'post',
  path: '/branch/patients/{id}/app-access/code',
  summary:
    'Create a 6-digit login code (valid 24 hours, one use) for the patient app. The patient logs in with the phone number and this code. Earlier unused codes stop working. Shown once.',
  request: { params: idParamsSchema, query: branchQuerySchema },
  responses: ok('Code', z.object({ code: z.string(), expiresAt: z.string() })),
});
registry.registerPath({
  ...staffDocs,
  method: 'post',
  path: '/branch/patients/{id}/app-access/disable',
  summary: 'Turn off app access and sign the patient out everywhere',
  request: { params: idParamsSchema, query: branchQuerySchema },
  responses: ok('Access', appAccessSchema),
});
registry.registerPath({
  ...staffDocs,
  method: 'get',
  path: '/branch/patient-requests',
  summary:
    'Requests patients sent from the app. Branch staff see their branch; the Super Admin sees every branch without ?branchId=.',
  request: { query: patientRequestListQuerySchema },
  responses: ok('Requests', z.array(staffRequestSchema)),
});
registry.registerPath({
  ...staffDocs,
  method: 'get',
  path: '/branch/patient-requests/repliers',
  summary: 'Staff who have replied to requests, for the "replied by" filter',
  request: { query: branchQuerySchema },
  responses: ok('Repliers', z.array(z.object({ id: z.uuid(), name: z.string() }))),
});
registry.registerPath({
  ...staffDocs,
  method: 'get',
  path: '/branch/patient-requests/{id}',
  summary: 'One patient request with its history',
  request: { params: idParamsSchema, query: branchQuerySchema },
  responses: ok('Request', staffRequestSchema),
});
registry.registerPath({
  ...staffDocs,
  method: 'patch',
  path: '/branch/patient-requests/{id}',
  summary: 'Change the status and/or reply to the patient',
  request: { params: idParamsSchema, query: branchQuerySchema, ...jsonBody(updatePatientRequestSchema) },
  responses: ok('Request', staffRequestSchema),
});
