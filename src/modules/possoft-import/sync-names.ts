import type { DataSource, EntityManager } from 'typeorm';
import { normalizePhone } from '../patients/phone';
import type { DumpRow, DumpTables } from './dump-reader';
import { byId, enteredByNames, isActive, text } from './possoft-values';

export const POSSOFT_NAME_SYNC_TABLES = ['customers', 'wt_users', 'appointments'];

export interface NameSyncSummary {
  patientsChanged: number;
  patientsUpdated: number;
  skipped: { sharedPhone: number; notFound: number; editedHere: number };
  enteredByChanged: number;
  enteredByUpdated: number;
}

class DryRunRollback extends Error {}

type PatientFields = {
  name: string;
  city: string;
  age: number | null;
  country: string | null;
  address: string | null;
};

function fieldsOf(customer: DumpRow): PatientFields {
  const age = Number(text(customer.cust_age).replace(/\D/g, ''));
  return {
    name: text(customer.cust_name).slice(0, 150),
    city: text(customer.cust_city).slice(0, 100),
    age: Number.isInteger(age) && age > 0 && age <= 150 ? age : null,
    country: text(customer.cust_country).slice(0, 100) || null,
    address: text(customer.cust_address) || null,
  };
}

const REQUIRED = new Set<keyof PatientFields>(['name', 'city']);

const last9Of = (customer: DumpRow) => normalizePhone(text(customer.cust_phone))?.last9 ?? null;

function sharedPhones(customers: DumpRow[]) {
  const counts = new Map<string, number>();
  for (const customer of customers) {
    if (!isActive(customer)) continue;
    const last9 = last9Of(customer);
    if (last9) counts.set(last9, (counts.get(last9) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count > 1).map(([last9]) => last9));
}

async function syncPatients(
  em: EntityManager,
  oldDump: DumpTables,
  newDump: DumpTables,
  summary: NameSyncSummary,
) {
  const before = byId(oldDump.get('customers') ?? [], 'cust_id');
  const customers = newDump.get('customers') ?? [];
  const shared = sharedPhones(customers);

  for (const customer of customers) {
    if (!isActive(customer)) continue;
    const previous = before.get(text(customer.cust_id));
    if (!previous) continue;
    const was = fieldsOf(previous);
    const now = fieldsOf(customer);
    const changed = (Object.keys(now) as (keyof PatientFields)[]).filter((key) => was[key] !== now[key]);
    if (changed.length === 0) continue;
    summary.patientsChanged += 1;

    const last9 = last9Of(customer);
    if (!last9 || last9 !== last9Of(previous)) {
      summary.skipped.notFound += 1;
      continue;
    }
    if (shared.has(last9)) {
      summary.skipped.sharedPhone += 1;
      continue;
    }
    const matches = (await em.query(
      `SELECT id, name, city, age, country, address FROM patients
        WHERE phone_last9 = $1 AND deleted_at IS NULL LIMIT 2`,
      [last9],
    )) as (PatientFields & { id: string })[];
    const patient = matches.length === 1 ? matches[0] : undefined;
    if (!patient) {
      summary.skipped[matches.length > 1 ? 'sharedPhone' : 'notFound'] += 1;
      continue;
    }

    const updates = changed.filter(
      (key) => (patient[key] ?? null) === was[key] && (now[key] !== '' || !REQUIRED.has(key)),
    );
    if (updates.length === 0) {
      summary.skipped.editedHere += 1;
      continue;
    }
    await em.query(
      `UPDATE patients SET ${updates.map((key, i) => `"${key}" = $${i + 1}`).join(', ')}, updated_at = now()
        WHERE id = $${updates.length + 1}`,
      [...updates.map((key) => now[key]), patient.id],
    );
    summary.patientsUpdated += 1;
  }
}

async function syncEnteredBy(
  em: EntityManager,
  oldDump: DumpTables,
  newDump: DumpTables,
  summary: NameSyncSummary,
) {
  const oldName = enteredByNames(oldDump.get('wt_users') ?? []);
  const newName = enteredByNames(newDump.get('wt_users') ?? []);
  const appIds: string[] = [];
  const previous: string[] = [];
  const next: string[] = [];
  for (const appt of newDump.get('appointments') ?? []) {
    if (!isActive(appt)) continue;
    const was = oldName(appt.entry_by);
    const now = newName(appt.entry_by);
    if (!was || !now || was === now) continue;
    appIds.push(text(appt.app_id));
    previous.push(was);
    next.push(now);
  }
  summary.enteredByChanged = appIds.length;
  if (appIds.length === 0) return;
  const [result] = (await em.query(
    `WITH changed AS (
       UPDATE appointments a SET entered_by_name = v.next, updated_at = now()
         FROM unnest($1::text[], $2::text[], $3::text[]) AS v(app_id, previous, next)
        WHERE a.source_app_id = v.app_id AND a.entered_by_name = v.previous
          AND a.created_by IS NULL AND a.deleted_at IS NULL
       RETURNING 1)
     SELECT count(*)::int AS count FROM changed`,
    [appIds, previous, next],
  )) as { count: number }[];
  summary.enteredByUpdated = result?.count ?? 0;
}

export async function syncPossoftNames(
  source: DataSource,
  oldDump: DumpTables,
  newDump: DumpTables,
  options: { dryRun?: boolean } = {},
): Promise<NameSyncSummary> {
  const summary: NameSyncSummary = {
    patientsChanged: 0,
    patientsUpdated: 0,
    skipped: { sharedPhone: 0, notFound: 0, editedHere: 0 },
    enteredByChanged: 0,
    enteredByUpdated: 0,
  };
  try {
    await source.transaction(async (em) => {
      await syncPatients(em, oldDump, newDump, summary);
      await syncEnteredBy(em, oldDump, newDump, summary);
      if (options.dryRun) throw new DryRunRollback();
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  return summary;
}
