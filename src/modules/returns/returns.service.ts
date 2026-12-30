import { type EntityManager, type SelectQueryBuilder } from 'typeorm';
import { branchScopedRepository } from '../../database/branch-scoped.repository';
import { AppDataSource } from '../../database/data-source';
import { repo, withTransaction } from '../../database/transaction';
import { Decimal, toMoney, toQuantity } from '../../database/transformers';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { withoutInternals } from '../../lib/http';
import { escapeLike, paginate } from '../../lib/pagination';
import { today } from '../../lib/validation';
import { accountSheetsRepository } from '../accounts/accounts.repository';
import { auditService } from '../audit/audit.service';
import { Branch } from '../branches/branch.entity';
import { inventoryItemsService } from '../inventory/inventory-items.service';
import { saleSummaries } from './sale-links';
import { stockLedger } from '../inventory/stock-ledger';
import { Sale } from '../sales/sale.entity';
import { nextSequence } from '../sequences/sequences';
import { SaleReturnItem, type ReturnDisposition } from './sale-return-item.entity';
import { SaleReturn, type ReturnReason } from './sale-return.entity';
import {
  type CreateReturnInput,
  type LabDecision,
  type LabReturnsQuery,
  type RefundInput,
  type ResolveItemInput,
  type ReturnListQuery,
} from './returns.schemas';
import { stockBranchOf, stockProducts } from '../sales/fulfilment';
import { REPLACEMENT_REFERENCE, replacementsService } from './replacements.service';
import { phoneLike } from '../patients/phone';

const returns = branchScopedRepository(SaleReturn, 'sr');
const returnItems = branchScopedRepository(SaleReturnItem, 'ri');
const REFERENCE = 'sale_return';
const SALE_REFERENCE = 'sale';

const PIECE_STATUS = {
  quarantined: 'quarantined',
  restocked: 'in_stock',
  damaged: 'damaged',
  expired: 'expired',
  supplier: 'supplier_returned',
  lab: 'at_lab',
} as const;

const PIECE_EVENT = {
  quarantined: 'quarantined',
  restocked: 'restocked',
  damaged: 'damaged',
  expired: 'expired',
  supplier: 'supplier_returned',
  lab: 'sent_to_lab',
} as const;

const OPEN_DISPOSITIONS: ReturnDisposition[] = ['pending', 'quarantined', 'lab'];
const WAITING = "i.disposition = 'lab'";
const DONE = "i.disposition <> 'lab'";

async function restoreSources(manager: EntityManager, saleId: string) {
  const siblings = await repo(SaleReturn, manager).find({ where: { saleId }, select: { id: true } });
  return [
    { referenceType: SALE_REFERENCE, referenceIds: [saleId] },
    {
      referenceType: REPLACEMENT_REFERENCE,
      referenceIds: await replacementsService.idsForSale(manager, saleId),
    },
    { referenceType: REFERENCE, referenceIds: siblings.map((r) => r.id) },
  ];
}
const SEQUENCE_KEY = 'sale_return';

async function stockBranchOfSale(manager: EntityManager, saleId: string, fallback: string) {
  const sale = await repo(Sale, manager).findOne({
    where: { id: saleId },
    select: { id: true, branchId: true, fulfillmentBranchId: true },
  });
  return sale ? stockBranchOf(sale) : fallback;
}

interface SaleLine {
  productId: string;
  name: string | null;
  barcode: string | null;
  sold: Decimal;
  replaced: Decimal;
  returned: Decimal;
  lineTotal: Decimal;
}

const returnableOf = (line: SaleLine) => line.sold.plus(line.replaced).minus(line.returned);

function toReturnDto(r: SaleReturn) {
  const { sale, items, refundAccountSheet, branch: _branch, ...rest } = withoutInternals(r);
  const liveItems = (items ?? []).filter((i) => !i.deletedAt);
  return {
    ...rest,
    sale: sale
      ? {
          id: sale.id,
          invoiceNo: sale.invoiceNo,
          date: sale.date,
          saleType: sale.saleType,
          patient: sale.patient
            ? {
                id: sale.patient.id,
                patientNo: sale.patient.patientNo,
                name: sale.patient.name,
                phone: sale.patient.phone,
              }
            : null,
        }
      : null,
    totalQty: toQuantity(liveItems.reduce((sum, i) => sum.plus(i.qty), new Decimal(0))),
    refundAccountSheet: refundAccountSheet
      ? { id: refundAccountSheet.id, accountName: refundAccountSheet.accountName }
      : null,
    items: liveItems.map((i) => ({
      id: i.id,
      productId: i.productId,
      product: i.product ? { id: i.product.id, name: i.product.name, barcode: i.product.barcode } : null,
      qty: i.qty,
      disposition: i.disposition,
      resolvedAt: i.resolvedAt,
      resolvedBy: i.resolvedBy,
      resolutionNote: i.resolutionNote,
      proposedDisposition: i.proposedDisposition,
      proposedBy: i.proposedBy,
      proposedAt: i.proposedAt,
      proposalNote: i.proposalNote,
    })),
  };
}

