import { Router, type Request, type RequestHandler } from 'express';
import { type z } from 'zod';
import { region } from '../../config/region';
import { actorFrom } from '../../lib/actor';
import { sendOk } from '../../lib/http';
import { AppError } from '../../lib/errors';
import { periodProblem, sendReport, type Report } from '../../lib/report';
import { today } from '../../lib/validation';
import { authenticate } from '../../middleware/auth';
import { branchScope } from '../../middleware/branchScope';
import { hasAllBranchAppointmentAccess } from '../../middleware/requireAllBranchAppointmentAccess';
import { requirePermission } from '../../middleware/requirePermission';
import { requireRole } from '../../middleware/requireRole';
import { validate, validQuery } from '../../middleware/validate';
import { appointmentsService } from '../appointments/appointments.service';
import { doctorsService } from '../doctors/doctors.service';
import { dashboardService } from './dashboard.service';
import {
  accountsBalanceQuerySchema,
  appointmentPaymentsReportQuerySchema,
  appointmentsReportQuerySchema,
  bookedTodayQuerySchema,
  branchStockQuerySchema,
  dailyRevenueQuerySchema,
  dashboardQuerySchema,
  doctorSalesQuerySchema,
  expensesReportQuerySchema,
  financeQuerySchema,
  patientHistoryQuerySchema,
  purchasesQuerySchema,
  saleProductsQuerySchema,
  stockReportQuerySchema,
  appointmentPaymentsQuerySchema,
  productSalesQuerySchema,
  profitLossQuerySchema,
  topProductsQuerySchema,
} from './reports.schemas';
import { appointmentPaymentsReportService } from './appointment-payments-report.service';
import { profitLossService } from './profit-loss.service';
import { reportsService, type ReportScope } from './reports.service';

export const reportsRouter = Router();

const scoped = [authenticate, branchScope({ allowAllForSuperAdmin: true })];
const scopedAllBranchAppointments = [
  authenticate,
  branchScope({ allowAllForSuperAdmin: true, allowAllFor: hasAllBranchAppointmentAccess }),
];

const scopedAllBranchAppointmentReport = [
  authenticate,
  branchScope({
    allowAllForSuperAdmin: true,
    allowAllFor: (auth) => auth.role === 'accountant' || auth.role === 'payment_approver',
  }),
];

const scopedAllBranchSales = [
  authenticate,
  branchScope({ allowAllForSuperAdmin: true, allowAllFor: (auth) => auth.role === 'payment_approver' }),
];

async function scopeOf(req: Request): Promise<ReportScope> {
  const branchId = req.branchId ?? null;
  const doctorId = branchId ? (await doctorsService.viewer(actorFrom(req), branchId)).doctorId : null;
  return { branchId, doctorId };
}

function mount<S extends z.ZodObject>(
  name: string,
  guard: RequestHandler,
  schema: S,
  run: (scope: ReportScope, query: z.output<S>) => Promise<Report>,
  scope: RequestHandler[] = scoped,
) {
  reportsRouter.get(
    `/branch/reports/${name}`,
    ...scope,
    guard,
    validate({ query: schema }),
    async (req, res) => {
      const query = validQuery(req, schema) as z.output<S> & { format: 'json' | 'csv' };
      const problem = periodProblem(query as { month?: string; from?: string; to?: string }, today());
      if (problem)
        throw AppError.validation([{ path: 'query.from', message: problem, code: 'custom' }], problem);
      sendReport(res, await run(await scopeOf(req), query), query.format);
    },
  );
}

const adminOrAccountant = requireRole('branch_admin', 'accountant');
const stockReportReaders = region.clinic
  ? adminOrAccountant
  : requireRole('branch_admin', 'accountant', 'sales');

