import { z } from 'zod';
import { dataEnvelope, errorResponses, jsonContent } from '../../lib/http';
import { registry } from '../../lib/openapi';
import { securedDocs } from '../../lib/openapi-crud';
import { periodFilters, reportFormat } from '../../lib/report';
import { dateInput } from '../../lib/validation';
import { APPOINTMENT_MODES, APPOINTMENT_STATUSES, VISIT_TYPES } from '../appointments/appointment.entity';
import { PAYMENT_METHODS } from '../appointments/appointment-payment.entity';
import { JOURNAL_SOURCES } from '../journal/journal-entry.entity';
import { BHRT_STATUSES } from '../patients/patient.entity';
import { SALE_TYPES } from '../sales/sale.entity';

const base = { ...reportFormat, ...periodFilters };

export const saleProductsQuerySchema = z.object({
  ...base,
  patientId: z.uuid().optional(),
  customer: z.string().trim().max(100).optional().openapi({ description: 'Customer name or phone' }),
  productId: z.uuid().optional(),
  saleType: z.enum(SALE_TYPES).optional(),
  city: z.string().trim().max(100).optional().openapi({ description: 'Sale city' }),
  patientCity: z.string().trim().max(100).optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  accountSheetId: z.uuid().optional(),
  createdFrom: dateInput.optional(),
  createdTo: dateInput.optional(),
  createdBy: z.uuid().optional(),
  layout: z.enum(['list', 'summary', 'products', 'lines']).default('list').openapi({
    description:
      'list: one Products cell per sale; summary: one row per product with its sales, units and amount (same sales as the list, so the units add up to the list Total Qty); products: posSoft layout with a name, Qty and Price column for every product; lines: one full row per product (the sale discount, received and remaining are shared over the products), a total row after each sale, and each replacement below its sale',
  }),
});

export const purchasesQuerySchema = z.object({
  ...base,
  supplierId: z.uuid().optional(),
  categoryId: z.uuid().optional(),
  productId: z.uuid().optional(),
});

export const stockReportQuerySchema = z.object({
  ...base,
  categoryId: z.uuid().optional(),
  productId: z.uuid().optional(),
});

export const branchStockQuerySchema = z.object({
  ...base,
  productId: z
    .uuid()
    .optional()
    .openapi({ description: 'A Super Admin Stock product matches the branch products made from it' }),
});

export const APPOINTMENT_TYPES = ['main', 'repeat'] as const;

const appointmentFiltersSchema = z.object({
  ...base,
  status: z.enum(APPOINTMENT_STATUSES).optional(),
  patientId: z.uuid().optional(),
  doctorId: z.uuid().optional(),
  city: z.string().trim().max(100).optional(),
  mode: z.enum(APPOINTMENT_MODES).optional(),
  visitType: z.enum(VISIT_TYPES).optional(),
  bhrtStatus: z.enum(BHRT_STATUSES).optional(),
  method: z.enum(PAYMENT_METHODS).optional(),
  appointmentType: z.enum(APPOINTMENT_TYPES).optional().openapi({
    description:
      '`main` is the first visit of an appointment number, `repeat` its repeat visits (APP#n.1, APP#n.2, …)',
  }),
});

export const appointmentsReportQuerySchema = appointmentFiltersSchema.extend({
  enteredBy: z.string().trim().min(1).max(150).optional().openapi({
    description: 'Name of who entered the appointment (staff or posSoft), as listed by the filters',
  }),
});

export const appointmentPaymentsReportQuerySchema = appointmentFiltersSchema.extend({
  accountSheetId: z.uuid().optional(),
});

export const NO_DOCTOR = 'none';

export const doctorSalesQuerySchema = z.object({
  ...base,
  doctorId: z
    .union([z.uuid(), z.literal(NO_DOCTOR)])
    .optional()
    .openapi({ description: '`none` lists the sales that count for no doctor' }),
  productId: z.uuid().optional(),
  saleType: z.enum(SALE_TYPES).optional(),
  createdBy: z.uuid().optional().openapi({ description: 'Staff who entered the sale' }),
});

export const patientHistoryQuerySchema = z.object({
  ...base,
  patientId: z.uuid().optional(),
  doctorId: z.uuid().optional(),
});

export const financeQuerySchema = z.object({
  ...base,
  accountSheetId: z.uuid().optional(),
  source: z.enum(JOURNAL_SOURCES).optional(),
});

export const accountsBalanceQuerySchema = z.object({
  ...base,
  accountSheetId: z
    .uuid()
    .optional()
    .openapi({ description: 'One account: a dated ledger with a running balance' }),
});

