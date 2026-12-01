import Decimal from 'decimal.js';
import { type EntityManager } from 'typeorm';
import { pagedSql } from '../../lib/paged-sql';
import { AppDataSource } from '../../database/data-source';
import { repo, withTransaction } from '../../database/transaction';
import { toQuantity } from '../../database/transformers';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { escapeLike } from '../../lib/pagination';
import { TODAY_SQL, today } from '../../lib/validation';
import { auditService } from '../audit/audit.service';
import { MIN_SHELF_DAYS } from '../inventory/shelf-life';
import { normalizeSerials } from '../inventory/inventory-items.service';
import { transfersService } from '../inventory/transfers.service';
import { StockOut } from '../inventory/stock-out.entity';
import { nextSequence } from '../sequences/sequences';
import { createHold } from '../stock-holds/stock-holds.service';
import { StockRequest, StockRequestItem, type StockRequestStatus } from './stock-request.entity';
import {
  type CreateStockRequestInput,
  type DecideStockRequestInput,
  type IncomingStockQuery,
  type ReceiveStockInput,
  type StockRequestListQuery,
} from './stock-requests.schemas';

export async function viewScope(branchId: string | null) {
  if (!branchId) return null;
  const [row] = (await AppDataSource.query('SELECT kind::text AS kind FROM branches WHERE id = $1', [
    branchId,
  ])) as {
    kind: string;
  }[];
  return row?.kind === 'warehouse' ? null : branchId;
}

async function sourceBranch(manager: EntityManager, fromBranchId: string | null, askingBranchId?: string) {
  if (!fromBranchId) return warehouseId(manager);
  if (fromBranchId === askingBranchId) throw AppError.badRequest('A branch cannot ask itself for stock');
  const [row] = (await manager.query(
    `SELECT id, name, kind::text AS kind, status::text AS status FROM branches WHERE id = $1 AND deleted_at IS NULL`,
    [fromBranchId],
  )) as { id: string; name: string; kind: string; status: string }[];
  if (!row || (row.kind !== 'branch' && row.kind !== 'dispatch')) {
    throw AppError.badRequest('Choose a branch to ask the stock from');
  }
  if (row.status !== 'active') throw AppError.badRequest(`${row.name} is inactive`);
  return row.id;
}

async function warehouseId(manager: EntityManager) {
  const [row] = (await manager.query(
    `SELECT id FROM branches WHERE kind::text = 'warehouse' AND deleted_at IS NULL LIMIT 1`,
  )) as { id: string }[];
  if (!row) throw AppError.conflict('There is no Super Admin stock to ask from');
  return row.id;
}

const SELLABLE = `COALESCE((SELECT SUM(m.qty) FROM stock_movements m LEFT JOIN product_batches b ON b.id = m.batch_id
                    WHERE m.product_id = p.id AND (b.expiry_date IS NULL OR b.expiry_date >= ${TODAY_SQL} + ${MIN_SHELF_DAYS})), 0)`;

const person = (alias: string) =>
  `CASE WHEN ${alias}.id IS NULL THEN NULL ELSE json_build_object('id', ${alias}.id,
     'name', TRIM(CONCAT(${alias}.first_name, ' ', ${alias}.last_name)), 'role', ${alias}.role) END`;

