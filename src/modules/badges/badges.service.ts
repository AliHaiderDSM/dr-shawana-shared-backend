import { AppDataSource } from '../../database/data-source';
import { type Role } from '../../lib/permissions';
import { pendingGrnEdits } from '../inventory/stock-in-edits';
import { pendingReceipts } from '../inventory/store-receipts';
import { doctorChat } from '../chat/chat.service';
import { patientRequestsService } from '../patient-app/patient-requests.service';

export interface BadgeViewer {
  isSuperAdmin: boolean;
  role: Role;
  userId: string;
  branchId: string | null;
}

export interface BadgeCounts {
  stockRequests: number;
  incomingStock: number;
  writeOffs: number;
  observations: number;
  discountRequests: number;
  returns: number;
  replacements: number;
  exchanges: number;
  stockReceipts: number;
  patientRequests: number;
  patientMessages: number;
  labReturns: number;
  salesAwaitingApproval: number;
}

const PENDING_APPROVAL = `SELECT COUNT(*)::int AS n FROM sale_replacements WHERE status = 'pending_approval' AND deleted_at IS NULL`;

const EXCHANGES_PENDING = `SELECT COUNT(*)::int AS n FROM sale_exchanges WHERE status = 'pending_approval' AND deleted_at IS NULL AND ($1::uuid IS NULL OR branch_id = $1)`;

const TO_SEND = `SELECT COUNT(*)::int AS n FROM sale_replacements rp JOIN sales s ON s.id = rp.sale_id
  WHERE rp.status = 'approved' AND rp.deleted_at IS NULL AND COALESCE(rp.sender_branch_id, s.fulfillment_branch_id, s.branch_id) = $1`;

const OPEN_HOLDS = `SELECT COUNT(*)::int AS n FROM stock_holds WHERE status = 'open' AND ($1::uuid IS NULL OR branch_id = $1)`;

const AT_LAB = `SELECT COUNT(*)::int AS n FROM sale_return_items WHERE disposition = 'lab' AND deleted_at IS NULL`;

const SALES_AWAITING_APPROVAL = `SELECT COUNT(*)::int AS n FROM sales s
  JOIN branches b ON b.id = s.branch_id AND b.kind = 'branch'
  WHERE s.payment_status = 'awaiting_approval' AND s.deleted_at IS NULL`;

const one = async (sql: string, params: unknown[]) => {
  const [row] = (await AppDataSource.query(sql, params)) as { n: number }[];
  return row?.n ?? 0;
};

