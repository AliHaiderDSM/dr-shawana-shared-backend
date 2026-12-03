import { type RequestHandler } from 'express';
import { AppError } from '../lib/errors';

export const requireAllBranches: RequestHandler = (req, _res, next) => {
  const auth = req.auth;
  if (!auth) return next(AppError.unauthorized());
  if (auth.isSuperAdmin || auth.canBookAllBranches) return next();
  return next(AppError.forbidden('You do not have all-branches access'));
};