const SELECT = `
  SELECT r.id, r.request_no AS "requestNo", r.status, r.note, r.decision_note AS "decisionNote",
         r.decided_at AS "decidedAt", r.sent_at AS "sentAt", r.received_at AS "receivedAt", r.created_at AS "createdAt",
         json_build_object('id', b.id, 'name', b.name, 'code', b.code, 'kind', b.kind) AS branch,
         CASE WHEN fb.id IS NULL THEN NULL
              ELSE json_build_object('id', fb.id, 'name', fb.name, 'code', fb.code) END AS "fromBranch",
         ${person('rq')} AS "requestedBy", ${person('dc')} AS "decidedBy", ${person('rc')} AS "receivedBy",
         COALESCE((SELECT json_agg(json_build_object(
                    'id', it.id, 'productId', it.product_id, 'productName', p.name, 'unit', p.unit,
                    'qty', it.qty::text, 'approvedQty', LEAST(it.approved_qty, it.qty)::text, 'note', it.note,
                    'available', ${SELLABLE}::text,
                    'sentQty', COALESCE((SELECT SUM(o.qty) FROM stock_outs o WHERE o.stock_request_id = r.id
                                AND o.product_id = it.product_id AND o.deleted_at IS NULL), 0)::text,
                    'receivedQty', COALESCE((SELECT SUM(o.qty) FROM stock_outs o WHERE o.stock_request_id = r.id
                                AND o.product_id = it.product_id AND o.deleted_at IS NULL AND o.received_at IS NOT NULL), 0)::text
                  ) ORDER BY p.name)
                    FROM stock_request_items it JOIN products p ON p.id = it.product_id
                   WHERE it.request_id = r.id), '[]') AS items,
         COALESCE((SELECT array_agg(DISTINCT o.transfer_no) FROM stock_outs o
                    WHERE o.stock_request_id = r.id AND o.deleted_at IS NULL AND o.transfer_no IS NOT NULL), '{}') AS "transferNos",
         COALESCE((SELECT json_agg(t ORDER BY t."sentAt") FROM (
                    SELECT o.transfer_no AS "transferNo", MIN(o.created_at) AS "sentAt", SUM(o.qty)::text AS qty,
                           bool_and(o.received_at IS NOT NULL) AS received, MAX(o.received_at) AS "receivedAt",
                           (SELECT TRIM(CONCAT(x.first_name, ' ', x.last_name)) FROM staff_profiles x
                             WHERE x.id = (array_agg(o.created_by))[1]) AS "sentBy",
                           (SELECT TRIM(CONCAT(x.first_name, ' ', x.last_name)) FROM staff_profiles x
                             WHERE x.id = (array_agg(o.received_by) FILTER (WHERE o.received_by IS NOT NULL))[1]) AS "receivedBy"
                      FROM stock_outs o
                     WHERE o.stock_request_id = r.id AND o.deleted_at IS NULL AND o.transfer_no IS NOT NULL
                     GROUP BY o.transfer_no) t), '[]') AS transfers,
         COALESCE((SELECT json_agg(json_build_object(
                    'id', h.id, 'holdNo', h.hold_no, 'serial', hi.serial, 'productName', hp.name,
                    'reason', h.reason, 'note', h.note, 'status', h.status, 'decisionNote', h.decision_note,
                    'createdAt', h.created_at) ORDER BY h.created_at)
                    FROM stock_holds h JOIN inventory_items hi ON hi.id = h.item_id
                    JOIN products hp ON hp.id = h.product_id
                   WHERE h.stock_request_id = r.id), '[]') AS holds
    FROM stock_requests r
    JOIN branches b ON b.id = r.branch_id
    LEFT JOIN branches fb ON fb.id = r.from_branch_id
    LEFT JOIN staff_profiles rq ON rq.id = r.created_by
    LEFT JOIN staff_profiles dc ON dc.id = r.decided_by
    LEFT JOIN staff_profiles rc ON rc.id = r.received_by
   WHERE r.deleted_at IS NULL`;

interface ItemRow {
  id: string;
  productId: string;
  productName: string;
  unit: string;
  qty: string;
  approvedQty: string | null;
  note: string | null;
  available: string;
  sentQty: string;
  receivedQty: string;
}

function toDto(row: Record<string, unknown> & { items: ItemRow[] }) {
  return {
    ...row,
    items: row.items.map((i) => ({
      ...i,
      qty: toQuantity(i.qty),
      approvedQty: i.approvedQty === null ? null : toQuantity(i.approvedQty),
      available: toQuantity(i.available),
      sentQty: toQuantity(i.sentQty),
      receivedQty: toQuantity(i.receivedQty),
    })),
  };
}

async function findOne(id: string, branchId: string | null, manager?: EntityManager) {
  const params: unknown[] = [id];
  let where = ' AND r.id = $1';
  if (branchId) {
    params.push(branchId);
    where += ' AND (r.branch_id = $2 OR r.from_branch_id = $2)';
  }
  const [row] = (await (manager ?? AppDataSource.manager).query(`${SELECT}${where}`, params)) as (Record<
    string,
    unknown
  > & { items: ItemRow[] })[];
  if (!row) throw AppError.notFound('Stock request');
  return toDto(row);
}