export async function badgeCounts(viewer: BadgeViewer): Promise<BadgeCounts> {
  if (viewer.isSuperAdmin) {
    const [stockRequests, incomingStock, writeOffs, discountRequests, returns] = await Promise.all([
      one(
        `SELECT COUNT(*)::int AS n FROM stock_requests WHERE status IN ('pending', 'approved') AND deleted_at IS NULL`,
        [],
      ),
      one(
        `SELECT COUNT(DISTINCT transfer_no)::int AS n FROM stock_outs
          WHERE transfer_no IS NOT NULL AND received_at IS NULL AND deleted_at IS NULL`,
        [],
      ),
      one(
        `SELECT COUNT(*)::int AS n FROM stock_write_offs WHERE status = 'pending' AND deleted_at IS NULL`,
        [],
      ),
      one(
        `SELECT COUNT(*)::int AS n FROM discount_requests WHERE status = 'pending' AND deleted_at IS NULL`,
        [],
      ),
      one(
        `SELECT COUNT(DISTINCT x.sale_return_id)::int AS n FROM sale_return_items x
          WHERE x.deleted_at IS NULL AND x.proposed_disposition IS NOT NULL
            AND x.disposition IN ('pending', 'quarantined')`,
        [],
      ),
    ]);
    return {
      patientMessages: viewer.role === 'doctor' ? await doctorChat.unread(viewer.userId) : 0,
      stockRequests,
      incomingStock,
      writeOffs,
      observations: await one(OPEN_HOLDS, [null]),
      discountRequests,
      returns,
      replacements: await one(PENDING_APPROVAL, []),
      exchanges: await one(EXCHANGES_PENDING, [null]),
      stockReceipts: (await pendingReceipts(null)) + (await pendingGrnEdits()),
      patientRequests: await patientRequestsService.openCount(null),
      labReturns: await one(AT_LAB, []),
      salesAwaitingApproval: 0,
    };
  }
  const branchId = viewer.branchId as string;
  const [branch] = (await AppDataSource.query('SELECT kind::text AS kind FROM branches WHERE id = $1', [
    branchId,
  ])) as {
    kind: string;
  }[];
  if (branch?.kind === 'warehouse') {
    const [toSend, onTheWay] = await Promise.all([
      one(
        `SELECT COUNT(*)::int AS n FROM stock_requests
          WHERE status = 'approved' AND from_branch_id IS NULL AND deleted_at IS NULL`,
        [],
      ),
      one(
        `SELECT COUNT(DISTINCT transfer_no)::int AS n FROM stock_outs
          WHERE transfer_no IS NOT NULL AND received_at IS NULL AND deleted_at IS NULL`,
        [],
      ),
    ]);
    return {
      patientMessages: viewer.role === 'doctor' ? await doctorChat.unread(viewer.userId) : 0,
      stockRequests: toSend,
      incomingStock: onTheWay,
      writeOffs: 0,
      observations: viewer.role === 'warehouse_keeper' ? await one(OPEN_HOLDS, [null]) : 0,
      discountRequests: 0,
      returns: 0,
      replacements: 0,
      exchanges: 0,
      stockReceipts: await pendingReceipts(branchId),
      patientRequests: 0,
      labReturns: viewer.role === 'lab_officer' ? await one(AT_LAB, []) : 0,
      salesAwaitingApproval: 0,
    };
  }
  const [stockRequests, incomingStock, writeOffs, discountRequests, returns] = await Promise.all([
    one(
      `SELECT COUNT(*)::int AS n FROM stock_requests
        WHERE deleted_at IS NULL
          AND ((branch_id = $1 AND status IN ('approved', 'sent')) OR (from_branch_id = $1 AND status = 'approved'))`,
      [branchId],
    ),
    one(
      `SELECT COUNT(DISTINCT transfer_no)::int AS n FROM stock_outs
        WHERE to_branch_id = $1 AND transfer_no IS NOT NULL AND received_at IS NULL AND deleted_at IS NULL`,
      [branchId],
    ),
    one(
      `SELECT COUNT(*)::int AS n FROM stock_write_offs WHERE branch_id = $1 AND status = 'pending' AND deleted_at IS NULL`,
      [branchId],
    ),
    one(
      `SELECT COUNT(*)::int AS n FROM discount_requests
        WHERE branch_id = $1 AND status IN ('pending', 'approved') AND deleted_at IS NULL`,
      [branchId],
    ),
    one(
      `SELECT COUNT(*)::int AS n FROM sale_returns r JOIN sales s ON s.id = r.sale_id
        WHERE r.status = 'pending' AND r.deleted_at IS NULL
          AND (
            ((r.branch_id = $1 OR s.fulfillment_branch_id = $1)
              AND EXISTS (SELECT 1 FROM sale_return_items x WHERE x.sale_return_id = r.id AND x.deleted_at IS NULL
                            AND x.disposition = 'pending' AND x.proposed_disposition IS NULL))
            OR (r.branch_id = $1 AND $2::boolean
              AND EXISTS (SELECT 1 FROM sale_return_items x WHERE x.sale_return_id = r.id AND x.deleted_at IS NULL
                            AND x.proposed_disposition IS NOT NULL AND x.disposition IN ('pending', 'quarantined')))
          )`,
      [branchId, viewer.role === 'branch_admin'],
    ),
  ]);
  return {
    patientMessages: viewer.role === 'doctor' ? await doctorChat.unread(viewer.userId) : 0,
    stockRequests,
    incomingStock,
    writeOffs,
    observations: branch?.kind === 'dispatch' ? await one(OPEN_HOLDS, [branchId]) : 0,
    discountRequests,
    returns,
    replacements: await one(TO_SEND, [branchId]),
    exchanges: await one(EXCHANGES_PENDING, [branchId]),
    stockReceipts: 0,
    patientRequests: await patientRequestsService.openCount(branchId),
    labReturns: 0,
    salesAwaitingApproval: viewer.role === 'payment_approver' ? await one(SALES_AWAITING_APPROVAL, []) : 0,
  };
}
