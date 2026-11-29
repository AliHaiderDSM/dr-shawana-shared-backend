import { AppDataSource } from '../database/data-source';
import { type PageMeta } from './http';
import { type OptionalPage } from './optional-page';
import { DEFAULT_PAGE_SIZE, pageMeta } from './pagination';

export async function pagedSql<T>(
  sql: string,
  params: unknown[],
  query: OptionalPage,
  wholeListLimit: number,
): Promise<{ rows: T[]; meta?: PageMeta }> {
  if (!query.page) {
    return { rows: (await AppDataSource.query(`${sql} LIMIT ${wholeListLimit}`, params)) as T[] };
  }
  const size = query.pageSize ?? DEFAULT_PAGE_SIZE;
  const [rows, counted] = await Promise.all([
    AppDataSource.query(`${sql} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [
      ...params,
      size,
      (query.page - 1) * size,
    ]) as Promise<T[]>,
    AppDataSource.query(`SELECT COUNT(*)::int AS total FROM (${sql}) counted`, params) as Promise<
      { total: number }[]
    >,
  ]);
  return { rows, meta: pageMeta({ page: query.page, pageSize: size }, counted[0]?.total ?? 0) };
}