async function lock(manager: EntityManager, id: string) {
  const request = await repo(StockRequest, manager)
    .createQueryBuilder('r')
    .setLock('pessimistic_write')
    .where('r.id = :id AND r.deletedAt IS NULL', { id })
    .getOne();
  if (!request) throw AppError.notFound('Stock request');
  return request;
}

async function checkItems(em: EntityManager, input: CreateStockRequestInput, source: string) {
  const [from] = (await em.query('SELECT name, kind::text AS kind FROM branches WHERE id = $1', [
    source,
  ])) as {
    name: string;
    kind: string;
  }[];
  const stockName = from?.kind === 'warehouse' ? 'the Super Admin stock' : (from?.name ?? 'that branch');
  const ids = [...new Set(input.items.map((i) => i.productId))];
  if (ids.length !== input.items.length) throw AppError.badRequest('Each product can be asked once');
  const found = (await em.query(
    `SELECT p.id, p.name, ${SELLABLE}::text AS available
       FROM products p WHERE p.id = ANY($1::uuid[]) AND p.branch_id = $2 AND p.deleted_at IS NULL`,
    [ids, source],
  )) as { id: string; name: string; available: string }[];
  if (found.length !== ids.length) {
    throw AppError.badRequest(`Ask only for products of ${stockName}`);
  }
  const short = input.items.flatMap((item) => {
    const product = found.find((p) => p.id === item.productId)!;
    return new Decimal(item.qty).gt(product.available)
      ? [
          {
            productId: product.id,
            name: product.name,
            available: toQuantity(product.available).toString(),
          },
        ]
      : [];
  });
  if (short.length) {
    throw AppError.unprocessable(
      short.map((p) => `${p.name}: only ${p.available} in ${stockName}`).join('; '),
      { products: short },
    );
  }
}

async function saveItems(em: EntityManager, requestId: string, input: CreateStockRequestInput) {
  const items = repo(StockRequestItem, em);
  await items.save(
    input.items.map((i) =>
      items.create({
        requestId,
        productId: i.productId,
        qty: toQuantity(i.qty),
        approvedQty: null,
        note: i.note ?? null,
      }),
    ),
  );
}

async function record(
  manager: EntityManager,
  actor: Actor,
  request: StockRequest,
  action: string,
  before: object | null,
) {
  await auditService.record(
    {
      actor,
      branchId: request.branchId,
      action,
      entity: 'stock_request',
      entityId: request.id,
      before,
      after: { requestNo: request.requestNo, status: request.status },
    },
    manager,
  );
}