export const expensesReportQuerySchema = z.object({
  ...base,
  categoryId: z.uuid().optional(),
  accountSheetId: z.uuid().optional(),
});

export const dashboardQuerySchema = z
  .object({
    year: z.coerce.number().int().min(2000).max(2100).optional(),
    from: dateInput
      .optional()
      .openapi({ description: 'Start of the KPI period (default: first day of this month)' }),
    to: dateInput.optional().openapi({ description: 'End of the KPI period (default: today)' }),
    branchId: z.uuid().optional(),
  })
  .refine((v) => !v.from || !v.to || v.to >= v.from, {
    message: '"to" must not be before "from"',
    path: ['to'],
  });

export const bookedTodayQuerySchema = z.object({
  date: dateInput
    .optional()
    .openapi({ description: 'The day to show (default, and for a later date: today)' }),
  branchId: z.uuid().optional(),
});

export const dailyRevenueQuerySchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM')
    .openapi({ example: '2026-11', description: 'The month to break down day by day' }),
  branchId: z.uuid().optional(),
});

export type SaleProductsQuery = z.output<typeof saleProductsQuerySchema>;
export type PurchasesQuery = z.output<typeof purchasesQuerySchema>;
export type StockReportQuery = z.output<typeof stockReportQuerySchema>;
export type BranchStockQuery = z.output<typeof branchStockQuerySchema>;
export type AppointmentsReportQuery = z.output<typeof appointmentsReportQuerySchema>;
export type AppointmentPaymentsReportQuery = z.output<typeof appointmentPaymentsReportQuerySchema>;
export type DoctorSalesQuery = z.output<typeof doctorSalesQuerySchema>;
export type PatientHistoryQuery = z.output<typeof patientHistoryQuerySchema>;
export type FinanceQuery = z.output<typeof financeQuerySchema>;
export type AccountsBalanceQuery = z.output<typeof accountsBalanceQuerySchema>;
export type ExpensesReportQuery = z.output<typeof expensesReportQuerySchema>;
export type DashboardQuery = z.output<typeof dashboardQuerySchema>;

export const appointmentPaymentsQuerySchema = z
  .object({
    from: dateInput.optional().openapi({ description: 'First day; today when left out' }),
    to: dateInput.optional().openapi({ description: 'Last day; the same as from when left out' }),
    branchId: z.uuid().optional().openapi({ description: 'One branch; every branch when left out' }),
    all: z
      .enum(['true', 'false'])
      .optional()
      .openapi({ description: 'true: every entry of every date, from and to are ignored' }),
  })
  .refine((v) => !v.from || !v.to || v.to >= v.from, {
    message: 'to must be on or after from',
    path: ['to'],
  });

export const profitLossQuerySchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100),
  month: z.coerce
    .number()
    .int()
    .min(1)
    .max(12)
    .optional()
    .openapi({ description: '1-12; the whole year when left out' }),
  branchId: z.uuid().optional().openapi({ description: 'One branch; every branch when left out' }),
  product: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .openapi({ description: 'Only this product (by name); every product when left out' }),
});

export const productSalesQuerySchema = profitLossQuerySchema.extend({
  product: z.string().trim().min(1).max(200).openapi({ description: 'Product name as shown in the report' }),
});

export const topProductsQuerySchema = z.object({
  range: z
    .enum(['today', 'month', 'year'])
    .default('month')
    .openapi({ description: 'One day (today), one month or one year, around `date`' }),
  date: dateInput.optional().openapi({
    description: 'A day in the day, month or year to show (default, and for a later date: today)',
  }),
  to: dateInput.optional().openapi({
    description:
      'With range=today: the last day of a date range that starts on `date` (a later date counts as today)',
  }),
  branchId: z.uuid().optional(),
});

const reportSchema = registry.register(
  'Report',
  z.object({
    title: z.string(),
    columns: z.array(z.object({ key: z.string(), label: z.string() })),
    rows: z.array(z.record(z.string(), z.unknown())),
    totals: z.record(z.string(), z.unknown()).optional(),
    byBranch: z.array(z.record(z.string(), z.unknown())).optional(),
    summary: z.record(z.string(), z.unknown()).optional(),
  }),
);

