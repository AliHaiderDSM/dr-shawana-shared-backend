import { type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppDataSource } from '../database/data-source';
import { AppError } from '../lib/errors';

const branchIdQuery = z.uuid();

interface BranchScopeOptions {
  allowAllForSuperAdmin?: boolean;
  allowAllForAllBranches?: boolean;
  allowAllFor?: (auth: Express.AuthContext) => boolean;
  readOtherBranchFor?: (auth: Express.AuthContext) => boolean;
  changeOtherBranchFor?: (auth: Express.AuthContext, req: Request) => boolean;
  otherBranchBooking?: (req: Request) => boolean;
  branchOfRecord?: (req: Request) => Promise<string | null>;
}

async function isBookableBranch(branchId: string) {
  const rows = (await AppDataSource.query(
    `SELECT 1 FROM branches WHERE id = $1 AND kind::text = 'branch' AND status::text = 'active' AND deleted_at IS NULL`,
    [branchId],
  )) as unknown[];
  return rows.length > 0;
}

export function branchScope(options: BranchScopeOptions = {}): RequestHandler {
  return (req, _res, next) => {
    const auth = req.auth;
    if (!auth) return next(AppError.unauthorized());

    const raw = req.query.branchId;
    const requested = typeof raw === 'string' && raw.length > 0 ? raw : undefined;

    if (auth.isSuperAdmin) {
      if (requested === undefined) {
        if (options.allowAllForSuperAdmin || options.allowAllForAllBranches) {
          req.branchId = null;
          return next();
        }
        return next(AppError.badRequest('Super Admin must select a branch with ?branchId='));
      }
      const parsed = branchIdQuery.safeParse(requested);
      if (!parsed.success) return next(AppError.badRequest('branchId must be a valid uuid'));
      req.branchId = parsed.data;
      return next();
    }

    if (requested === undefined && options.allowAllForAllBranches && auth.canBookAllBranches) {
      req.branchId = null;
      return next();
    }

    if (options.allowAllFor?.(auth)) {
      if (requested === undefined) {
        req.branchId = null;
        return next();
      }
      const parsed = branchIdQuery.safeParse(requested);
      if (!parsed.success) return next(AppError.badRequest('branchId must be a valid uuid'));
      req.branchId = parsed.data;
      return next();
    }

    if (!auth.branchId) return next(AppError.forbidden('Your account is not assigned to a branch'));
    if (
      requested !== undefined &&
      requested !== auth.branchId &&
      ((req.method === 'GET' && options.readOtherBranchFor?.(auth)) ||
        options.changeOtherBranchFor?.(auth, req))
    ) {
      const parsed = branchIdQuery.safeParse(requested);
      if (!parsed.success) return next(AppError.badRequest('branchId must be a valid uuid'));
      req.branchId = parsed.data;
      return next();
    }
    if (requested !== undefined && requested !== auth.branchId) {
      if (!auth.worksInEveryBranch && (!auth.canBookAllBranches || !options.otherBranchBooking?.(req))) {
        return next(AppError.forbidden('You can only access your own branch'));
      }
      const parsed = branchIdQuery.safeParse(requested);
      if (!parsed.success) return next(AppError.badRequest('branchId must be a valid uuid'));
      return void isBookableBranch(parsed.data).then((bookable) => {
        if (!bookable) return next(AppError.notFound('Branch'));
        req.branchId = parsed.data;
        if (!auth.worksInEveryBranch) req.bookingElsewhere = true;
        next();
      }, next);
    }
    if (
      requested === undefined &&
      req.method === 'GET' &&
      options.branchOfRecord &&
      options.readOtherBranchFor?.(auth)
    ) {
      const ownBranchId = auth.branchId;
      return void options.branchOfRecord(req).then((branchId) => {
        req.branchId = branchId ?? ownBranchId;
        next();
      }, next);
    }
    req.branchId = auth.branchId;
    next();
  };
}

export function requireBranchId(branchId: string | null | undefined): string {
  if (!branchId) throw AppError.badRequest('A branch must be selected for this action');
  return branchId;
}
