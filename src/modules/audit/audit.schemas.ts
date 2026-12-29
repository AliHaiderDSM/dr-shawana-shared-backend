import { z } from 'zod';
import { dataEnvelope, errorResponses, jsonContent, pageEnvelope } from '../../lib/http';
import { registry } from '../../lib/openapi';
import { securedDocs } from '../../lib/openapi-crud';
import { listQuerySchema } from '../../lib/pagination';
import { dateInput } from '../../lib/validation';

export const AUDIT_TABS = {
  chats: ['chat_conversation', 'chat_message', 'chat_meeting'],
  appointments: ['appointment', 'appointment_payment', 'appointment_refund', 'doctor_visit'],
  clinical: [
    'patient',
    'patient_request',
    'consultation',
    'prescription',
    'medical_record',
    'blood_work',
    'treatment_plan',
    'lab_report_summary',
    'bhrt_status',
  ],
  sales: ['sale', 'sale_return', 'sale_replacement', 'discount_request'],
  inventory: [
    'product',
    'category',
    'supplier',
    'product_purchase',
    'product_batch',
    'stock_in',
    'stock_out',
    'stock_write_off',
    'stock_request',
    'stock_hold',
    'stock_transfer',
    'material',
    'material_category',
    'material_receipt',
    'recipe',
    'production',
    'lab_transfer',
  ],
  finance: ['journal_entry', 'expense', 'account_sheet'],
  people: ['staff', 'doctor', 'branch', 'company_info'],
} as const;

export const AUDIT_TAB_KEYS = ['all', ...Object.keys(AUDIT_TABS), 'other'] as [string, ...string[]];

export const auditListQuerySchema = listQuerySchema(['createdAt']).extend({
  tab: z.enum(AUDIT_TAB_KEYS).default('all'),
  entity: z.string().trim().max(50).optional(),
  action: z.string().trim().max(50).optional(),
  actorId: z.uuid().optional(),
  branchId: z.uuid().optional(),
  from: dateInput.optional(),
  to: dateInput.optional(),
});

export type AuditListQuery = z.output<typeof auditListQuerySchema>;

const person = z.object({ id: z.uuid(), name: z.string(), role: z.string() }).nullable();

export const auditLogSchema = registry.register(
  'AuditLogEntry',
  z.object({
    id: z.uuid(),
    createdAt: z.string(),
    action: z.string(),
    entity: z.string(),
    entityId: z.string().nullable(),
    label: z
      .string()
      .nullable()
      .openapi({
        description: 'Number or name of the record, taken from the saved values when there is one',
      }),
    branch: z.object({ id: z.uuid(), name: z.string(), code: z.string() }).nullable(),
    actor: person,
    ip: z.string().nullable(),
    before: z.record(z.string(), z.unknown()).nullable(),
    after: z.record(z.string(), z.unknown()).nullable(),
  }),
);

const auditFiltersSchema = registry.register(
  'AuditLogFilters',
  z.object({
    entities: z.array(z.string()),
    actions: z.array(z.string()),
    actors: z.array(z.object({ id: z.uuid(), name: z.string(), role: z.string() })),
  }),
);

const docs = securedDocs('Audit');

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/admin/audit-logs',
  summary:
    'Super Admin only: every audit log entry, newest first. tab groups the records (chats, appointments, clinical, sales, inventory, finance, people, other). search matches the record id or its number/name.',
  request: { query: auditListQuerySchema },
  responses: {
    200: { description: 'Audit log page', ...jsonContent(pageEnvelope(auditLogSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/admin/audit-logs/filters',
  summary: 'Super Admin only: the records, actions and staff that appear in the audit log',
  responses: {
    200: { description: 'Filter values', ...jsonContent(dataEnvelope(auditFiltersSchema)) },
    ...errorResponses,
  },
});