mount(
  'sale-products',
  requirePermission('sales.view'),
  saleProductsQuerySchema,
  reportsService.saleProducts,
  scopedAllBranchSales,
);
reportsRouter.get(
  '/branch/reports/sale-products/filters',
  ...scopedAllBranchSales,
  requireRole('payment_approver'),
  async (req, res) => {
    sendOk(res, await reportsService.saleProductFilters(req.branchId ?? null));
  },
);
reportsRouter.get(
  '/branch/reports/appointment-payments/filters',
  ...scopedAllBranchAppointments,
  requireRole('payment_approver', 'accountant'),
  async (req, res) => {
    sendOk(res, await reportsService.appointmentPaymentFilters(req.branchId ?? null));
  },
);
mount('purchases', stockReportReaders, purchasesQuerySchema, reportsService.purchases);
mount('stock', stockReportReaders, stockReportQuerySchema, reportsService.stock);
mount('branch-stock', adminOrAccountant, branchStockQuerySchema, reportsService.branchStock);
mount(
  'appointments',
  requirePermission('appointments.view'),
  appointmentsReportQuerySchema,
  reportsService.appointments,
  scopedAllBranchAppointmentReport,
);
reportsRouter.get(
  '/branch/reports/appointments/filters',
  ...scopedAllBranchAppointmentReport,
  requirePermission('appointments.view'),
  async (req, res) => {
    sendOk(res, { enteredBy: await appointmentsService.entryNames(req.branchId ?? null, false) });
  },
);
mount(
  'appointment-payments',
  requirePermission('appointmentPayments.view'),
  appointmentPaymentsReportQuerySchema,
  reportsService.appointmentPayments,
  scopedAllBranchAppointments,
);
mount(
  'doctor-sales',
  requireRole('branch_admin', 'accountant', 'doctor'),
  doctorSalesQuerySchema,
  reportsService.doctorSales,
);
reportsRouter.get(
  '/branch/reports/doctor-sales/filters',
  ...scoped,
  requireRole('branch_admin', 'accountant', 'doctor'),
  async (req, res) => {
    sendOk(res, await reportsService.doctorSaleFilters(req.branchId ?? null));
  },
);
mount(
  'patient-history',
  requirePermission('consultations.view'),
  patientHistoryQuerySchema,
  reportsService.patientHistory,
);
mount('finance', requirePermission('accounts.view'), financeQuerySchema, reportsService.finance);
mount(
  'accounts-balance',
  requirePermission('accounts.view'),
  accountsBalanceQuerySchema,
  reportsService.accountsBalance,
);
mount('expenses', requirePermission('expenses.view'), expensesReportQuerySchema, reportsService.expenses);

reportsRouter.get(
  '/admin/reports/appointment-payments',
  authenticate,
  requireRole('super_admin'),
  validate({ query: appointmentPaymentsQuerySchema }),
  async (req, res) => {
    const query = validQuery(req, appointmentPaymentsQuerySchema);
    if (query.all === 'true') {
      sendOk(
        res,
        await appointmentPaymentsReportService.entries('2000-01-01', '9999-12-31', query.branchId ?? null),
      );
      return;
    }
    const from = query.from ?? today();
    const to = query.to ?? from;
    const problem = periodProblem({ from, to }, today());
    if (problem)
      throw AppError.validation([{ path: 'query.from', message: problem, code: 'custom' }], problem);
    sendOk(res, await appointmentPaymentsReportService.entries(from, to, query.branchId ?? null));
  },
);

reportsRouter.get(
  '/admin/reports/profit-loss',
  authenticate,
  requireRole('super_admin'),
  validate({ query: profitLossQuerySchema }),
  async (req, res) => {
    const { year, month, branchId, product } = validQuery(req, profitLossQuerySchema);
    sendOk(res, await profitLossService.report(year, month ?? null, branchId ?? null, product ?? null));
  },
);

reportsRouter.get(
  '/admin/reports/profit-loss/product-sales',
  authenticate,
  requireRole('super_admin'),
  validate({ query: productSalesQuerySchema }),
  async (req, res) => {
    const { year, month, branchId, product } = validQuery(req, productSalesQuerySchema);
    sendOk(res, await profitLossService.productSales(year, month ?? null, branchId ?? null, product));
  },
);

reportsRouter.get(
  '/branch/dashboard/top-products',
  ...scoped,
  requirePermission('dashboard.view'),
  requirePermission('sales.view'),
  validate({ query: topProductsQuerySchema }),
  async (req, res) => {
    const { range, date, to } = validQuery(req, topProductsQuerySchema);
    sendOk(res, await dashboardService.topProducts(await scopeOf(req), range, date, to));
  },
);

reportsRouter.get(
  '/branch/dashboard/booked-today',
  ...scoped,
  requireRole('super_admin'),
  validate({ query: bookedTodayQuerySchema }),
  async (req, res) => {
    const { date } = validQuery(req, bookedTodayQuerySchema);
    sendOk(res, await dashboardService.bookedToday(req.branchId ?? null, date));
  },
);

reportsRouter.get(
  '/branch/dashboard/daily-revenue',
  ...scoped,
  requirePermission('dashboard.view'),
  validate({ query: dailyRevenueQuerySchema }),
  async (req, res) => {
    const { month } = validQuery(req, dailyRevenueQuerySchema);
    sendOk(res, await dashboardService.dailyRevenue(actorFrom(req), await scopeOf(req), month));
  },
);

reportsRouter.get(
  '/branch/dashboard',
  ...scoped,
  requirePermission('dashboard.view'),
  validate({ query: dashboardQuerySchema }),
  async (req, res) => {
    const { year, from, to } = validQuery(req, dashboardQuerySchema);
    const problem = periodProblem({ from, to }, today());
    if (problem)
      throw AppError.validation([{ path: 'query.from', message: problem, code: 'custom' }], problem);
    sendOk(res, await dashboardService.kpis(actorFrom(req), await scopeOf(req), year, { from, to }));
  },
);