export const stockRequestsService = {
  async catalog(search: string | undefined, fromBranchId: string | null) {
    const manager = AppDataSource.manager;
    const source = await sourceBranch(manager, fromBranchId);
    const params: unknown[] = [source];
    let filter = '';
    if (search) {
      params.push(`%${escapeLike(search)}%`);
      filter = ` AND (p.name ILIKE $2 OR p.sku ILIKE $2 OR p.barcode ILIKE $2 OR p.batch_no ILIKE $2)`;
    }
    const rows = (await manager.query(
      `SELECT p.id, p.name, p.unit, p.batch_no AS "batchNo", c.name AS "categoryName", ${SELLABLE}::text AS available
         FROM products p LEFT JOIN categories c ON c.id = p.category_id
        WHERE p.branch_id = $1 AND p.deleted_at IS NULL AND p.status = 'active'${filter}
        ORDER BY p.name LIMIT 300`,
      params,
    )) as { available: string }[];
    return rows.map((r) => ({ ...r, available: toQuantity(r.available) }));
  },

  async sources(viewer: string | null) {
    const params: unknown[] = [];
    let mine = '';
    if (viewer) {
      params.push(viewer);
      mine = ' AND id <> $1';
    }
    return (await AppDataSource.query(
      `SELECT id, name, code, kind::text AS kind FROM branches
        WHERE kind::text IN ('branch', 'dispatch') AND status::text = 'active' AND deleted_at IS NULL${mine}
        ORDER BY name`,
      params,
    )) as { id: string; name: string; code: string; kind: string }[];
  },

  async list(viewer: string | null, query: StockRequestListQuery) {
    const branchId = await viewScope(viewer);
    const params: unknown[] = [];
    let where = '';
    if (branchId) {
      params.push(branchId);
      where += ` AND (r.branch_id = $${params.length} OR r.from_branch_id = $${params.length})`;
    }
    if (query.status) {
      params.push(query.status);
      where += ` AND r.status = $${params.length}`;
    }
    const { rows, meta } = await pagedSql<Record<string, unknown> & { items: ItemRow[] }>(
      `${SELECT}${where} ORDER BY (r.status = 'pending') DESC, r.created_at DESC`,
      params,
      query,
      300,
    );
    return { items: rows.map(toDto), meta };
  },

  async pendingCount() {
    const [row] = (await AppDataSource.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
              COUNT(*) FILTER (WHERE status = 'approved')::int AS "toSend"
         FROM stock_requests WHERE deleted_at IS NULL`,
    )) as { pending: number; toSend: number }[];
    return { pending: row?.pending ?? 0, toSend: row?.toSend ?? 0 };
  },

  get: async (viewer: string | null, id: string) => findOne(id, await viewScope(viewer)),

  async create(actor: Actor, branchId: string, input: CreateStockRequestInput) {
    return withTransaction(async (em) => {
      const [branch] = (await em.query('SELECT code, kind FROM branches WHERE id = $1', [branchId])) as {
        code: string;
        kind: string;
      }[];
      if (!branch || (branch.kind !== 'branch' && branch.kind !== 'dispatch')) {
        throw AppError.conflict('Only a branch or the Dispatch Department asks the Super Admin for stock');
      }
      const fromBranchId = input.fromBranchId ?? null;
      await checkItems(em, input, await sourceBranch(em, fromBranchId, branchId));
      const seq = await nextSequence(em, branchId, 'stock_request');
      const requests = repo(StockRequest, em);
      const saved = await requests.save(
        requests.create({
          branchId,
          requestNo: `${branch.code}-SR-${String(seq).padStart(6, '0')}`,
          status: 'pending',
          fromBranchId,
          note: input.note ?? null,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        }),
      );
      await saveItems(em, saved.id, input);
      await record(em, actor, saved, 'create', null);
      return findOne(saved.id, branchId, em);
    });
  },

  async update(actor: Actor, branchId: string, id: string, input: CreateStockRequestInput) {
    return withTransaction(async (em) => {
      const request = await lock(em, id);
      if (request.branchId !== branchId) throw AppError.notFound('Stock request');
      if (request.status !== 'pending') {
        throw AppError.conflict(`This request is already ${request.status}, so it cannot be changed`);
      }
      const before = await findOne(id, branchId, em);
      const beforeNote = request.note;
      await checkItems(em, input, await sourceBranch(em, request.fromBranchId, branchId));
      await repo(StockRequestItem, em).delete({ requestId: id });
      await saveItems(em, id, input);
      request.note = input.note ?? null;
      request.updatedBy = actor.userId;
      await repo(StockRequest, em).save(request);
      await auditService.record(
        {
          actor,
          branchId,
          action: 'update',
          entity: 'stock_request',
          entityId: id,
          before: {
            note: beforeNote,
            items: before.items.map((i) => ({ productId: i.productId, qty: i.qty })),
          },
          after: {
            note: request.note,
            items: input.items.map((i) => ({ productId: i.productId, qty: i.qty })),
          },
        },
        em,
      );
      return findOne(id, branchId, em);
    });
  },

  async cancel(actor: Actor, branchId: string, id: string) {
    return withTransaction(async (em) => {
      const request = await lock(em, id);
      if (request.branchId !== branchId) throw AppError.notFound('Stock request');
      if (request.status !== 'pending') throw AppError.conflict(`This request is already ${request.status}`);
      request.status = 'cancelled';
      request.updatedBy = actor.userId;
      await repo(StockRequest, em).save(request);
      await record(em, actor, request, 'cancel', { status: 'pending' });
      return findOne(id, branchId, em);
    });
  },

  async remove(actor: Actor, id: string) {
    await withTransaction(async (em) => {
      const request = await lock(em, id);
      if (request.status === 'sent' || request.status === 'received')
        throw AppError.conflict(`This request is already ${request.status}: its stock has left`);
      const [sent] = (await em.query(
        `SELECT count(*)::int AS n FROM stock_outs WHERE stock_request_id = $1 AND deleted_at IS NULL`,
        [id],
      )) as { n: number }[];
      if (sent && sent.n > 0)
        throw AppError.conflict('Stock was already sent for this request. Remove that stock out first.');
      await record(em, actor, request, 'delete', { status: request.status });
      await repo(StockRequest, em).update({ id }, { deletedBy: actor.userId, deletedAt: new Date() });
    });
  },

  async decide(actor: Actor, id: string, approve: boolean, input: DecideStockRequestInput) {
    return withTransaction(async (em) => {
      const request = await lock(em, id);
      if (request.status !== 'pending') throw AppError.conflict(`This request is already ${request.status}`);
      const items = await repo(StockRequestItem, em).findBy({ requestId: id });
      if (approve) {
        const given = new Map((input.items ?? []).map((i) => [i.id, i.approvedQty]));
        for (const id of given.keys()) {
          if (!items.some((i) => i.id === id)) throw AppError.badRequest('An item is not on this request');
        }
        const over = items.filter((item) => new Decimal(given.get(item.id) ?? item.qty).gt(item.qty));
        if (over.length) {
          const names = (await em.query(`SELECT id, name FROM products WHERE id = ANY($1::uuid[])`, [
            over.map((i) => i.productId),
          ])) as { id: string; name: string }[];
          throw AppError.unprocessable(
            `You can approve up to what the branch asked: ${over
              .map(
                (i) =>
                  `${names.find((n) => n.id === i.productId)?.name ?? 'Product'} ${toQuantity(i.qty).toString()}`,
              )
              .join(', ')}`,
            {
              items: over.map((i) => ({
                id: i.id,
                asked: toQuantity(i.qty).toString(),
                approved: toQuantity(given.get(i.id)!).toString(),
              })),
            },
          );
        }
        for (const item of items) {
          item.approvedQty = toQuantity(given.get(item.id) ?? item.qty);
        }
        if (items.every((i) => new Decimal(i.approvedQty ?? 0).isZero())) {
          throw AppError.badRequest('Approve at least one product, or reject the request');
        }
        await repo(StockRequestItem, em).save(items);
      }
      Object.assign(request, {
        status: approve ? 'approved' : 'rejected',
        decidedBy: actor.userId,
        decidedAt: new Date(),
        decisionNote: input.note ?? null,
        updatedBy: actor.userId,
      });
      await repo(StockRequest, em).save(request);
      await record(em, actor, request, approve ? 'approve' : 'reject', { status: 'pending' });
      return findOne(id, null, em);
    });
  },

  async assertSendable(
    manager: EntityManager,
    requestId: string,
    toBranchId: string,
    fromBranchId: string | null,
  ) {
    const request = await lock(manager, requestId);
    if (request.branchId !== toBranchId) {
      throw AppError.badRequest(`${request.requestNo} was asked by another branch`);
    }
    if ((request.fromBranchId ?? null) !== fromBranchId) {
      throw AppError.forbidden(
        request.fromBranchId
          ? `${request.requestNo} is sent by the branch it was asked from`
          : `${request.requestNo} is sent from the Super Admin stock`,
      );
    }
    if (request.status !== 'approved' && request.status !== 'sent') {
      throw AppError.conflict(`${request.requestNo} is ${request.status}. Approve it before sending stock.`);
    }
    return request;
  },

  async assertWithinApproval(
    manager: EntityManager,
    requestId: string,
    lines: { productId: string; qty: string }[],
  ) {
    const rows = (await manager.query(
      `SELECT it.product_id AS "productId", p.name, COALESCE(LEAST(it.approved_qty, it.qty), 0)::text AS approved,
              COALESCE((SELECT SUM(o.qty) FROM stock_outs o WHERE o.stock_request_id = it.request_id
                         AND o.product_id = it.product_id AND o.deleted_at IS NULL), 0)::text AS sent
         FROM stock_request_items it JOIN products p ON p.id = it.product_id
        WHERE it.request_id = $1`,
      [requestId],
    )) as { productId: string; name: string; approved: string; sent: string }[];
    const wanted = new Map<string, Decimal>();
    for (const line of lines) {
      wanted.set(line.productId, (wanted.get(line.productId) ?? new Decimal(0)).plus(line.qty));
    }
    for (const [productId, qty] of wanted) {
      const row = rows.find((r) => r.productId === productId);
      if (!row)
        throw AppError.unprocessable('A product on this Stock Out is not on the request', { productId });
      const left = Decimal.max(new Decimal(row.approved).minus(row.sent), 0);
      if (qty.gt(left)) {
        throw AppError.unprocessable(
          `${row.name}: only ${toQuantity(left).toString()} more can be sent on this request (approved ${toQuantity(row.approved).toString()}, sent ${toQuantity(row.sent).toString()})`,
          { productId, left: toQuantity(left).toString() },
        );
      }
    }
  },

  async refresh(manager: EntityManager, actor: Actor, requestId: string | null) {
    if (!requestId) return;
    const [row] = (await manager.query(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE received_at IS NOT NULL)::int AS received,
              MAX(received_at) AS "receivedAt"
         FROM stock_outs WHERE stock_request_id = $1 AND deleted_at IS NULL`,
      [requestId],
    )) as { total: number; received: number; receivedAt: Date | null }[];
    const request = await repo(StockRequest, manager).findOneBy({ id: requestId });
    if (!request || request.status === 'cancelled' || request.status === 'rejected') return;
    const status: StockRequestStatus =
      !row || row.total === 0 ? 'approved' : row.received === row.total ? 'received' : 'sent';
    if (status === request.status) return;
    const before = { status: request.status };
    Object.assign(request, {
      status,
      sentAt: status === 'approved' ? null : (request.sentAt ?? new Date()),
      receivedAt: status === 'received' ? (row?.receivedAt ?? new Date()) : null,
      receivedBy: status === 'received' ? actor.userId : null,
      updatedBy: actor.userId,
    });
    await repo(StockRequest, manager).save(request);
    await record(manager, actor, request, status, before);
  },

  async incoming(viewer: string | null, query: IncomingStockQuery) {
    const branchId = await viewScope(viewer);
    const params: unknown[] = [];
    const where = ['o.deleted_at IS NULL', 'o.to_branch_id IS NOT NULL', 'o.transfer_no IS NOT NULL'];
    if (branchId) {
      params.push(branchId);
      where.push(`o.to_branch_id = $${params.length}`);
    }
    if (query.transferNo) {
      params.push(query.transferNo.toUpperCase());
      where.push(`o.transfer_no = $${params.length}`);
    }
    const having =
      query.status === 'waiting'
        ? 'HAVING bool_or(o.received_at IS NULL)'
        : query.status === 'received'
          ? 'HAVING bool_and(o.received_at IS NOT NULL)'
          : '';
    const { rows, meta } = await pagedSql<
      Record<string, unknown> & { transferNo: string; items: { qty: string }[] }
    >(
      `SELECT o.transfer_no AS "transferNo", to_char(MIN(o.date), 'YYYY-MM-DD') AS date,
              MIN(o.created_at) AS "sentAt", bool_and(o.received_at IS NOT NULL) AS received,
              MAX(o.received_at) AS "receivedAt",
              (SELECT ${person('rc')} FROM staff_profiles rc WHERE rc.id = (array_agg(o.received_by))[1]) AS "receivedBy",
              (SELECT ${person('sd')} FROM staff_profiles sd WHERE sd.id = (array_agg(o.created_by))[1]) AS "sentBy",
              json_build_object('id', tb.id, 'name', tb.name, 'code', tb.code) AS "toBranch",
              json_build_object('id', fb.id, 'name', fb.name, 'code', fb.code, 'kind', fb.kind) AS "fromBranch",
              (SELECT json_build_object('id', sr.id, 'requestNo', sr.request_no) FROM stock_requests sr
                WHERE sr.id = (array_agg(o.stock_request_id))[1]) AS request,
              MAX(o.note) AS note,
              json_agg(json_build_object('id', o.id, 'productId', o.product_id, 'productName', p.name, 'unit', p.unit,
                       'qty', o.qty::text, 'received', o.received_at IS NOT NULL,
                       'labels', (SELECT COUNT(*) FROM inventory_items i WHERE i.stock_out_id = o.id)::int,
                       'serials', COALESCE((SELECT json_agg(i.serial ORDER BY i.serial) FROM inventory_items i
                                             WHERE i.stock_out_id = o.id AND i.deleted_at IS NULL), '[]'::json),
                       'issues', COALESCE((SELECT json_agg(json_build_object('serial', i.serial, 'reason', h.reason,
                                                    'status', h.status, 'holdNo', h.hold_no) ORDER BY i.serial)
                                             FROM stock_holds h JOIN inventory_items i ON i.id = h.item_id
                                            WHERE h.transfer_no = o.transfer_no AND i.stock_out_id = o.id), '[]'::json))
                       ORDER BY p.name) AS items
         FROM stock_outs o
         JOIN products p ON p.id = o.product_id
         JOIN branches tb ON tb.id = o.to_branch_id
         JOIN branches fb ON fb.id = o.branch_id
        WHERE ${where.join(' AND ')}
        GROUP BY o.transfer_no, tb.id, fb.id
        ${having}
        ORDER BY bool_and(o.received_at IS NOT NULL) ASC, MIN(o.created_at) DESC`,
      params,
      query,
      300,
    );
    return {
      items: rows.map((r) => ({ ...r, items: r.items.map((i) => ({ ...i, qty: toQuantity(i.qty) })) })),
      meta,
    };
  },

  async receive(actor: Actor, branchId: string, transferNo: string, input: ReceiveStockInput) {
    const { date } = input;
    await withTransaction(async (em) => {
      const outs = await repo(StockOut, em)
        .createQueryBuilder('o')
        .setLock('pessimistic_write')
        .where('o.transferNo = :transferNo AND o.toBranchId = :branchId AND o.deletedAt IS NULL', {
          transferNo,
          branchId,
        })
        .getMany();
      if (outs.length === 0) throw AppError.notFound('Transfer');
      const waiting = outs.filter((o) => !o.receivedAt);
      if (waiting.length === 0) throw AppError.conflict(`${transferNo} is already received`);
      const [toBranch] = (await em.query('SELECT id, name FROM branches WHERE id = $1', [branchId])) as {
        id: string;
        name: string;
      }[];
      const day = date ?? today();
      const issues = new Map(
        normalizeSerials(input.issues.map((i) => i.serial)).map((serial, index) => [
          serial,
          input.issues[index]!,
        ]),
      );
      const arriving = new Map<string, { stockRequestId: string | null }>();
      for (const out of waiting) {
        if (day < out.date) throw AppError.badRequest('The receiving date cannot be before the sending date');
        const pieces = (await em.query(
          `SELECT id, serial, product_id AS "productId", batch_id AS "batchId"
             FROM inventory_items WHERE stock_out_id = $1`,
          [out.id],
        )) as { id: string; serial: string; productId: string; batchId: string | null }[];
        for (const piece of pieces) arriving.set(piece.serial, { stockRequestId: out.stockRequestId });
        await transfersService.receive(
          em,
          actor,
          Object.assign(new StockOut(), out, { date: day }),
          toBranch!,
          pieces,
        );
        await repo(StockOut, em).update({ id: out.id }, { receivedAt: new Date(), receivedBy: actor.userId });
      }
      const strangers = [...issues.keys()].filter((serial) => !arriving.has(serial));
      if (strangers.length) {
        throw AppError.unprocessable(`Not on ${transferNo}: ${strangers.join(', ')}`);
      }
      for (const [serial, issue] of issues) {
        await createHold(em, actor, {
          branchId,
          serial,
          from: ['in_stock'],
          reason: issue.reason,
          note: issue.note ?? null,
          stockRequestId: arriving.get(serial)?.stockRequestId ?? null,
          transferNo,
          source: transferNo,
        });
      }
      await auditService.record(
        {
          actor,
          branchId,
          action: 'receive',
          entity: 'stock_transfer',
          entityId: waiting[0]!.id,
          after: {
            transferNo,
            items: waiting.map((o) => ({ productId: o.productId, qty: o.qty })),
            issues: [...issues.entries()].map(([serial, issue]) => ({ serial, reason: issue.reason })),
          },
        },
        em,
      );
      for (const requestId of new Set(outs.map((o) => o.stockRequestId))) {
        await this.refresh(em, actor, requestId);
      }
    });
    const { items } = await this.incoming(branchId, { transferNo });
    return items.find((t) => t.transferNo === transferNo) ?? null;
  },
};
