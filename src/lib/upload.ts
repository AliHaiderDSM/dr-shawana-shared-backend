import multer from 'multer';
import { type Request, type RequestHandler } from 'express';
import { AppError } from './errors';
import { AUDIO_TYPES } from './storage';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const DOCUMENT_TYPES = [...IMAGE_TYPES, 'application/pdf'];
export const MB = 1024 * 1024;

function upload(allowedTypes: string[], maxBytes: number) {
  return multer({
    storage: multer.memoryStorage(),
    defParamCharset: 'utf8',
    limits: { fileSize: maxBytes, files: 10 },
    fileFilter: (_req, file, callback) => {
      if (allowedTypes.includes(file.mimetype)) return callback(null, true);
      callback(AppError.badRequest(`File type ${file.mimetype} is not allowed`));
    },
  });
}

function sizeMessage(maxBytes: number) {
  const mb = maxBytes / MB;
  return `Each file must be ${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB or smaller`;
}

function countMessage(maxCount?: number) {
  if (!maxCount) return 'Too many files in this upload';
  return `You can upload at most ${maxCount} file${maxCount === 1 ? '' : 's'} at a time`;
}

function translateUploadError(
  err: unknown,
  maxBytes: number,
  maxCountFor: (field?: string) => number | undefined,
) {
  if (!(err instanceof multer.MulterError)) return err;
  if (err.code === 'LIMIT_FILE_SIZE') return new AppError(413, 'BAD_REQUEST', sizeMessage(maxBytes));
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE')
    return AppError.badRequest(countMessage(maxCountFor(err.field)));
  return AppError.badRequest(`Upload failed: ${err.message}`);
}

function wrap(
  mw: RequestHandler,
  maxBytes: number,
  maxCountFor: (field?: string) => number | undefined,
): RequestHandler {
  return (req, res, next) =>
    mw(req, res, (err: unknown) => (err ? next(translateUploadError(err, maxBytes, maxCountFor)) : next()));
}

const byFieldCount = (fields: { name: string; maxCount: number }[]) => {
  const map = new Map(fields.map((f) => [f.name, f.maxCount]));
  return (field?: string) => (field ? map.get(field) : undefined);
};

export const imageUpload = (field: string): RequestHandler =>
  wrap(upload(IMAGE_TYPES, 5 * MB).single(field), 5 * MB, () => 1);

export const documentsUpload = (field: string, maxCount = 5, maxBytes = 10 * MB): RequestHandler =>
  wrap(upload(DOCUMENT_TYPES, maxBytes).array(field, maxCount), maxBytes, () => maxCount);

export const documentFieldsUpload = (fields: { name: string; maxCount: number }[]): RequestHandler =>
  wrap(upload(DOCUMENT_TYPES, 10 * MB).fields(fields), 10 * MB, byFieldCount(fields));

export const reportFieldsUpload = (fields: { name: string; maxCount: number }[]): RequestHandler =>
  wrap(
    upload([...DOCUMENT_TYPES, 'image/heic', 'image/heif'], 10 * MB).fields(fields),
    10 * MB,
    byFieldCount(fields),
  );

export const patientChatUpload = (field: string): RequestHandler =>
  wrap(upload([...IMAGE_TYPES, ...AUDIO_TYPES], 10 * MB).single(field), 10 * MB, () => 1);

export const doctorChatUpload = (field: string): RequestHandler =>
  wrap(upload([...DOCUMENT_TYPES, ...AUDIO_TYPES], 10 * MB).single(field), 10 * MB, () => 1);

export const documentUpload = (field: string): RequestHandler =>
  wrap(upload(DOCUMENT_TYPES, 10 * MB).single(field), 10 * MB, () => 1);

export function requireFile(req: Request): Express.Multer.File {
  if (!req.file) throw AppError.badRequest('A file is required');
  return req.file;
}

export function uploadedFiles(req: Request): Express.Multer.File[] {
  return Array.isArray(req.files) ? req.files : [];
}

export function filesOf(req: Request, field: string): Express.Multer.File[] {
  if (!req.files || Array.isArray(req.files)) return [];
  return req.files[field] ?? [];
}

export function fromMulterError(err: unknown): AppError | null {
  if (!(err instanceof multer.MulterError)) return null;
  if (err.code === 'LIMIT_FILE_SIZE') return new AppError(413, 'BAD_REQUEST', 'File is too large');
  return AppError.badRequest(`Upload failed: ${err.message}`);
}

export const jsonDataField: RequestHandler = (req, _res, next) => {
  if (!req.is('multipart/form-data')) return next();
  const raw = (req.body as Record<string, unknown> | undefined)?.data;
  if (typeof raw !== 'string')
    return next(AppError.badRequest('Multipart requests need a "data" JSON field'));
  try {
    req.body = JSON.parse(raw) as unknown;
    next();
  } catch {
    next(AppError.badRequest('The "data" field is not valid JSON'));
  }
};
