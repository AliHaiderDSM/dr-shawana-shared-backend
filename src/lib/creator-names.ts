import { AppDataSource } from '../database/data-source';

export async function withCreatorNames<
  T extends { createdBy?: string | null; enteredByName?: string | null },
>(items: T[]) {
  const ids = [...new Set(items.flatMap((i) => (i.createdBy ? [i.createdBy] : [])))];
  const rows = ids.length
    ? ((await AppDataSource.query(
        `SELECT id, trim(first_name || ' ' || last_name) AS name FROM staff_profiles WHERE id = ANY($1)`,
        [ids],
      )) as { id: string; name: string }[])
    : [];
  const names = new Map(rows.map((r) => [r.id, r.name]));
  return items.map((i) => ({
    ...i,
    createdByName: (i.createdBy ? names.get(i.createdBy) : undefined) ?? i.enteredByName ?? null,
  }));
}