function detailed(branchId: string | null, manager?: EntityManager) {
  const qb = repo(SaleReturn, manager).createQueryBuilder('sr').leftJoinAndSelect('sr.sale', 'sale');
  if (branchId) {
    qb.where('(sr.branchId = :branchId OR sale.fulfillmentBranchId = :branchId)', { branchId });
  }
  return qb
    .leftJoinAndSelect('sale.patient', 'patient')
    .leftJoinAndSelect('sr.items', 'item', 'item.deletedAt IS NULL')
    .leftJoinAndSelect('item.product', 'product')
    .leftJoinAndSelect('sr.refundAccountSheet', 'sheet');
}

async function getReturn(branchId: string | null, id: string, manager?: EntityManager) {
  const found = await detailed(branchId, manager).andWhere('sr.id = :id', { id }).getOne();
  if (!found) throw AppError.notFound('Return');
  return found;
}

async function lockSale(manager: EntityManager, branchId: string, saleId: string) {
  const sale = await repo(Sale, manager)
    .createQueryBuilder('s')
    .setLock('pessimistic_write')
    .where('s.id = :saleId AND s.branchId = :branchId', { saleId, branchId })
    .getOne();
  if (!sale) throw AppError.notFound('Sale');
  return sale;
}

async function saleLines(manager: EntityManager, saleId: string): Promise<Map<string, SaleLine>> {
  const rows: {
    productId: string;
    name: string;
    barcode: string | null;
    sold: string;
    replaced: string;
    returned: string;
    lineTotal: string;
  }[] = await manager.query(
    `SELECT si.product_id AS "productId", p.name, p.barcode,
              SUM(si.qty)::text AS sold, SUM(si.line_total)::text AS "lineTotal",
              COALESCE((SELECT SUM(ri.qty) FROM sale_return_items ri
                          JOIN sale_returns r ON r.id = ri.sale_return_id AND r.deleted_at IS NULL
                         WHERE r.sale_id = $1 AND ri.product_id = si.product_id AND ri.deleted_at IS NULL), 0)::text AS returned,
              COALESCE((SELECT SUM(pi.qty) FROM sale_replacement_items pi
                          JOIN sale_replacements rp ON rp.id = pi.sale_replacement_id AND rp.deleted_at IS NULL AND rp.status = 'sent'
                         WHERE rp.sale_id = $1 AND pi.product_id = si.product_id AND pi.deleted_at IS NULL), 0)::text AS replaced
         FROM sale_items si JOIN products p ON p.id = si.product_id
        WHERE si.sale_id = $1 AND si.deleted_at IS NULL
        GROUP BY si.product_id, p.name, p.barcode
        ORDER BY p.name`,
    [saleId],
  );
  return new Map(
    rows.map((r) => [
      r.productId,
      {
        productId: r.productId,
        name: r.name,
        barcode: r.barcode,
        sold: new Decimal(r.sold),
        replaced: new Decimal(r.replaced),
        returned: new Decimal(r.returned),
        lineTotal: new Decimal(r.lineTotal),
      },
    ]),
  );
}

async function refundedFor(manager: EntityManager, saleId: string, excludeReturnId?: string) {
  const qb = repo(SaleReturn, manager)
    .createQueryBuilder('r')
    .select('COALESCE(SUM(r.refundAmount), 0)', 'total')
    .where('r.saleId = :saleId', { saleId });
  if (excludeReturnId) qb.andWhere('r.id <> :excludeReturnId', { excludeReturnId });
  const row = await qb.getRawOne<{ total: string }>();
  return new Decimal(row?.total ?? 0);
}

async function refundFields(
  manager: EntityManager,
  branchId: string,
  sale: Sale,
  refund: RefundInput | null | undefined,
  excludeReturnId?: string,
) {
  if (!refund) {
    return { refundAmount: toMoney(0), refundMethod: null, refundAccountSheetId: null, refundDate: null };
  }
  if (!(await accountSheetsRepository.findById(branchId, refund.accountSheetId, manager))) {
    throw AppError.badRequest('The refund account does not exist in this branch');
  }
  const [paid] = (await manager.query(
    `SELECT COALESCE(SUM(amount) FILTER (WHERE approved_at IS NOT NULL), 0)::text AS approved,
            COALESCE(SUM(amount) FILTER (WHERE approved_at IS NULL), 0)::text AS waiting
       FROM sale_payments WHERE sale_id = $1 AND deleted_at IS NULL`,
    [sale.id],
  )) as { approved: string; waiting: string }[];
  const available = new Decimal(paid?.approved ?? 0).minus(
    await refundedFor(manager, sale.id, excludeReturnId),
  );
  if (new Decimal(refund.amount).greaterThan(available)) {
    const waiting = new Decimal(paid?.waiting ?? 0);
    throw AppError.unprocessable(
      waiting.greaterThan(0)
        ? `Approve the payments first. Only ${toMoney(available).toFixed(2)} is approved and can be refunded; ${toMoney(waiting).toFixed(2)} is awaiting approval.`
        : `The refund cannot be more than the ${toMoney(available).toFixed(2)} received`,
      { available: toMoney(available).toFixed(2), awaitingApproval: toMoney(waiting).toFixed(2) },
    );
  }
  return {
    refundAmount: toMoney(refund.amount),
    refundMethod: refund.method,
    refundAccountSheetId: refund.accountSheetId,
    refundDate: refund.date ?? today(),
  };
}

