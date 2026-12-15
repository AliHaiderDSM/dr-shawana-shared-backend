import type { DataSource, EntityManager } from 'typeorm';

class DryRunRollback extends Error {}

export interface DuplicateAccountResult {
  groups: number;
  merged: number;
  reassigned: Record<string, number>;
  removedBanks: number;
}

export const ACCOUNT_KEY_SQL = `a.type::text || '|' || lower(trim(a.account_name)) || '|' || lower(regexp_replace(a.account_code, '\\s', '', 'g')) || '|' || COALESCE(lower(trim(bk.name)), '')`;

function affected(result: unknown): number {
  if (Array.isArray(result)) {
    if (Array.isArray(result[0])) return (result[0] as unknown[]).length;
    if (typeof result[1] === 'number') return result[1];
    return result.length;
  }
  return 0;
}

async function referencesTo(em: EntityManager, table: string) {
  return (await em.query(
    `SELECT kcu.table_name AS "table", kcu.column_name AS "column"
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public' AND ccu.table_name = $1
      ORDER BY 1, 2`,
    [table],
  )) as { table: string; column: string }[];
}

export async function fixDuplicateAccounts(
  source: DataSource,
  options: { dryRun?: boolean; onProgress?: (message: string) => void } = {},
): Promise<DuplicateAccountResult> {
  const report = options.onProgress ?? (() => {});
  const result: DuplicateAccountResult = { groups: 0, merged: 0, reassigned: {}, removedBanks: 0 };

  try {
    await source.transaction(async (em) => {
      const references = await referencesTo(em, 'account_sheets');
      const groups = (await em.query(
        `SELECT ${ACCOUNT_KEY_SQL} AS key, MIN(a.account_name) AS name,
                array_agg(a.id ORDER BY a.created_at, a.id) AS ids
           FROM account_sheets a
           LEFT JOIN banks bk ON bk.id = a.bank_id
          WHERE a.deleted_at IS NULL
          GROUP BY 1 HAVING COUNT(*) > 1`,
      )) as { key: string; name: string; ids: string[] }[];

      for (const group of groups) {
        const [keeper, ...dups] = group.ids;
        if (!keeper || dups.length === 0) continue;
        result.groups += 1;
        for (const ref of references) {
          const moved = affected(
            await em.query(
              `UPDATE "${ref.table}" SET "${ref.column}" = $1 WHERE "${ref.column}" = ANY($2) RETURNING 1`,
              [keeper, dups],
            ),
          );
          const label = `${ref.table}.${ref.column}`;
          result.reassigned[label] = (result.reassigned[label] ?? 0) + moved;
        }
        await em.query(`UPDATE account_sheets SET deleted_at = now() WHERE id = ANY($1)`, [dups]);
        result.merged += dups.length;
        report(`${group.name}: kept 1, merged ${dups.length} duplicate(s)`);
      }

      const unusedBanks = (await em.query(
        `UPDATE banks bk SET deleted_at = now()
          WHERE bk.deleted_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM account_sheets a WHERE a.bank_id = bk.id AND a.deleted_at IS NULL)
            AND EXISTS (SELECT 1 FROM banks other
                         WHERE other.id <> bk.id AND other.deleted_at IS NULL
                           AND lower(trim(other.name)) = lower(trim(bk.name))
                           AND EXISTS (SELECT 1 FROM account_sheets a2 WHERE a2.bank_id = other.id AND a2.deleted_at IS NULL))
          RETURNING 1`,
      )) as unknown;
      result.removedBanks = affected(unusedBanks);

      if (options.dryRun) throw new DryRunRollback();
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }

  return result;
}
