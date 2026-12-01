import Decimal from 'decimal.js';
import type { DataSource } from 'typeorm';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { auditService } from '../audit/audit.service';
import { stockLedger } from './stock-ledger';

export interface TrimGrnLineSummary {
  grnNo: string;
  product: string;
  before: string;
  after: string;
  removedLabels: string[];
}

class DryRunRollback extends Error {}

interface Piece {
  id: string;
  serial: string;
  status: string;
  branchId: string;
  sourceType: string;
  sourceId: string;
  stockOutId: string | null;
  saleId: string | null;
}

export async function trimGrnLine(
  source: DataSource,
  input: { grnNo: string; serials: string[]; actor: Actor; dryRun?: boolean },
): Promise<TrimGrnLineSummary> {
  let summary: TrimGrnLineSummary | null = null;
  try {
    await source.transaction(async (em) => {
      const pieces = (await em.query(
        `SELECT id, serial, status::text AS status, branch_id AS "branchId", source_type AS "sourceType",
                source_id AS "sourceId", stock_out_id AS "stockOutId", sale_id AS "saleId"
           FROM inventory_items WHERE serial = ANY($1) AND deleted_at IS NULL FOR UPDATE`,
        [input.serials],
      )) as Piece[];
      const found = new Set(pieces.map((p) => p.serial));
      const missing = input.serials.filter((s) => !found.has(s));
      if (missing.length) throw AppError.notFound(`Labels ${missing.join(', ')}`);
      const sourceIds = new Set(pieces.map((p) => `${p.sourceType}:${p.sourceId}`));
      if (sourceIds.size !== 1 || pieces[0]!.sourceType !== 'stock_in')
        throw AppError.conflict('The labels must all come from one GRN line');
      const busy = pieces.filter((p) => p.status !== 'in_stock' || p.stockOutId || p.saleId);
      if (busy.length)
        throw AppError.conflict(
          `${busy.map((p) => p.serial).join(', ')} are not back in stock: remove them from their transfer first`,
        );
      const [held] = (await em.query(`SELECT count(*)::int AS n FROM stock_holds WHERE item_id = ANY($1)`, [
        pieces.map((p) => p.id),
      ])) as { n: number }[];
      if (held && held.n > 0) throw AppError.conflict('Some of these labels are under observation');

      const [line] = (await em.query(
        `SELECT si.id, si.branch_id AS "branchId", si.product_id AS "productId", si.qty::text AS qty,
                si.received_qty::text AS "receivedQty", si.date::text AS date, p.name AS product
           FROM stock_ins si JOIN products p ON p.id = si.product_id
          WHERE si.id = $1 AND si.grn_no = $2 AND si.deleted_at IS NULL FOR UPDATE OF si`,
        [pieces[0]!.sourceId, input.grnNo],
      )) as {
        id: string;
        branchId: string;
        productId: string;
        qty: string;
        receivedQty: string | null;
        date: string;
        product: string;
      }[];
      if (!line) throw AppError.notFound(`These labels are not on ${input.grnNo}`);
      if (pieces.some((p) => p.branchId !== line.branchId))
        throw AppError.conflict('Some labels are no longer in the stock that received this GRN');
      const after = new Decimal(line.qty).minus(pieces.length);
      if (after.lte(0)) throw AppError.badRequest('Removing these labels would leave the GRN line empty');

      const movements = (await em.query(
        `SELECT m.type::text AS type, m.batch_id AS "batchId", m.unit_cost::text AS "unitCost"
           FROM stock_movements m
          WHERE m.reference_type = 'stock_in' AND m.reference_id = $1 AND m.reversal_of_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM stock_movements r WHERE r.reversal_of_id = m.id)`,
        [line.id],
      )) as { type: string; batchId: string | null; unitCost: string | null }[];
      if (movements.length !== 1) throw AppError.conflict('The GRN line has an unexpected stock posting');
      const posted = movements[0]!;

      await em.query('DELETE FROM inventory_items WHERE id = ANY($1)', [pieces.map((p) => p.id)]);
      await stockLedger.replace(
        em,
        {
          branchId: line.branchId,
          referenceType: 'stock_in',
          referenceId: line.id,
          actorId: input.actor.userId,
        },
        [
          {
            productId: line.productId,
            type: posted.type as 'stock_in',
            qty: after,
            batchId: posted.batchId,
            unitCost: posted.unitCost,
            date: line.date,
            note: `${input.grnNo} corrected: ${pieces.length} pieces never arrived`,
          },
        ],
        { reverseExisting: true, reversalNote: `${input.grnNo} corrected` },
      );
      await em.query(
        `UPDATE stock_ins SET qty = $2::numeric, received_qty = CASE WHEN received_qty IS NULL THEN NULL ELSE $2::numeric END,
                updated_by = $3, updated_at = now() WHERE id = $1`,
        [line.id, after.toFixed(3), input.actor.userId],
      );
      const removedLabels = pieces.map((p) => p.serial).sort();
      await auditService.record(
        {
          actor: input.actor,
          branchId: line.branchId,
          action: 'update',
          entity: 'stock_in',
          entityId: line.id,
          before: { grnNo: input.grnNo, qty: line.qty },
          after: { grnNo: input.grnNo, qty: after.toFixed(3), removedLabels },
        },
        em,
      );
      summary = {
        grnNo: input.grnNo,
        product: line.product,
        before: new Decimal(line.qty).toString(),
        after: after.toString(),
        removedLabels,
      };
      if (input.dryRun) throw new DryRunRollback();
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  return summary!;
}
