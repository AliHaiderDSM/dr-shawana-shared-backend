import { type RequestHandler } from 'express';
import { AppError } from '../lib/errors';
import { type Role } from '../lib/permissions';

const REPORT_ROLES: ReadonlySet<Role> = new Set(['branch_admin', 'accountant', 'payment_approver']);

export function isCrossBranchReportRole(auth: Express.AuthContext): boolean {
  return REPORT_ROLES.has(auth.role);
}

export function hasAllBranchAppointmentAccess(auth: Express.AuthContext | undefined): boolean {
  if (!auth) return false;
  return Boolean(auth.isSuperAdmin || auth.canBookAllBranches || REPORT_ROLES.has(auth.role));
}

const EVERY_BRANCH_SALE_ROLES: ReadonlySet<Role> = new Set(['warehouse_keeper', 'payment_approver']);

export function seesEveryBranchSale(auth: Pick<Express.AuthContext, 'role' | 'canBookAllBranches'>): boolean {
  return EVERY_BRANCH_SALE_ROLES.has(auth.role) || Boolean(auth.canBookAllBranches);
}

export function approvesEveryBranchSalePayment(auth: Pick<Express.AuthContext, 'role'>): boolean {
  return auth.role === 'payment_approver';
}

export const requireBranchOptionsAccess: RequestHandler = (req, _res, next) => {
  if (!req.auth) return next(AppError.unauthorized());
  if (hasAllBranchAppointmentAccess(req.auth) || seesEveryBranchSale(req.auth)) return next();
  return next(AppError.forbidden('You cannot view the list of branches'));
};
