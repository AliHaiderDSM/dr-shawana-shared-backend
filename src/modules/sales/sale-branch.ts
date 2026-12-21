import { type Request } from 'express';
import { AppDataSource } from '../../database/data-source';
import { seesEveryBranchSale } from '../../middleware/requireAllBranchAppointmentAccess';

export const SALE_ID = /^\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function saleBranchOf(req: Request) {
  const param = typeof req.params?.id === 'string' ? req.params.id : undefined;
  const id = param && UUID.test(param) ? param : SALE_ID.exec(req.path)?.[1];
  if (!id || !req.auth) return null;
  const reading = req.method === 'GET' && seesEveryBranchSale(req.auth);
  if (!reading && !req.auth.canBookAllBranches) return null;
  const [sale] = (await AppDataSource.query(
    `SELECT s.branch_id AS "branchId"
       FROM sales s JOIN branches b ON b.id = s.branch_id
      WHERE s.id = $1 AND ($2 OR (b.kind::text = 'branch' AND b.status::text = 'active' AND b.deleted_at IS NULL))`,
    [id, reading],
  )) as { branchId: string }[];
  return sale?.branchId ?? null;
}