async function audit(
  actor: Actor,
  record: { id: string; branchId: string },
  action: string,
  manager: EntityManager,
  before?: object | null,
  after?: object | null,
) {
  await auditService.record(
    { actor, branchId: record.branchId, action, entity: 'sale_return', entityId: record.id, before, after },
    manager,
  );
}

async function insertReturn(
  manager: EntityManager,
  actor: Actor,
  sale: Sale,
  fields: { date: string; reason: ReturnReason; note: string | null },
  items: { productId: string; qty: Decimal; serials?: string[] }[],
  refund: Awaited<ReturnType<typeof refundFields>>,
) {
  const branch = await repo(Branch, manager).findOneByOrFail({ id: sale.branchId });
  const seq = await nextSequence(manager, sale.branchId, SEQUENCE_KEY);
  const created = await returns.create(
    sale.branchId,
    actor.userId,
    {
      returnSeq: seq,
      returnNo: `${branch.code}-RET-${String(seq).padStart(6, '0')}`,
      saleId: sale.id,
      ...fields,
      ...refund,
      status: 'pending',
    },
    manager,
  );
  const ref = { type: REFERENCE, id: created.id, label: created.returnNo };
  const stockMap = await stockProducts(
    manager,
    sale,
    items.map((i) => i.productId),
    false,
  );
  for (const item of items) {
    const unlabelled = item.qty.minus(item.serials?.length ?? 0);
    if (unlabelled.greaterThan(0)) {
      await returnItems.create(
        sale.branchId,
        actor.userId,
        {
          saleReturnId: created.id,
          productId: item.productId,
          qty: toQuantity(unlabelled),
          disposition: 'pending',
        },
        manager,
      );
    }
    if (!item.serials?.length) continue;
    const pieces = await inventoryItemsService.take(manager, actor, {
      branchId: stockBranchOf(sale),
      serials: item.serials,
      from: ['sold'],
      to: 'returned',
      event: 'returned',
      ref,
      date: fields.date,
      saleId: sale.id,
      productIds: new Set([stockMap.get(item.productId) ?? item.productId]),
    });
    for (const piece of pieces) {
      const line = await returnItems.create(
        sale.branchId,
        actor.userId,
        { saleReturnId: created.id, productId: item.productId, qty: toQuantity(1), disposition: 'pending' },
        manager,
      );
      await inventoryItemsService.linkReturnItem(manager, piece.id, line.id);
    }
  }
  const saved = await getReturn(sale.branchId, created.id, manager);
  await audit(actor, saved, 'create', manager, null, toReturnDto(saved));
  return saved;
}

async function releaseLabels(manager: EntityManager, actor: Actor, record: SaleReturn, itemId: string) {
  await inventoryItemsService.release(manager, actor, {
    where: { saleReturnItemId: itemId },
    from: ['returned'],
    to: 'sold',
    event: 'return_cancelled',
    ref: { type: REFERENCE, id: record.id, label: record.returnNo },
    clear: ['saleReturnItem'],
  });
}

async function markPartlyKept(manager: EntityManager, actor: Actor, saleId: string) {
  const sale = await repo(Sale, manager).findOneBy({ id: saleId });
  if (!sale || sale.deliveryStatus !== 'returned') return;
  const deliveredOn = sale.deliveredOn ?? today();
  await repo(Sale, manager).update(
    { id: saleId },
    { deliveryStatus: 'delivered', deliveredOn, updatedBy: actor.userId },
  );
  await auditService.record(
    {
      actor,
      branchId: sale.branchId,
      action: 'delivery:delivered',
      entity: 'sale',
      entityId: sale.id,
      before: { deliveryStatus: 'returned', deliveredOn: sale.deliveredOn },
      after: { deliveryStatus: 'delivered', deliveredOn },
    },
    manager,
  );
}

async function undoReturnedDelivery(manager: EntityManager, actor: Actor, saleId: string) {
  const sale = await repo(Sale, manager).findOneBy({ id: saleId });
  if (!sale || sale.deliveryStatus !== 'returned') return;
  if ((await repo(SaleReturn, manager).count({ where: { saleId } })) > 0) return;
  const deliveryStatus = sale.deliveredOn ? 'delivered' : 'dispatched';
  await repo(Sale, manager).update({ id: saleId }, { deliveryStatus, updatedBy: actor.userId });
  await auditService.record(
    {
      actor,
      branchId: sale.branchId,
      action: `delivery:${deliveryStatus}`,
      entity: 'sale',
      entityId: sale.id,
      before: { deliveryStatus: 'returned' },
      after: { deliveryStatus },
    },
    manager,
  );
}

