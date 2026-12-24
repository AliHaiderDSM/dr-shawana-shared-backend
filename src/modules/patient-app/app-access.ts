import { AppDataSource } from '../../database/data-source';
import { MAX_CODE_ATTEMPTS } from './patient-auth';

export const APP_ACCESS_STATUSES = ['active', 'invited', 'disabled', 'not_invited'] as const;

export type AppAccess = { status: (typeof APP_ACCESS_STATUSES)[number]; lastLoginAt: string | null };

const NOT_INVITED: AppAccess = { status: 'not_invited', lastLoginAt: null };

export const appStatusSql = (patientId: string, account: string) => `CASE
  WHEN ${account}.disabled_at IS NOT NULL THEN 'disabled'
  WHEN ${account}.activated_at IS NOT NULL THEN 'active'
  WHEN EXISTS (SELECT 1 FROM patient_activation_codes c
                WHERE c.patient_id = ${patientId} AND c.channel = 'clinic' AND c.used_at IS NULL
                  AND c.expires_at > now() AND c.attempts < ${MAX_CODE_ATTEMPTS}) THEN 'invited'
  ELSE 'not_invited' END`;

export async function appAccessOf(patientIds: string[]) {
  const ids = [...new Set(patientIds)];
  const access = new Map<string, AppAccess>();
  if (!ids.length) return access;
  const rows = (await AppDataSource.query(
    `SELECT p.id, ${appStatusSql('p.id', 'acc')} AS status, acc.last_login_at AS "lastLoginAt"
       FROM unnest($1::uuid[]) AS p(id)
       LEFT JOIN patient_accounts acc ON acc.patient_id = p.id`,
    [ids],
  )) as { id: string; status: AppAccess['status']; lastLoginAt: Date | null }[];
  for (const row of rows)
    access.set(row.id, {
      status: row.status,
      lastLoginAt: row.lastLoginAt ? new Date(row.lastLoginAt).toISOString() : null,
    });
  return access;
}

export async function withAppAccess<T extends { patient: { id: string } | null }>(items: T[]) {
  const access = await appAccessOf(items.flatMap((i) => (i.patient ? [i.patient.id] : [])));
  return items.map((item) => ({
    ...item,
    patient: item.patient ? { ...item.patient, app: access.get(item.patient.id) ?? NOT_INVITED } : null,
  }));
}