const reports: [string, string, z.ZodObject][] = [
  [
    'sale-products',
    'Sale products (posSoft Monthly Sale Products): one row per handed-over sale that is paid or partly paid (approved; its remaining shows what is still owed) with its products, discount, received and remaining',
    saleProductsQuerySchema,
  ],
  ['purchases', 'Buy products: purchase entries with supplier and amount', purchasesQuerySchema],
  [
    'stock',
    'Stock report: per product and day, bought, stocked in/out, manufactured, sold and returned',
    stockReportQuerySchema,
  ],
  [
    'branch-stock',
    'Branch stock (posSoft inventory report): per branch and product, stock transferred in, sold, returned and now in the branch',
    branchStockQuerySchema,
  ],
  ['appointments', 'Appointment report (doctors see only their own)', appointmentsReportQuerySchema],
  [
    'appointment-payments',
    'Appointment payment report: one row per appointment',
    appointmentPaymentsReportQuerySchema,
  ],
  [
    'doctor-sales',
    'Doctor sale report: sales saved with the doctor (older sales: of patients who had an appointment with the doctor) and the commission; visiting doctors earn none',
    doctorSalesQuerySchema,
  ],
  [
    'patient-history',
    'Patient history report: one row per consultation (MRS, BMI, labs, treatments)',
    patientHistoryQuerySchema,
  ],
  ['finance', 'Finance report: journal lines (current month by default)', financeQuerySchema],
  [
    'accounts-balance',
    'Accounts balance: every account with opening, debit, credit and closing, or one account ledger',
    accountsBalanceQuerySchema,
  ],
  ['expenses', 'Expenses report with a per-category summary', expensesReportQuerySchema],
];

const docs = securedDocs('Reports');
for (const [path, summary, query] of reports) {
  registry.registerPath({
    ...docs,
    method: 'get',
    path: `/branch/reports/${path}`,
    summary: `${summary}. Add format=csv to download. super_admin without branchId gets every branch with a branch breakdown.`,
    request: { query },
    responses: {
      200: {
        description: 'Report (JSON) or CSV file',
        content: {
          'application/json': { schema: dataEnvelope(reportSchema) },
          'text/csv': { schema: z.string() },
        },
      },
      ...errorResponses,
    },
  });
}

