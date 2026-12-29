import { AppDataSource } from '../../database/data-source';
import { escapeLike, pageMeta } from '../../lib/pagination';
import { AUDIT_TABS, type AuditListQuery } from './audit.schemas';

const LABEL_KEYS = [
  'invoiceNo',
  'returnNo',
  'requestNo',
  'transferNo',
  'entryNo',
  'grnNo',
  'number',
  'appointmentNo',
  'patientNo',
  'name',
  'displayName',
  'accountName',
  'title',
  'subject',
];

const LABEL_SQL = `COALESCE(${LABEL_KEYS.flatMap((key) => [`a.after ->> '${key}'`, `a.before ->> '${key}'`]).join(', ')})`;

const KNOWN_ENTITIES = Object.values(AUDIT_TABS).flat();

interface AuditRow {
  id: string;
  createdAt: Date;
  action: string;
  entity: string;
  entityId: string | null;
  label: string | null;
  branch: { id: string; name: string; code: string } | null;
  actor: { id: string; name: string; role: string } | null;
  ip: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  total: string;
}

function filtersOf(query: AuditListQuery) {
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (sql: (n: number) => string, value: unknown) => {
    params.push(value);
    where.push(sql(params.length));
  };
  if (query.tab === 'other') add((n) => `NOT (a.entity = ANY($${n}::text[]))`, KNOWN_ENTITIES);
  else if (query.tab !== 'all')
    add((n) => `a.entity = ANY($${n}::text[])`, [...AUDIT_TABS[query.tab as keyof typeof AUDIT_TABS]]);
  if (query.entity) add((n) => `a.entity = $${n}`, query.entity);
  if (query.action) add((n) => `a.action = $${n}`, query.action);
  if (query.actorId) add((n) => `a.actor_id = $${n}`, query.actorId);
  if (query.branchId) add((n) => `a.branch_id = $${n}`, query.branchId);
  if (query.from)
    add((n) => `a.created_at >= ($${n}::date::timestamp AT TIME ZONE 'Asia/Karachi')`, query.from);
  if (query.to)
    add((n) => `a.created_at < (($${n}::date + 1)::timestamp AT TIME ZONE 'Asia/Karachi')`, query.to);
  if (query.search)
    add((n) => `(a.entity_id ILIKE $${n} OR ${LABEL_SQL} ILIKE $${n})`, `%${escapeLike(query.search)}%`);
  return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

export const auditLogsService = {
  async list(query: AuditListQuery) {
    const { where, params } = filtersOf(query);
    const direction = query.sort === 'createdAt' ? 'ASC' : 'DESC';
    const rows = (await AppDataSource.query(
      `SELECT a.id, a.created_at AS "createdAt", a.action, a.entity, a.entity_id AS "entityId",
              ${LABEL_SQL} AS label,
              CASE WHEN b.id IS NULL THEN NULL ELSE json_build_object('id', b.id, 'name', b.name, 'code', b.code) END AS branch,
              CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object('id', s.id,
                'name', trim(concat_ws(' ', s.first_name, s.last_name)), 'role', s.role) END AS actor,
              a.ip, a.before, a.after, COUNT(*) OVER () AS total
         FROM audit_logs a
         LEFT JOIN branches b ON b.id = a.branch_id
         LEFT JOIN staff_profiles s ON s.id = a.actor_id
        ${where}
        ORDER BY a.created_at ${direction}, a.id
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, query.pageSize, (query.page - 1) * query.pageSize],
    )) as AuditRow[];
    const total = rows[0] ? Number(rows[0].total) : 0;
    return {
      items: rows.map(({ total: _total, createdAt, ...row }) => ({
        ...row,
        createdAt: new Date(createdAt).toISOString(),
      })),
      meta: pageMeta(query, total),
    };
  },

  async filters() {
    const [entities, actions, actors] = await Promise.all([
      AppDataSource.query(`SELECT DISTINCT entity FROM audit_logs ORDER BY entity`) as Promise<
        { entity: string }[]
      >,
      AppDataSource.query(`SELECT DISTINCT action FROM audit_logs ORDER BY action`) as Promise<
        { action: string }[]
      >,
      AppDataSource.query(
        `SELECT s.id, trim(concat_ws(' ', s.first_name, s.last_name)) AS name, s.role
           FROM staff_profiles s
          WHERE EXISTS (SELECT 1 FROM audit_logs a WHERE a.actor_id = s.id)
          ORDER BY 2`,
      ) as Promise<{ id: string; name: string; role: string }[]>,
    ]);
    return {
      entities: entities.map((e) => e.entity),
      actions: actions.map((a) => a.action),
      actors,
    };
  },
};