async function soldLabelCounts(manager: EntityManager, sale: Sale) {
  const counts = new Map<string, number>();
  const sold = (await inventoryItemsService.itemsOf(manager, { saleId: sale.id })).filter(
    (i) => i.status === 'sold',
  );
  for (const piece of sold) counts.set(piece.productId, (counts.get(piece.productId) ?? 0) + 1);
  return counts;
}

function assertDispatched(sale: Sale) {
  if (
    sale.saleType === 'online' &&
    (sale.deliveryStatus === 'pending' || sale.deliveryStatus === 'cancelled')
  ) {
    throw AppError.conflict(
      'This online order was never dispatched, so nothing can be returned. Cancel the order instead.',
    );
  }
}

function applyFilters(qb: SelectQueryBuilder<SaleReturn>, query: ReturnListQuery) {
  if (query.status) qb.andWhere('sr.status = :status', { status: query.status });
  if (query.stage === 'approve') {
    qb.andWhere(
      `EXISTS (SELECT 1 FROM sale_return_items x WHERE x.sale_return_id = sr.id AND x.deleted_at IS NULL
         AND x.proposed_disposition IS NOT NULL AND x.disposition IN ('pending', 'quarantined'))`,
    );
  }
  if (query.stage === 'inspect') {
    qb.andWhere(
      `EXISTS (SELECT 1 FROM sale_return_items x WHERE x.sale_return_id = sr.id AND x.deleted_at IS NULL
         AND x.proposed_disposition IS NULL AND x.disposition = 'pending')`,
    );
  }
  if (query.reason) qb.andWhere('sr.reason = :reason', { reason: query.reason });
  if (query.saleId) qb.andWhere('sr.saleId = :saleId', { saleId: query.saleId });
  if (query.from) qb.andWhere('sr.date >= :from', { from: query.from });
  if (query.to) qb.andWhere('sr.date <= :to', { to: query.to });
  if (query.disposition || query.productId) {
    qb.andWhere(
      `EXISTS (SELECT 1 FROM sale_return_items x WHERE x.sale_return_id = sr.id AND x.deleted_at IS NULL${
        query.disposition ? ' AND x.disposition = :disposition' : ''
      }${query.productId ? ' AND x.product_id = :productId' : ''})`,
      { disposition: query.disposition, productId: query.productId },
    );
  }
  if (query.search) {
    qb.andWhere(
      '(sr.returnNo ILIKE :term OR sale.invoiceNo ILIKE :term OR patient.name ILIKE :term OR patient.phone ILIKE :term OR patient.phoneNormalized LIKE :phone)',
      { term: `%${escapeLike(query.search)}%`, phone: phoneLike(query.search) },
    );
  }
  return qb;
}

async function applyResolution(
  em: EntityManager,
  actor: Actor,
  record: SaleReturn,
  item: SaleReturnItem,
  disposition: Exclude<ReturnDisposition, 'pending'>,
  note: string | null | undefined,
) {
  const pieces = (await inventoryItemsService.itemsOf(em, { saleReturnItemIds: [item.id] })).filter((p) =>
    ['returned', 'quarantined', 'at_lab'].includes(p.status),
  );
  const pieceRef = { type: REFERENCE, id: record.id, label: record.returnNo };
  const owner = await repo(Sale, em).findOneByOrFail({ id: record.saleId });
  const stockBranch = stockBranchOf(owner);
  const stockMap = await stockProducts(em, owner, [item.productId], false);
  if (pieces.length > 0) {
    await inventoryItemsService.setStatus(em, actor, {
      ids: pieces.map((p) => p.id),
      to: PIECE_STATUS[disposition],
      event: PIECE_EVENT[disposition],
      ref: pieceRef,
      note: note ?? null,
    });
    if (disposition === 'restocked') {
      await stockLedger.apply(
        em,
        {
          branchId: stockBranch,
          referenceType: REFERENCE,
          referenceId: record.id,
          actorId: actor.userId,
        },
        inventoryItemsService.movements(pieces, 1, {
          type: 'sale_return',
          date: today(),
          note: `${record.returnNo} restocked`,
        }),
      );
    }
  } else if (disposition === 'restocked') {
    await stockLedger.apply(
      em,
      { branchId: stockBranch, referenceType: REFERENCE, referenceId: record.id, actorId: actor.userId },
      [
        {
          productId: stockMap.get(item.productId) ?? item.productId,
          type: 'sale_return',
          qty: item.qty,
          restoreFrom: await restoreSources(em, record.saleId),
          date: today(),
          note: `${record.returnNo} restocked`,
        },
      ],
    );
  }
  await repo(SaleReturnItem, em).update(
    { id: item.id },
    {
      disposition: disposition,
      resolvedAt: new Date(),
      resolvedBy: actor.userId,
      resolutionNote: note ?? null,
      ...(disposition === 'lab' ? { labSentAt: new Date(), labSentBy: actor.userId } : {}),
      updatedBy: actor.userId,
    },
  );
  const open = (record.items ?? []).filter(
    (i) => i.id !== item.id && OPEN_DISPOSITIONS.includes(i.disposition),
  );
  if (open.length === 0 && !OPEN_DISPOSITIONS.includes(disposition)) {
    await repo(SaleReturn, em).update({ id: record.id }, { status: 'completed', updatedBy: actor.userId });
  }
}