const filterOptionSchema = z.object({ id: z.uuid(), name: z.string() });

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/reports/sale-products/filters',
  summary:
    'Products, accounts and staff to filter the sale products report by (Payments & Sales and Super Admin). Without branchId: Super Admin stock products and the staff of every branch.',
  request: { query: z.object({ branchId: z.uuid().optional() }) },
  responses: {
    200: {
      description: 'Filter values',
      ...jsonContent(
        dataEnvelope(
          registry.register(
            'SaleProductFilters',
            z.object({
              products: z.array(filterOptionSchema),
              accounts: z.array(filterOptionSchema),
              staff: z.array(filterOptionSchema),
            }),
          ),
        ),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/reports/doctor-sales/filters',
  summary:
    'Staff who entered sales, to filter the doctor sale report by (Branch Admin, Accountant, Doctor and Super Admin). Without branchId: every branch.',
  request: { query: z.object({ branchId: z.uuid().optional() }) },
  responses: {
    200: {
      description: 'Filter values',
      ...jsonContent(
        dataEnvelope(
          registry.register('DoctorSaleFilters', z.object({ staff: z.array(filterOptionSchema) })),
        ),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/reports/appointments/filters',
  summary:
    'Names of who entered appointments (staff and posSoft), to filter the appointment report by. Accountant, Payments & Sales and Super Admin without branchId: every branch.',
  request: { query: z.object({ branchId: z.uuid().optional() }) },
  responses: {
    200: {
      description: 'Filter values',
      ...jsonContent(
        dataEnvelope(
          registry.register('AppointmentReportFilters', z.object({ enteredBy: z.array(z.string()) })),
        ),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/reports/appointment-payments/filters',
  summary:
    'Doctors and accounts to filter the appointment payments report by (Payments & Sales, Accountant and Super Admin). Without branchId: the doctors of every branch, with the branch code after the name.',
  request: { query: z.object({ branchId: z.uuid().optional() }) },
  responses: {
    200: {
      description: 'Filter values',
      ...jsonContent(
        dataEnvelope(
          registry.register(
            'AppointmentPaymentFilters',
            z.object({ doctors: z.array(filterOptionSchema), accounts: z.array(filterOptionSchema) }),
          ),
        ),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/admin/reports/appointment-payments',
  summary:
    'Super Admin ledger of appointment money between two days: one entry per booking without payment, advance (paid before the visit day), balance (on or after it) and refund, each with the appointment total paid and remaining after it',
  request: { query: appointmentPaymentsQuerySchema },
  responses: {
    200: { description: 'Entries', ...jsonContent(dataEnvelope(z.record(z.string(), z.unknown()))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/admin/reports/profit-loss',
  summary:
    'Super Admin profit and loss of products. A sale counts on its sale date (office) or dispatch date (online) with the payments approved so far; returns count on their date. Cost is the unit cost of the batch sold, or the last known cost of the product when the batch has none.',
  request: { query: profitLossQuerySchema },
  responses: {
    200: { description: 'Profit and loss', ...jsonContent(dataEnvelope(z.record(z.string(), z.unknown()))) },
    ...errorResponses,
  },
});

const money = z.string();
const productSaleRowSchema = z.object({
  kind: z.enum(['sale', 'return']),
  id: z.uuid(),
  reference: z.string(),
  invoiceNo: z.string(),
  saleType: z.string().nullable(),
  date: z.string(),
  branch: z.object({ code: z.string(), name: z.string() }),
  patient: z.string().nullable(),
  qty: z.string(),
  unitPrice: money.nullable(),
  gross: money.nullable(),
  discount: money.nullable(),
  invoiced: money.nullable(),
  revenue: money,
  notReceived: money.nullable(),
  cost: money,
  costEstimated: z.boolean(),
  profit: money,
});

export const productSalesSchema = registry.register(
  'ProfitLossProductSales',
  z.object({
    product: z.string(),
    year: z.number().int(),
    month: z.number().int().nullable(),
    period: z.object({ from: z.string(), to: z.string() }),
    branchId: z.uuid().nullable(),
    summary: z.object({
      sales: z.number().int(),
      returns: z.number().int(),
      qty: z.string(),
      gross: money,
      discount: money,
      invoiced: money,
      revenue: money,
      cost: money,
      profit: money,
    }),
    branches: z.array(
      z.object({ code: z.string(), name: z.string(), qty: z.string(), revenue: money, profit: money }),
    ),
    rows: z.array(productSaleRowSchema),
  }),
);

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/admin/reports/profit-loss/product-sales',
  summary:
    'Super Admin: every sale and return of one product in the period, with list price, discount, revenue received, cost and profit per invoice. The totals match the product row of the profit and loss report.',
  request: { query: productSalesQuerySchema },
  responses: {
    200: { description: 'Product sales', ...jsonContent(dataEnvelope(productSalesSchema)) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/dashboard/top-products',
  summary:
    'Most sold products by units: every product sold on one day or in a day range (date to to), or in one month or year, by default the current one (all branches for the Super Admin without ?branchId=)',
  request: { query: topProductsQuerySchema },
  responses: {
    200: { description: 'Top products', ...jsonContent(dataEnvelope(z.record(z.string(), z.unknown()))) },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/dashboard/booked-today',
  summary:
    'Super Admin: sales and appointments entered today or on ?date=, whatever their own date, with the money received on them, per branch (yesterdayAmount is the same figure for the day before)',
  request: { query: bookedTodayQuerySchema },
  responses: {
    200: {
      description: 'Booked today',
      ...jsonContent(
        dataEnvelope(
          z.object({
            date: z.string(),
            salesAmount: z.string(),
            appointmentsAmount: z.string(),
            yesterdayAmount: z.string(),
            branches: z.array(
              z.object({
                branch: z.string(),
                name: z.string(),
                salesCount: z.number().int(),
                salesAmount: z.string(),
                appointmentsCount: z.number().int(),
                appointmentsAmount: z.string(),
              }),
            ),
          }),
        ),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/dashboard/daily-revenue',
  summary:
    'Sales and appointment payments received on each day of one month, for the revenue chart (all branches for the Super Admin without ?branchId=)',
  request: { query: dailyRevenueQuerySchema },
  responses: {
    200: {
      description: 'Daily revenue',
      ...jsonContent(
        dataEnvelope(
          z.object({
            month: z.string(),
            days: z.array(z.string()),
            salesAmount: z.array(z.string()).optional(),
            appointmentAmount: z.array(z.string()).optional(),
            appointmentCount: z.array(z.number().int()).optional(),
          }),
        ),
      ),
    },
    ...errorResponses,
  },
});

registry.registerPath({
  ...docs,
  method: 'get',
  path: '/branch/dashboard',
  summary:
    "Dashboard KPIs for the user's role: today/month sales and appointments, revenue split, low stock, pending deliveries, stock in/out and yearly chart series",
  request: { query: dashboardQuerySchema },
  responses: {
    200: { description: 'KPIs', ...jsonContent(dataEnvelope(z.record(z.string(), z.unknown()))) },
    ...errorResponses,
  },
});