export const returnsService = {
  async list(branchId: string | null, query: ReturnListQuery) {
    const { items, meta } = await paginate(
      applyFilters(detailed(branchId), query),
      { ...query, search: undefined },
      { sortMap: { date: 'sr.date', createdAt: 'sr.createdAt', returnSeq: 'sr.returnSeq' } },
    );
    const pieces = await inventoryItemsService.itemsOf(repo(SaleReturn).manager, {
      saleReturnItemIds: items.flatMap((r) => (r.items ?? []).map((i) => i.id)),
    });
    const serialOf = new Map(pieces.map((p) => [p.saleReturnItemId, p.serial]));
    const summaries = await saleSummaries(items.map((r) => r.saleId));
    return {
      items: items.map((record) => {
        const dto = toReturnDto(record);
        const summary = summaries.get(record.saleId);
        return {
          ...dto,
          sale: dto.sale && summary ? { ...dto.sale, summary } : dto.sale,
          items: dto.items.map((i) => ({ ...i, serial: serialOf.get(i.id) ?? null })),
        };
      }),
      meta,
    };
  },

  async get(branchId: string | null, id: string) {
    const record = await getReturn(branchId, id);
    const manager = repo(SaleReturn).manager;
    const stockBranch = await stockBranchOfSale(manager, record.saleId, record.branchId);
    const sold = await stockLedger.batchesFor(manager, stockBranch, [
      { referenceType: SALE_REFERENCE, referenceIds: [record.saleId] },
    ]);
    const restocked = await stockLedger.batchesFor(manager, stockBranch, [
      { referenceType: REFERENCE, referenceIds: [record.id] },
    ]);
    const pieces = await inventoryItemsService.itemsOf(manager, {
      saleReturnItemIds: (record.items ?? []).map((i) => i.id),
    });
    const dto = toReturnDto(record);
    return {
      ...dto,
      items: dto.items.map((i) => ({
        ...i,
        serial: pieces.find((p) => p.saleReturnItemId === i.id)?.serial ?? null,
      })),
      soldBatches: sold.map((b) => ({ ...b, qty: toQuantity(b.qty.negated()) })),
      restockedBatches: restocked.map((b) => ({ ...b, qty: toQuantity(b.qty) })),
    };
  },

  async returnable(branchId: string, saleId: string) {
    const manager = repo(Sale).manager;
    const sale = await repo(Sale).findOneBy({ id: saleId, branchId });
    if (!sale) throw AppError.notFound('Sale');
    assertDispatched(sale);
    const lines = await saleLines(manager, saleId);
    const sold = (await inventoryItemsService.itemsOf(manager, { saleId })).filter(
      (i) => i.status === 'sold',
    );
    const stockMap = await stockProducts(manager, sale, [...lines.keys()], false);
    const stockTracked = await inventoryItemsService.trackedProducts(manager, stockBranchOf(sale), [
      ...new Set(stockMap.values()),
    ]);
    const tracked = new Set([...lines.keys()].filter((id) => stockTracked.has(stockMap.get(id) ?? id)));
    const stockIdOf = (id: string) => stockMap.get(id) ?? id;
    const subtotal = new Decimal(sale.subtotal);
    const kept = subtotal.gt(0)
      ? new Decimal(sale.total).minus(sale.deliveryCharge).div(subtotal)
      : new Decimal(1);
    return {
      saleId,
      invoiceNo: sale.invoiceNo,
      discountPercent: new Decimal(sale.discountPercent).toFixed(2),
      received: toMoney(sale.received),
      refunded: toMoney(await refundedFor(manager, saleId)),
      items: [...lines.values()].map((l) => ({
        productId: l.productId,
        product: { id: l.productId, name: l.name ?? '', barcode: l.barcode },
        sold: toQuantity(l.sold),
        replaced: toQuantity(l.replaced),
        returned: toQuantity(l.returned),
        returnable: toQuantity(Decimal.max(returnableOf(l), 0)),
        unlabelled: toQuantity(
          tracked.has(l.productId)
            ? Decimal.max(
                returnableOf(l).minus(sold.filter((i) => i.productId === stockIdOf(l.productId)).length),
                0,
              )
            : Decimal.max(returnableOf(l), 0),
        ),
        unitPrice: toMoney(l.sold.gt(0) ? l.lineTotal.div(l.sold).times(kept) : 0),
        trackSerials: tracked.has(l.productId),
        serials: sold.filter((i) => i.productId === stockIdOf(l.productId)).map((i) => i.serial),
      })),
    };
  },

  async create(
    actor: Actor,
    branchId: string,
    input: Omit<CreateReturnInput, 'reason'> & { reason: ReturnReason },
    manager?: EntityManager,
  ) {
    return withTransaction(async (em) => {
      const sale = await lockSale(em, branchId, input.saleId);
      assertDispatched(sale);
      const lines = await saleLines(em, sale.id);
      const problems = input.items.flatMap((item) => {
        const line = lines.get(item.productId);
        const returnable = line ? returnableOf(line) : new Decimal(0);
        return new Decimal(item.qty).greaterThan(returnable)
          ? [
              {
                productId: item.productId,
                productName: line?.name ?? null,
                returnable: toQuantity(Decimal.max(returnable, 0)).toFixed(3),
                requested: toQuantity(item.qty).toFixed(3),
              },
            ]
          : [];
      });
      if (problems.length) {
        throw AppError.unprocessable('More was returned than the sale still holds', { items: problems });
      }
      const stockMap = await stockProducts(
        em,
        sale,
        input.items.map((i) => i.productId),
        false,
      );
      const stockTracked = await inventoryItemsService.trackedProducts(em, stockBranchOf(sale), [
        ...new Set(stockMap.values()),
      ]);
      const tracked = new Set(
        input.items.map((i) => i.productId).filter((id) => stockTracked.has(stockMap.get(id) ?? id)),
      );
      const soldLabels = await soldLabelCounts(em, sale);
      const unscanned = input.items.filter((i) => {
        if (!tracked.has(i.productId)) return false;
        const scanned = i.serials?.length ?? 0;
        const line = lines.get(i.productId);
        const withoutLabel = line
          ? Decimal.max(
              returnableOf(line).minus(soldLabels.get(stockMap.get(i.productId) ?? i.productId) ?? 0),
              0,
            )
          : new Decimal(0);
        return (
          new Decimal(i.qty).lessThan(scanned) || new Decimal(i.qty).minus(scanned).greaterThan(withoutLabel)
        );
      });
      if (unscanned.length > 0) {
        throw AppError.unprocessable('Scan or pick the label of every returned piece', {
          items: unscanned.map((i) => ({
            productId: i.productId,
            productName: lines.get(i.productId)?.name ?? null,
            required: toQuantity(i.qty).toFixed(0),
            scanned: String(i.serials?.length ?? 0),
          })),
        });
      }
      const loose = input.items.filter((i) => !tracked.has(i.productId) && i.serials?.length);
      if (loose.length > 0) {
        throw AppError.badRequest(
          `${lines.get(loose[0]!.productId)?.name ?? 'This product'} is not tracked by label`,
        );
      }
      const refund = await refundFields(em, branchId, sale, input.refund);
      const saved = await insertReturn(
        em,
        actor,
        sale,
        { date: input.date ?? today(), reason: input.reason, note: input.note ?? null },
        input.items.map((i) => ({ productId: i.productId, qty: new Decimal(i.qty), serials: i.serials })),
        refund,
      );
      return toReturnDto(saved);
    }, manager);
  },

  async createForReturnedDelivery(manager: EntityManager, actor: Actor, sale: Sale) {
    const lines = await saleLines(manager, sale.id);
    const sold = (await inventoryItemsService.itemsOf(manager, { saleId: sale.id })).filter(
      (i) => i.status === 'sold',
    );
    const stockMap = await stockProducts(manager, sale, [...lines.keys()], false);
    const remaining = [...lines.values()]
      .map((l) => {
        const stockId = stockMap.get(l.productId) ?? l.productId;
        const serials = sold.filter((i) => i.productId === stockId).map((i) => i.serial);
        return {
          productId: l.productId,
          qty: returnableOf(l),
          serials: serials.length ? serials : undefined,
        };
      })
      .filter((l) => l.qty.greaterThan(0));
    if (remaining.length === 0) return null;
    return insertReturn(
      manager,
      actor,
      sale,
      { date: today(), reason: 'customer_refused', note: `Delivery of ${sale.invoiceNo} came back` },
      remaining,
      await refundFields(manager, sale.branchId, sale, null),
    );
  },

  async refundCancelledOrder(manager: EntityManager, actor: Actor, sale: Sale, refund: RefundInput) {
    const created = await insertReturn(
      manager,
      actor,
      sale,
      {
        date: refund.date ?? today(),
        reason: 'customer_refused',
        note: `Order ${sale.invoiceNo} cancelled before dispatch`,
      },
      [],
      await refundFields(manager, sale.branchId, sale, refund),
    );
    await repo(SaleReturn, manager).update({ id: created.id }, { status: 'completed' });
    return created;
  },

  async removeNotReceived(actor: Actor, branchId: string, id: string, itemId: string) {
    return withTransaction(async (em) => {
      const record = await getReturn(branchId, id, em);
      if (record.branchId !== branchId)
        throw AppError.forbidden('Only the branch that sold it changes a return');
      const item = record.items?.find((i) => i.id === itemId);
      if (!item) throw AppError.notFound('Return item');
      if (item.disposition !== 'pending') {
        throw AppError.conflict('This item has already been inspected, so it did come back');
      }
      if ((await replacementsService.countFor(em, record.id)) > 0) {
        throw AppError.conflict('Delete the replacement of this return first');
      }
      await releaseLabels(em, actor, record, item.id);
      await returnItems.softDelete(item, actor.userId, em);
      const rest = (record.items ?? []).filter((i) => i.id !== item.id);
      const removedItem = { itemId, productId: item.productId, qty: toQuantity(item.qty) };
      if (rest.length === 0) {
        await returns.softDelete(record, actor.userId, em);
        await audit(actor, record, 'item:not_received', em, removedItem, { returnDeleted: true });
        await undoReturnedDelivery(em, actor, record.saleId);
        return null;
      }
      if (rest.every((i) => !OPEN_DISPOSITIONS.includes(i.disposition))) {
        await repo(SaleReturn, em).update(
          { id: record.id },
          { status: 'completed', updatedBy: actor.userId },
        );
      }
      await markPartlyKept(em, actor, record.saleId);
      const saved = await getReturn(branchId, id, em);
      await audit(actor, saved, 'item:not_received', em, removedItem, null);
      return toReturnDto(saved);
    });
  },

  async hasReturns(manager: EntityManager, saleId: string) {
    return (await repo(SaleReturn, manager).count({ where: { saleId } })) > 0;
  },

  async resolveItem(actor: Actor, branchId: string, id: string, itemId: string, input: ResolveItemInput) {
    return withTransaction(async (em) => {
      const record = await getReturn(branchId, id, em);
      const item = record.items?.find((i) => i.id === itemId);
      if (!item) throw AppError.notFound('Return item');
      if (item.disposition === 'lab') {
        throw AppError.conflict('This item is at the lab; the lab decides what happens to it');
      }
      if (item.disposition !== 'pending' && item.disposition !== 'quarantined') {
        throw AppError.conflict('This item has already been inspected');
      }
      if (item.disposition === 'quarantined' && input.disposition === 'quarantined') {
        throw AppError.conflict('This item is already in quarantine');
      }
      const online = record.sale?.saleType === 'online';
      const sellerAdmin = actor.role === 'branch_admin' && record.branchId === branchId;
      if (online && !actor.isSuperAdmin && !sellerAdmin) {
        await repo(SaleReturnItem, em).update(
          { id: item.id },
          {
            proposedDisposition: input.disposition,
            proposedBy: actor.userId,
            proposedAt: new Date(),
            proposalNote: input.note ?? null,
            updatedBy: actor.userId,
          },
        );
        const proposed = await getReturn(branchId, id, em);
        await audit(actor, proposed, `item:propose:${input.disposition}`, em, null, {
          itemId,
          disposition: input.disposition,
        });
        return toReturnDto(proposed);
      }
      await applyResolution(em, actor, record, item, input.disposition, input.note);
      const saved = await getReturn(branchId, id, em);
      await audit(
        actor,
        saved,
        `item:${input.disposition}`,
        em,
        { itemId, disposition: item.disposition },
        {
          itemId,
          disposition: input.disposition,
        },
      );
      return toReturnDto(saved);
    });
  },

  async decideProposal(
    actor: Actor,
    branchId: string | null,
    id: string,
    itemId: string,
    approve: boolean,
    note: string | null | undefined,
  ) {
    return withTransaction(async (em) => {
      const record = await getReturn(branchId, id, em);
      if (!actor.isSuperAdmin && (record.branchId !== branchId || actor.role !== 'branch_admin')) {
        throw AppError.forbidden('Only the admin of the branch that made the sale approves this return');
      }
      const item = record.items?.find((i) => i.id === itemId);
      if (!item) throw AppError.notFound('Return item');
      if (!item.proposedDisposition || item.proposedDisposition === 'pending') {
        throw AppError.conflict('Nothing is waiting for approval on this item');
      }
      if (item.disposition !== 'pending' && item.disposition !== 'quarantined') {
        throw AppError.conflict('This item has already been inspected');
      }
      const proposed = item.proposedDisposition;
      if (approve) {
        await applyResolution(
          em,
          actor,
          record,
          item,
          proposed,
          [item.proposalNote, note].filter(Boolean).join(' · ') || null,
        );
      }
      await repo(SaleReturnItem, em).update(
        { id: item.id },
        {
          ...(approve ? {} : { proposedDisposition: null, proposedBy: null, proposedAt: null }),
          proposalNote: approve ? item.proposalNote : note ? `Rejected: ${note}` : item.proposalNote,
          updatedBy: actor.userId,
        },
      );
      const saved = await getReturn(branchId, id, em);
      await audit(actor, saved, approve ? `item:approve:${proposed}` : 'item:reject', em, null, {
        itemId,
        disposition: proposed,
        note: note ?? null,
      });
      return toReturnDto(saved);
    });
  },

  async labList(query: LabReturnsQuery) {
    const rows = (await AppDataSource.query(
      `SELECT i.id, r.id AS "returnId", r.return_no AS "returnNo", r.date::text AS "returnDate", r.reason::text AS reason,
              s.invoice_no AS "invoiceNo", b.code AS "branchCode", b.name AS "branchName", p.name AS product,
              i.qty::text AS qty, pt.name AS customer, i.disposition::text AS disposition,
              i.resolution_note AS note, i.lab_sent_at AS "sentAt", i.resolved_at AS "decidedAt",
              NULLIF(TRIM(CONCAT(st.first_name, ' ', st.last_name)), '') AS "sentBy",
              COALESCE((SELECT array_agg(it.serial ORDER BY it.serial) FROM inventory_items it
                         WHERE it.sale_return_item_id = i.id AND it.deleted_at IS NULL), '{}') AS serials
         FROM sale_return_items i
         JOIN sale_returns r ON r.id = i.sale_return_id AND r.deleted_at IS NULL
         JOIN sales s ON s.id = r.sale_id
         JOIN branches b ON b.id = r.branch_id
         JOIN products p ON p.id = i.product_id
         LEFT JOIN patients pt ON pt.id = s.patient_id
         LEFT JOIN staff_profiles st ON st.id = i.lab_sent_by
        WHERE i.deleted_at IS NULL AND i.lab_sent_at IS NOT NULL
          AND ${query.status === 'waiting' ? WAITING : DONE}
        ORDER BY ${query.status === 'waiting' ? 'i.lab_sent_at ASC' : 'i.resolved_at DESC'}
        LIMIT 500`,
    )) as (Record<string, unknown> & {
      branchCode: string;
      branchName: string;
      qty: string;
      disposition: string;
      sentAt: Date;
      decidedAt: Date | null;
    })[];
    return rows.map(({ branchCode, branchName, sentAt, decidedAt, qty, ...rest }) => ({
      ...rest,
      qty: toQuantity(qty),
      branch: { code: branchCode, name: branchName },
      sentAt: new Date(sentAt).toISOString(),
      decidedAt: rest.disposition === 'lab' || !decidedAt ? null : new Date(decidedAt).toISOString(),
    }));
  },

  async labDecide(actor: Actor, itemId: string, input: LabDecision) {
    return withTransaction(async (em) => {
      const item = await repo(SaleReturnItem, em).findOneBy({ id: itemId });
      if (!item) throw AppError.notFound('Return item');
      if (item.disposition !== 'lab') throw AppError.conflict('This item is not waiting at the lab');
      const record = await getReturn(null, item.saleReturnId, em);
      const current = record.items?.find((i) => i.id === itemId) ?? item;
      const note = [current.resolutionNote, input.note ? `Lab: ${input.note}` : null]
        .filter(Boolean)
        .join(' · ');
      await applyResolution(em, actor, record, current, input.outcome, note || null);
      const saved = await getReturn(null, record.id, em);
      await audit(
        actor,
        saved,
        `item:lab:${input.outcome}`,
        em,
        { itemId, disposition: 'lab' },
        { itemId, disposition: input.outcome },
      );
      return toReturnDto(saved);
    });
  },

  async setRefund(actor: Actor, branchId: string, id: string, refund: RefundInput | null) {
    return withTransaction(async (em) => {
      const record = await getReturn(branchId, id, em);
      const sale = await lockSale(em, branchId, record.saleId);
      const before = toReturnDto(record);
      const fields = await refundFields(em, branchId, sale, refund, record.id);
      await repo(SaleReturn, em).update({ id: record.id }, { ...fields, updatedBy: actor.userId });
      const saved = await getReturn(branchId, id, em);
      await audit(actor, saved, 'refund', em, before, toReturnDto(saved));
      return toReturnDto(saved);
    });
  },

  async remove(actor: Actor, branchId: string, id: string) {
    await withTransaction(async (em) => {
      const record = await getReturn(branchId, id, em);
      if (record.branchId !== branchId)
        throw AppError.forbidden('Only the branch that sold it deletes a return');
      if ((record.items ?? []).some((i) => i.disposition !== 'pending')) {
        throw AppError.conflict('A return cannot be deleted after its items have been inspected');
      }
      if ((await replacementsService.countFor(em, record.id)) > 0) {
        throw AppError.conflict(
          'Delete its replacement first; a return with a replacement cannot be deleted',
        );
      }
      const before = toReturnDto(record);
      for (const item of record.items ?? []) await releaseLabels(em, actor, record, item.id);
      for (const item of record.items ?? []) await returnItems.softDelete(item, actor.userId, em);
      await returns.softDelete(record, actor.userId, em);
      await audit(actor, record, 'delete', em, before);
      await undoReturnedDelivery(em, actor, record.saleId);
    });
  },
};
