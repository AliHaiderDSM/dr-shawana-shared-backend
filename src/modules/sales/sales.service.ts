import { region } from '../../config/region';
import { branchFolder } from '../../lib/branch-folder';
import { saleReplacements, saleSummaries } from '../returns/sale-links';
import { In, type EntityManager, type SelectQueryBuilder } from 'typeorm';
import { branchScopedRepository } from '../../database/branch-scoped.repository';
import { repo, withTransaction } from '../../database/transaction';
import { AppDataSource } from '../../database/data-source';
import { Decimal, toMoney, toQuantity, type DecimalInput } from '../../database/transformers';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { uploadMany, withUploads, type UploadedFile } from '../../lib/file-uploads';
import { withoutInternals } from '../../lib/http';
import { applyListQuery, escapeLike, pageMeta } from '../../lib/pagination';
import { BUCKETS, createSignedUrl, publicUrl } from '../../lib/storage';
import { CLINIC_TIME_ZONE, today } from '../../lib/validation';
import { accountSheetsRepository } from '../accounts/accounts.repository';
import { auditService } from '../audit/audit.service';
import { doctorsService } from '../doctors/doctors.service';
import { MIN_SHELF_DAYS } from '../inventory/shelf-life';
import { Branch } from '../branches/branch.entity';
import { BundleItem } from '../bundles/bundle-item.entity';
import { Bundle } from '../bundles/bundle.entity';
import {
  inventoryItemsService,
  normalizeSerials,
  type TakenItem,
} from '../inventory/inventory-items.service';
import { stockLedger } from '../inventory/stock-ledger';
import { StockMovement } from '../inventory/stock-movement.entity';
import { patientsService } from '../patients/patients.service';
import { returnsService } from '../returns/returns.service';
import { Product } from '../products/product.entity';
import { discountRequestsService } from '../discount-requests/discount-requests.service';
import { nextGlobalSequence, nextSequence } from '../sequences/sequences';
import { SaleItem } from './sale-item.entity';
import { SalePaymentProof } from './sale-payment-proof.entity';
import { SalePayment } from './sale-payment.entity';
import { lineDiscount, lineTotal, saleTotals } from './sale-totals';
import { Sale } from './sale.entity';
import {
  dispatchDepartment,
  isDispatchBranch,
  mapQuantities,
  stockBranchOf,
  stockProducts,
} from './fulfilment';
import {
  type CancelOrderInput,
  type CreateSaleInput,
  type DeliveriesQuery,
  type DispatchInput,
  type SaleItemInput,
  type SaleListQuery,
  type SalePaymentInput,
  type UpdateSaleInput,
  type UpdateSalePaymentInput,
} from './sales.schemas';
import { phoneLike } from '../patients/phone';
import { productFamily } from '../products/product-family';

const sales = branchScopedRepository(Sale, 'sale');
const saleItems = branchScopedRepository(SaleItem, 'si');
const salePayments = branchScopedRepository(SalePayment, 'sp');
const paymentProofs = branchScopedRepository(SalePaymentProof, 'proof');

const OWN_ONLY_ROLES = new Set(['front_desk', 'team_manager', 'sales']);
const REFERENCE = 'sale';

interface Line {
  productId: string;
  bundleId: string | null;
  qty: Decimal;
  unitPrice: Decimal;
  discountPercent: string;
}

const CASH_CLEARED = {
  senderBank: null,
  senderAccountTitle: null,
  senderAccountNo: null,
};

const MAX_PROOFS = 5;

function proofIndexesOf(input: SalePaymentInput) {
  return [
    ...new Set([
      ...(input.proofIndexes ?? []),
      ...(input.proofIndex === undefined ? [] : [input.proofIndex]),
    ]),
  ];
}

const liveProofs = (p: SalePayment) =>
  (p.proofs ?? []).filter((f) => !f.deletedAt).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

export function toSalePaymentDto(p: SalePayment) {
  return {
    id: p.id,
    saleId: p.saleId,
    method: p.method,
    amount: p.amount,
    date: p.date,
    accountSheetId: p.accountSheetId,
    accountSheet: p.accountSheet
      ? {
          id: p.accountSheet.id,
          accountName: p.accountSheet.accountName,
          accountCode: p.accountSheet.accountCode,
        }
      : null,
    senderBank: p.senderBank,
    senderAccountTitle: p.senderAccountTitle,
    senderAccountNo: p.senderAccountNo,
    hasProof: liveProofs(p).length > 0,
    proofOriginalName: liveProofs(p)[0]?.originalName ?? null,
    proofs: liveProofs(p).map((f) => ({
      id: f.id,
      originalName: f.originalName,
      contentType: f.contentType,
    })),
    approvedAt: p.approvedAt,
    approvedBy: p.approvedBy,
    approvedByName: p.approverName ?? null,
    createdBy: p.createdBy,
    createdAt: p.createdAt,
  };
}

function toSaleDto(sale: Sale) {
  const {
    patient,
    doctor,
    items,
    payments,
    branch: _branch,
    doctorRecorded: _recorded,
    ...rest
  } = withoutInternals(sale);
  const livePayments = (payments ?? []).filter((p) => !p.deletedAt);
  return {
    ...rest,
    patient: patient
      ? { id: patient.id, patientNo: patient.patientNo, name: patient.name, phone: patient.phone }
      : null,
    doctor: doctor ? { id: doctor.id, name: doctor.displayName } : null,
    paymentMethods: [...new Set(livePayments.map((p) => p.method))],
    items: (items ?? [])
      .filter((i) => !i.deletedAt)
      .map((i) => ({
        id: i.id,
        productId: i.productId,
        product: i.product ? { id: i.product.id, name: i.product.name } : null,
        bundleId: i.bundleId,
        bundle: i.bundle ? { id: i.bundle.id, name: i.bundle.name } : null,
        qty: i.qty,
        unitPrice: i.unitPrice,
        discountPercent: i.discountPercent,
        discountAmount: i.discountAmount,
        lineTotal: i.lineTotal,
      })),
    payments: livePayments.map(toSalePaymentDto),
  };
}

async function gdnOf(sale: Sale) {
  const [row] = (await AppDataSource.query(
    `SELECT TRIM(CONCAT(st.first_name, ' ', st.last_name)) AS "dispatchedBy",
            f.name AS "fromName", f.code AS "fromCode", b.name AS "bookedName", b.code AS "bookedCode",
            p.name AS "customerName", p.phone, p.city, p.address
       FROM sales s
       JOIN branches b ON b.id = s.branch_id
       LEFT JOIN branches f ON f.id = COALESCE(s.fulfillment_branch_id, s.branch_id)
       LEFT JOIN staff_profiles st ON st.id = s.dispatched_by
       LEFT JOIN patients p ON p.id = s.patient_id
      WHERE s.id = $1`,
    [sale.id],
  )) as Record<string, string | null>[];
  return {
    gdnNo: sale.gdnNo as string,
    dispatchedOn: sale.dispatchedOn ?? (sale.saleType === 'office' ? sale.date : null),
    dispatchedBy: row?.dispatchedBy || null,
    from: row?.fromName ? { name: row.fromName, code: row.fromCode as string } : null,
    bookedAt: row?.bookedName ? { name: row.bookedName, code: row.bookedCode as string } : null,
    customer: row?.customerName
      ? {
          name: row.customerName,
          phone: row.phone as string,
          city: row.city as string,
          address: row.address ?? null,
        }
      : null,
  };
}

function withDetails(qb: SelectQueryBuilder<Sale>) {
  return qb
    .leftJoinAndSelect('sale.patient', 'patient')
    .leftJoinAndSelect('sale.doctor', 'doctor')
    .leftJoinAndSelect('sale.items', 'item', 'item.deletedAt IS NULL')
    .leftJoinAndSelect('item.product', 'product')
    .leftJoinAndSelect('item.bundle', 'bundle')
    .leftJoinAndSelect('sale.payments', 'payment', 'payment.deletedAt IS NULL')
    .leftJoinAndSelect('payment.accountSheet', 'sheet')
    .leftJoinAndSelect('payment.proofs', 'proof', 'proof.deletedAt IS NULL');
}

function detailed(branchId: string, manager?: EntityManager) {
  return withDetails(sales.query(branchId, manager));
}

async function attachApproverNames(sale: Sale, manager?: EntityManager) {
  const ids = [
    ...new Set((sale.payments ?? []).map((p) => p.approvedBy).filter((x): x is string => Boolean(x))),
  ];
  if (ids.length === 0) return sale;
  const staff = (await (manager ?? AppDataSource.manager).query(
    `SELECT id, TRIM(CONCAT(first_name, ' ', last_name)) AS name FROM staff_profiles WHERE id = ANY($1::uuid[])`,
    [ids],
  )) as { id: string; name: string }[];
  const byId = new Map(staff.map((s) => [s.id, s.name]));
  for (const payment of sale.payments ?? []) {
    payment.approverName = payment.approvedBy ? (byId.get(payment.approvedBy) ?? null) : null;
  }
  return sale;
}

async function getOrder(branchId: string, id: string, manager?: EntityManager) {
  const sale = await withDetails(repo(Sale, manager).createQueryBuilder('sale'))
    .where('sale.id = :id', { id })
    .andWhere('(sale.branchId = :branchId OR sale.fulfillmentBranchId = :branchId)', { branchId })
    .getOne();
  if (!sale) throw AppError.notFound('Sale');
  return attachApproverNames(sale, manager);
}

async function getSale(branchId: string, id: string, manager?: EntityManager) {
  const sale = await detailed(branchId, manager).andWhere('sale.id = :id', { id }).getOne();
  if (!sale) throw AppError.notFound('Sale');
  return attachApproverNames(sale, manager);
}

function assertCanChange(actor: Actor, sale: Sale) {
  const otherBranchSale = Boolean(actor.canBookAllBranches) && sale.branchId !== actor.branchId;
  if (OWN_ONLY_ROLES.has(actor.role) && !otherBranchSale && sale.createdBy !== actor.userId) {
    throw AppError.forbidden('You can only change sales you created');
  }
}

async function resolveLines(
  branchId: string,
  inputs: SaleItemInput[],
  manager: EntityManager,
  stockBranchId: string = branchId,
): Promise<Line[]> {
  const productIds = inputs.map((i) => i.productId).filter((id): id is string => Boolean(id));
  const bundleIds = inputs.map((i) => i.bundleId).filter((id): id is string => Boolean(id));
  const products = productIds.length
    ? await repo(Product, manager).findBy(
        productIds.flatMap((id) => [
          { id, branchId },
          ...(stockBranchId !== branchId ? [{ id, branchId: stockBranchId }] : []),
        ]),
      )
    : [];
  const bundles = bundleIds.length
    ? await repo(Bundle, manager).findBy(bundleIds.map((id) => ({ id, branchId })))
    : [];
  const bundleItems = bundleIds.length
    ? await repo(BundleItem, manager).find({ where: bundleIds.map((bundleId) => ({ bundleId })) })
    : [];

  const lines: Line[] = [];
  inputs.forEach((input, index) => {
    const qty = new Decimal(input.qty);
    const discountPercent = new Decimal(input.discountPercent ?? 0).toFixed(2);
    if (input.productId) {
      const product = products.find((p) => p.id === input.productId);
      if (!product) throw AppError.badRequest(`Item ${index + 1}: the product was not found in this branch`);
      if (product.status !== 'active')
        throw AppError.badRequest(`Item ${index + 1}: "${product.name}" is not active`);
      lines.push({
        productId: product.id,
        bundleId: null,
        qty,
        unitPrice: toMoney(product.salePrice),
        discountPercent,
      });
      return;
    }
    const bundle = bundles.find((b) => b.id === input.bundleId);
    if (!bundle) throw AppError.badRequest(`Item ${index + 1}: the bundle was not found in this branch`);
    const parts = bundleItems.filter((b) => b.bundleId === bundle.id);
    if (parts.length === 0)
      throw AppError.badRequest(`Item ${index + 1}: the bundle "${bundle.name}" has no products`);
    for (const part of parts) {
      lines.push({
        productId: part.productId,
        bundleId: bundle.id,
        qty: qty.times(part.qty),
        unitPrice: toMoney(part.price),
        discountPercent,
      });
    }
  });
  return lines;
}

async function assertAccountSheet(
  branchId: string,
  id: string,
  manager: EntityManager,
  method?: 'cash' | 'online',
) {
  const sheet = await accountSheetsRepository.findById(branchId, id, manager);
  if (!sheet) throw AppError.badRequest('The selected receiving account was not found in this branch');
  if (method === 'cash' && sheet.type !== 'cash')
    throw AppError.badRequest('A cash payment goes to a cash account. Choose a cash account sheet.');
  if (method === 'online' && sheet.type !== 'bank')
    throw AppError.badRequest('An online payment goes to a bank account. Choose a bank account sheet.');
}

function assertProofIndexes(inputs: SalePaymentInput[], proofCount: number) {
  inputs.forEach((p, i) => {
    const indexes = proofIndexesOf(p);
    if (indexes.length === 0) return;
    if (p.method !== 'online')
      throw AppError.badRequest(`Payment ${i + 1}: only online payments take a screenshot`);
    if (indexes.length > MAX_PROOFS)
      throw AppError.badRequest(`Payment ${i + 1}: attach at most ${MAX_PROOFS} screenshots`);
    const missing = indexes.find((index) => index >= proofCount);
    if (missing !== undefined)
      throw AppError.badRequest(`Payment ${i + 1}: screenshot ${missing} was not uploaded`);
  });
}

async function saveProofs(
  manager: EntityManager,
  actor: Actor,
  payment: Pick<SalePayment, 'id' | 'branchId'>,
  files: UploadedFile[],
) {
  for (const file of files) {
    await paymentProofs.create(
      payment.branchId,
      actor.userId,
      {
        paymentId: payment.id,
        filePath: file.path,
        originalName: file.originalName,
        contentType: file.contentType,
        sizeBytes: file.sizeBytes,
      },
      manager,
    );
  }
}

async function dropProofs(manager: EntityManager, actor: Actor, branchId: string, paymentId: string) {
  const proofs = await paymentProofs
    .query(branchId, manager)
    .andWhere('proof.paymentId = :paymentId', { paymentId })
    .getMany();
  for (const proof of proofs) await paymentProofs.softDelete(proof, actor.userId, manager);
}

const uploadProofs = async (branchId: string, files: Express.Multer.File[]) =>
  uploadMany(BUCKETS.paymentProofs, `${await branchFolder(branchId)}/sales`, files);

const approvesItself = (saleType: Sale['saleType']) => saleType === 'office' || region.directOnlineSales;

async function insertPayment(
  manager: EntityManager,
  actor: Actor,
  sale: Pick<Sale, 'id' | 'branchId' | 'date' | 'saleType'>,
  input: Omit<SalePaymentInput, 'proofIndex' | 'proofIndexes'>,
  proofs: UploadedFile[],
) {
  const approval = approvesItself(sale.saleType) ? { approvedAt: new Date(), approvedBy: actor.userId } : {};
  await assertAccountSheet(sale.branchId, input.accountSheetId, manager, input.method);
  const details =
    input.method === 'cash'
      ? CASH_CLEARED
      : {
          senderBank: input.senderBank ?? null,
          senderAccountTitle: input.senderAccountTitle ?? null,
          senderAccountNo: input.senderAccountNo ?? null,
        };
  const payment = await salePayments.create(
    sale.branchId,
    actor.userId,
    {
      saleId: sale.id,
      method: input.method,
      amount: input.amount as never,
      date: input.date ?? sale.date,
      accountSheetId: input.accountSheetId,
      ...details,
      ...approval,
    } as Partial<SalePayment>,
    manager,
  );
  if (input.method === 'online') await saveProofs(manager, actor, payment, proofs);
  return payment;
}

async function insertItems(manager: EntityManager, actor: Actor, sale: Sale, lines: Line[]) {
  for (const line of lines) {
    await saleItems.create(
      sale.branchId,
      actor.userId,
      {
        saleId: sale.id,
        productId: line.productId,
        bundleId: line.bundleId,
        qty: line.qty,
        unitPrice: line.unitPrice,
        discountPercent: line.discountPercent,
        discountAmount: lineDiscount(line),
        lineTotal: lineTotal(line),
      },
      manager,
    );
  }
}

function soldByProduct(lines: { productId: string; qty: DecimalInput }[]) {
  const sold = new Map<string, Decimal>();
  for (const l of lines) sold.set(l.productId, (sold.get(l.productId) ?? new Decimal(0)).plus(l.qty));
  return sold;
}

async function netStock(manager: EntityManager, sale: Sale) {
  const movements = await manager.getRepository(StockMovement).find({
    where: { branchId: stockBranchOf(sale), referenceType: REFERENCE, referenceId: sale.id },
  });
  const net = new Map<string, Decimal>();
  for (const m of movements) net.set(m.productId, (net.get(m.productId) ?? new Decimal(0)).plus(m.qty));
  return net;
}

async function takeForSale(
  manager: EntityManager,
  actor: Actor,
  sale: Sale,
  serials: string[],
  tracked: Set<string>,
  date: string = sale.date,
) {
  if (serials.length === 0) return [];
  return inventoryItemsService.take(manager, actor, {
    branchId: stockBranchOf(sale),
    serials,
    from: ['in_stock'],
    to: 'sold',
    event: 'sold',
    ref: { type: REFERENCE, id: sale.id, label: sale.invoiceNo },
    date,
    sellableOnly: true,
    productIds: tracked,
    earliestBatchFirst: true,
  });
}

async function assertScanned(
  manager: EntityManager,
  wanted: Map<string, Decimal>,
  tracked: Set<string>,
  items: TakenItem[],
) {
  const counts = inventoryItemsService.countByProduct(items);
  const short = [...tracked].filter((id) => !(wanted.get(id) ?? new Decimal(0)).equals(counts.get(id) ?? 0));
  if (short.length === 0) return;
  const names: { id: string; name: string }[] = await manager.query(
    'SELECT id, name FROM products WHERE id = ANY($1)',
    [short],
  );
  const labels = short.map((productId) => ({
    productId,
    productName: names.find((n) => n.id === productId)?.name ?? productId,
    required: (wanted.get(productId) ?? new Decimal(0)).toString(),
    scanned: String(counts.get(productId) ?? 0),
  }));
  throw AppError.unprocessable(
    labels.length === 1
      ? `Scan the label of every ${labels[0]!.productName} (${labels[0]!.scanned} of ${labels[0]!.required} scanned)`
      : 'Scan the label of every labelled product',
    { labels },
  );
}

const RESERVING = `s.sale_type = 'online' AND s.delivery_status = 'pending' AND s.deleted_at IS NULL`;
const RESERVING_STOCK = `${RESERVING} AND s.created_by IS NOT NULL`;
const RESERVING_HERE = `${RESERVING_STOCK} AND s.fulfillment_branch_id IS NULL`;

async function assertAvailable(
  manager: EntityManager,
  branchId: string,
  wanted: Map<string, Decimal>,
  options: { excludeSaleId?: string; onlyWhenReserved?: boolean; already?: Map<string, Decimal> } = {},
) {
  const ids = [...wanted.keys()];
  if (ids.length === 0) return;
  await manager.query('SELECT id FROM products WHERE id = ANY($1) FOR NO KEY UPDATE', [ids]);
  const rows: { productId: string; name: string; sellable: string; reserved: string }[] = await manager.query(
    `SELECT p.id AS "productId", p.name,
            COALESCE((SELECT SUM(m.qty) FROM stock_movements m LEFT JOIN product_batches b ON b.id = m.batch_id
                       WHERE m.product_id = p.id AND (b.expiry_date IS NULL OR b.expiry_date >= $3::date + ${MIN_SHELF_DAYS})), 0)::text AS sellable,
            COALESCE((SELECT SUM(si.qty) FROM sale_items si JOIN sales s ON s.id = si.sale_id
                       WHERE si.product_id = p.id AND si.deleted_at IS NULL AND ${RESERVING_HERE}
                         AND ($4::uuid IS NULL OR s.id <> $4::uuid)), 0)::text AS reserved
       FROM products p WHERE p.branch_id = $1 AND p.id = ANY($2)`,
    [branchId, ids, today(), options.excludeSaleId ?? null],
  );
  const shortages = rows.flatMap((r) => {
    const reserved = new Decimal(r.reserved);
    if (options.onlyWhenReserved && reserved.isZero()) return [];
    const available = Decimal.max(0, new Decimal(r.sellable).minus(reserved));
    const need = (wanted.get(r.productId) ?? new Decimal(0)).minus(options.already?.get(r.productId) ?? 0);
    if (!need.greaterThan(available)) return [];
    return [
      {
        productId: r.productId,
        productName: r.name,
        available: available.toFixed(3),
        required: need.toFixed(3),
        reserved: reserved.toFixed(3),
      },
    ];
  });
  if (shortages.length) {
    throw AppError.unprocessable('Not enough stock for this change: part of it is booked by online orders', {
      shortages,
    });
  }
}

async function assertDispatchAvailable(manager: EntityManager, sale: Sale, wanted: Map<string, Decimal>) {
  const stockBranch = stockBranchOf(sale);
  const map = await stockProducts(manager, sale, [...wanted.keys()]);
  const need = mapQuantities(wanted, map, (a, b) => a.plus(b));
  const ids = [...need.keys()];
  if (ids.length === 0) return;
  await manager.query('SELECT id FROM products WHERE id = ANY($1) FOR NO KEY UPDATE', [ids]);
  const rows: { productId: string; name: string; sellable: string; reserved: string }[] = await manager.query(
    `SELECT p.id AS "productId", p.name,
            COALESCE((SELECT SUM(m.qty) FROM stock_movements m LEFT JOIN product_batches b ON b.id = m.batch_id
                       WHERE m.product_id = p.id AND (b.expiry_date IS NULL OR b.expiry_date >= $3::date + ${MIN_SHELF_DAYS})), 0)::text AS sellable,
            COALESCE((SELECT SUM(si.qty) FROM sale_items si
                        JOIN sales s ON s.id = si.sale_id
                        JOIN products sp ON sp.id = si.product_id
                       WHERE si.deleted_at IS NULL AND ${RESERVING_STOCK} AND s.fulfillment_branch_id = $1
                         AND sp.origin_product_id = p.origin_product_id AND s.id <> $4::uuid), 0)::text AS reserved
       FROM products p WHERE p.branch_id = $1 AND p.id = ANY($2)`,
    [stockBranch, ids, today(), sale.id],
  );
  const shortages = rows.flatMap((r) => {
    const reserved = new Decimal(r.reserved);
    const available = Decimal.max(0, new Decimal(r.sellable).minus(reserved));
    const required = need.get(r.productId) ?? new Decimal(0);
    if (!required.greaterThan(available)) return [];
    return [
      {
        productId: r.productId,
        productName: r.name,
        available: available.toFixed(3),
        required: required.toFixed(3),
        reserved: reserved.toFixed(3),
      },
    ];
  });
  if (shortages.length) {
    throw AppError.unprocessable(
      'Not enough stock at the Dispatch Department for this order: part of it is booked by other online orders',
      { shortages },
    );
  }
}

async function postSaleStock(
  manager: EntityManager,
  actor: Actor,
  sale: Sale,
  saleWanted: Map<string, Decimal>,
  serials: string[],
  date: string,
) {
  const map = await stockProducts(manager, sale, [...saleWanted.keys()]);
  const wanted = mapQuantities(saleWanted, map, (a, b) => a.plus(b));
  const tracked = await inventoryItemsService.trackedProducts(manager, stockBranchOf(sale), [
    ...wanted.keys(),
  ]);
  const taken = await takeForSale(manager, actor, sale, serials, tracked, date);
  await assertScanned(manager, wanted, tracked, taken);
  await stockLedger.apply(manager, ledgerRef(actor, sale), [
    ...[...wanted]
      .filter(([productId]) => !tracked.has(productId))
      .map(([productId, qty]) => ({
        productId,
        type: 'sale' as const,
        qty: qty.negated(),
        date,
        note: sale.invoiceNo,
      })),
    ...inventoryItemsService.movements(taken, -1, { type: 'sale', date, note: sale.invoiceNo }),
  ]);
}

const awaitingDispatch = (sale: Sale) => sale.saleType === 'online' && sale.deliveryStatus === 'pending';

const ledgerRef = (actor: Actor, sale: Sale) => ({
  branchId: stockBranchOf(sale),
  referenceType: REFERENCE,
  referenceId: sale.id,
  actorId: actor.userId,
});

async function recompute(
  manager: EntityManager,
  sale: Sale,
  discount: { autoDiscount?: boolean; discountPercent?: DecimalInput },
) {
  const items = await saleItems
    .query(sale.branchId, manager)
    .andWhere('si.saleId = :id', { id: sale.id })
    .getMany();
  const payments = await salePayments
    .query(sale.branchId, manager)
    .andWhere('sp.saleId = :id', { id: sale.id })
    .getMany();
  const received = payments.reduce((sum, p) => sum.plus(p.amount), new Decimal(0));
  const unchangedPercent =
    !discount.autoDiscount && new Decimal(discount.discountPercent ?? 0).eq(sale.discountPercent ?? 0);
  const totals = saleTotals(
    items,
    received,
    unchangedPercent && new Decimal(sale.discountAmount ?? 0).gt(0)
      ? { ...discount, keptDiscount: { subtotal: sale.subtotal, amount: sale.discountAmount } }
      : discount,
    payments.some((p) => !p.approvedAt),
    sale.deliveryCharge ?? 0,
  );
  await repo(Sale, manager).update(
    { id: sale.id },
    {
      totalQty: totals.totalQty,
      subtotal: totals.subtotal,
      discountPercent: totals.discountPercent,
      discountAmount: totals.discountAmount,
      total: totals.total,
      received: totals.received,
      remaining: totals.remaining,
      paymentStatus: totals.paymentStatus,
    },
  );
  return totals;
}

function applyFilters(qb: SelectQueryBuilder<Sale>, query: SaleListQuery) {
  if (query.deleted === 'true') qb.withDeleted().andWhere('sale.deletedAt IS NOT NULL');
  if (query.patientId) qb.andWhere('sale.patientId = :patientId', { patientId: query.patientId });
  if (query.createdBy) qb.andWhere('sale.createdBy = :createdBy', { createdBy: query.createdBy });
  if (query.saleType) qb.andWhere('sale.saleType = :saleType', { saleType: query.saleType });
  if (query.city)
    qb.andWhere('COALESCE(patient.city, sale.patientCity) ILIKE :city', {
      city: escapeLike(query.city),
    });
  if (query.deliveryStatus) {
    qb.andWhere('sale.deliveryStatus IN (:...ds)', {
      ds:
        query.deliveryStatus === 'pending' ||
        query.deliveryStatus === 'returned' ||
        query.deliveryStatus === 'cancelled'
          ? [query.deliveryStatus]
          : ['dispatched', 'delivered'],
    });
  }
  if (query.paymentStatus) qb.andWhere('sale.paymentStatus = :ps', { ps: query.paymentStatus });
  if (query.due) qb.andWhere('sale.remaining > 0');
  if (query.completed) {
    qb.andWhere("sale.paymentStatus = 'paid'").andWhere(
      "(sale.saleType = 'office' OR sale.deliveryStatus IN ('dispatched', 'delivered'))",
    );
  }
  if (query.pending) {
    qb.andWhere(
      "NOT (sale.paymentStatus = 'paid' AND (sale.saleType = 'office' OR sale.deliveryStatus IN ('dispatched', 'delivered')))",
    ).andWhere("(sale.deliveryStatus IS NULL OR sale.deliveryStatus NOT IN ('cancelled', 'returned'))");
  }
  if (query.customerType) {
    qb.andWhere(
      `${query.customerType === 'new' ? 'NOT ' : ''}EXISTS (SELECT 1 FROM sales earlier
          WHERE earlier.patient_id = sale.patientId AND earlier.id <> sale.id AND earlier.deleted_at IS NULL
            AND (earlier.delivery_status IS NULL OR earlier.delivery_status NOT IN ('cancelled', 'returned'))
            AND (earlier.date, earlier.created_at) < (sale.date, sale.createdAt))`,
    );
  }
  if (query.from) qb.andWhere('sale.date >= :from', { from: query.from });
  if (query.to) qb.andWhere('sale.date <= :to', { to: query.to });
  if (query.enteredFrom)
    qb.andWhere(`(sale.createdAt AT TIME ZONE '${CLINIC_TIME_ZONE}')::date >= :enteredFrom`, {
      enteredFrom: query.enteredFrom,
    });
  if (query.enteredTo)
    qb.andWhere(`(sale.createdAt AT TIME ZONE '${CLINIC_TIME_ZONE}')::date <= :enteredTo`, {
      enteredTo: query.enteredTo,
    });
  if (query.productId) {
    qb.andWhere(
      `EXISTS (SELECT 1 FROM sale_items x WHERE x.sale_id = sale.id AND x.deleted_at IS NULL
          AND x.product_id IN (${productFamily(':productId')}))`,
      { productId: query.productId },
    );
  }
  if (query.batchNo) {
    qb.andWhere(
      `sale.id IN (SELECT m.reference_id FROM stock_movements m
          JOIN product_batches b ON b.id = m.batch_id
         WHERE m.reference_type = :batchReference AND b.batch_no = :batchNo${
           query.productId ? ` AND m.product_id IN (${productFamily(':productId')})` : ''
         }
         GROUP BY m.reference_id, m.batch_id${query.deleted === 'true' ? '' : ' HAVING SUM(m.qty) < 0'})`,
      { batchReference: REFERENCE, batchNo: query.batchNo, productId: query.productId },
    );
  }
  if (query.method || query.accountSheetId) {
    qb.andWhere(
      `EXISTS (SELECT 1 FROM sale_payments y WHERE y.sale_id = sale.id AND y.deleted_at IS NULL${query.method ? ' AND y.method = :method' : ''}${query.accountSheetId ? ' AND y.account_sheet_id = :sheet' : ''})`,
      { method: query.method, sheet: query.accountSheetId },
    );
  }
  if (query.search) {
    qb.andWhere(
      '(sale.invoiceNo ILIKE :term OR patient.name ILIKE :term OR patient.phone ILIKE :term OR patient.phoneNormalized LIKE :phone)',
      {
        term: `%${escapeLike(query.search)}%`,
        phone: phoneLike(query.search),
      },
    );
  }
  return qb;
}

async function audit(
  actor: Actor,
  sale: { id: string; branchId: string },
  action: string,
  manager: EntityManager,
  before?: object | null,
  after?: object | null,
) {
  await auditService.record(
    { actor, branchId: sale.branchId, action, entity: 'sale', entityId: sale.id, before, after },
    manager,
  );
}

export const salesService = {
  getRecord: getSale,
  getOrderRecord: getOrder,
  toDto: toSaleDto,

  async cities(branchId: string | null) {
    const base = branchId
      ? sales.query(branchId)
      : repo(Sale)
          .createQueryBuilder('sale')
          .innerJoin('sale.branch', 'onlyBranches', "onlyBranches.kind = 'branch'");
    const rows = await base
      .leftJoin('sale.patient', 'patient')
      .select('INITCAP(lower(trim(COALESCE(patient.city, sale.patientCity))))', 'city')
      .andWhere(
        "COALESCE(patient.city, sale.patientCity) IS NOT NULL AND trim(COALESCE(patient.city, sale.patientCity)) <> ''",
      )
      .groupBy('INITCAP(lower(trim(COALESCE(patient.city, sale.patientCity))))')
      .orderBy('city', 'ASC')
      .getRawMany<{ city: string }>();
    return rows.map((r) => r.city);
  },

  async doctors(branchId: string, patientId?: string) {
    const working = (await doctorsService.options(branchId)).map(({ id, name, visiting }) => ({
      id,
      name,
      visiting,
    }));
    const elsewhere = (patientId ? await doctorsService.seenBy(patientId) : [])
      .filter((d) => d.status === 'active' && !working.some((w) => w.id === d.id))
      .map((d) => ({ id: d.id, name: d.displayName, visiting: d.visiting }));
    const doctors = [...working, ...elsewhere];
    const [seen] = patientId
      ? ((await AppDataSource.query(
          `SELECT doctor_id AS id FROM appointments
            WHERE patient_id = $1 AND deleted_at IS NULL AND status::text <> 'cancelled'
              AND doctor_id = ANY($2::uuid[])
            ORDER BY (date <= $3::date) DESC, abs(date - $3::date), time_from DESC LIMIT 1`,
          [patientId, doctors.map((d) => d.id), today()],
        )) as { id: string }[])
      : [];
    return { doctors, suggestedDoctorId: seen?.id ?? null };
  },

  async batches(branchId: string | null): Promise<{ batchNo: string; products: string[] }[]> {
    return AppDataSource.query(
      `SELECT taken.batch_no AS "batchNo", array_agg(DISTINCT p.name ORDER BY p.name) AS products
         FROM (SELECT b.batch_no, b.product_id
                 FROM stock_movements m
                 JOIN product_batches b ON b.id = m.batch_id
                 JOIN sales s ON s.id = m.reference_id AND s.deleted_at IS NULL
                 JOIN branches br ON br.id = s.branch_id
                WHERE m.reference_type = $1
                  AND CASE WHEN $2::uuid IS NULL THEN br.kind::text = 'branch' ELSE s.branch_id = $2::uuid END
                GROUP BY m.reference_id, b.id
               HAVING SUM(m.qty) < 0) taken
         JOIN products p ON p.id = taken.product_id
        GROUP BY taken.batch_no
        ORDER BY taken.batch_no`,
      [REFERENCE, branchId],
    );
  },

  async list(branchId: string | null, query: SaleListQuery) {
    const base = () =>
      branchId
        ? sales.query(branchId)
        : repo(Sale)
            .createQueryBuilder('sale')
            .innerJoin('sale.branch', 'onlyBranches', "onlyBranches.kind = 'branch'");
    const qb = applyFilters(
      base()
        .leftJoinAndSelect('sale.patient', 'patient')
        .leftJoinAndSelect('sale.doctor', 'doctor')
        .leftJoinAndSelect('sale.branch', 'saleBranch'),
      query,
    );
    const totalsQuery = applyFilters(base().leftJoin('sale.patient', 'patient'), query)
      .select('COUNT(*)', 'count')
      .addSelect('COALESCE(SUM(sale.totalQty), 0)', 'qty')
      .addSelect('COALESCE(SUM(sale.subtotal), 0)', 'subtotal')
      .addSelect('COALESCE(SUM(sale.discountAmount), 0)', 'discount')
      .addSelect('COALESCE(SUM(sale.deliveryCharge), 0)', 'deliveryCharge')
      .addSelect(
        'COALESCE(SUM((SELECT COALESCE(SUM(x.discount_amount), 0) FROM sale_items x WHERE x.sale_id = sale.id AND x.deleted_at IS NULL)), 0)',
        'itemDiscount',
      )
      .addSelect('COALESCE(SUM(sale.total), 0)', 'total')
      .addSelect('COALESCE(SUM(sale.received), 0)', 'received')
      .addSelect('COALESCE(SUM(GREATEST(sale.remaining, 0)), 0)', 'remaining')
      .addSelect(
        'COALESCE(SUM((SELECT COALESCE(SUM(r.refund_amount), 0) FROM sale_returns r WHERE r.sale_id = sale.id AND r.deleted_at IS NULL)), 0)',
        'refund',
      )
      .getRawOne<Record<string, string>>();
    applyListQuery(
      qb,
      { ...query, search: undefined },
      {
        sortMap: {
          date: 'sale.date',
          createdAt: 'sale.createdAt',
          invoiceSeq: 'sale.createdAt',
        },
        toOneJoins: true,
      },
    );
    const byBranchQuery = branchId
      ? Promise.resolve(null)
      : applyFilters(base().leftJoin('sale.patient', 'patient'), query)
          .select('onlyBranches.id', 'branchId')
          .addSelect('onlyBranches.name', 'branchName')
          .addSelect('COUNT(*)', 'count')
          .addSelect('COALESCE(SUM(sale.totalQty), 0)', 'qty')
          .addSelect('COALESCE(SUM(sale.total), 0)', 'total')
          .addSelect('COALESCE(SUM(sale.received), 0)', 'received')
          .addSelect('COALESCE(SUM(GREATEST(sale.remaining, 0)), 0)', 'remaining')
          .groupBy('onlyBranches.id')
          .addGroupBy('onlyBranches.name')
          .orderBy('onlyBranches.name', 'ASC')
          .getRawMany<Record<string, string>>();
    const [totals, rows, byBranch] = await Promise.all([totalsQuery, qb.getMany(), byBranchQuery]);
    const ids = rows.map((r) => r.id);
    const [withPayments, lines, refunds] = ids.length
      ? await Promise.all([
          repo(SalePayment).find({ where: { saleId: In(ids) } }),
          repo(SaleItem)
            .createQueryBuilder('si')
            .leftJoinAndSelect('si.product', 'product')
            .leftJoinAndSelect('si.bundle', 'bundle')
            .where('si.saleId IN (:...ids)', { ids })
            .andWhere('si.deletedAt IS NULL')
            .orderBy('si.createdAt', 'ASC')
            .getMany(),
          AppDataSource.query(
            `SELECT r.sale_id AS "saleId", SUM(r.refund_amount)::text AS amount, COUNT(*)::int AS count,
                    (SELECT COALESCE(SUM(i.qty), 0) FROM sale_return_items i
                       JOIN sale_returns x ON x.id = i.sale_return_id AND x.deleted_at IS NULL
                      WHERE x.sale_id = r.sale_id AND i.deleted_at IS NULL)::text AS qty
               FROM sale_returns r
              WHERE r.sale_id = ANY($1::uuid[]) AND r.deleted_at IS NULL GROUP BY r.sale_id`,
            [ids],
          ) as Promise<{ saleId: string; amount: string; count: number; qty: string }[]>,
        ])
      : [[], [], []];
    const refundOf = (saleId: string) => new Decimal(refunds.find((x) => x.saleId === saleId)?.amount ?? 0);
    const returnsOf = (saleId: string) => refunds.find((x) => x.saleId === saleId);
    const staffIds = [
      ...new Set(rows.flatMap((r) => [r.createdBy, r.deletedBy]).filter((x): x is string => Boolean(x))),
    ];
    const staff = staffIds.length
      ? ((await AppDataSource.query(
          `SELECT id, TRIM(CONCAT(first_name, ' ', last_name)) AS name FROM staff_profiles WHERE id = ANY($1::uuid[])`,
          [staffIds],
        )) as { id: string; name: string }[])
      : [];
    const enteredBy = (id: string | null) => staff.find((x) => x.id === id)?.name ?? null;
    const productsOf = (saleId: string) => {
      const summary = new Map<string, { name: string; qty: Decimal | null }>();
      for (const line of lines.filter((l) => l.saleId === saleId)) {
        const key = line.bundleId ? `b:${line.bundleId}` : `p:${line.productId}`;
        const name = line.bundleId ? (line.bundle?.name ?? 'Bundle') : (line.product?.name ?? 'Product');
        const entry = summary.get(key) ?? { name, qty: line.bundleId ? null : new Decimal(0) };
        if (entry.qty) entry.qty = entry.qty.plus(line.qty);
        summary.set(key, entry);
      }
      return [...summary.values()].map((p) => ({ name: p.name, qty: p.qty ? p.qty.toFixed(3) : null }));
    };
    const itemDiscountOf = (saleId: string) =>
      lines.filter((l) => l.saleId === saleId).reduce((sum, l) => sum.plus(l.discountAmount), new Decimal(0));
    const replacements = await saleReplacements(rows.map((r) => r.id));
    const labels = await saleSummaries(rows.map((r) => r.id));
    return {
      items: rows.map((r) => {
        const {
          items: _items,
          payments: _payments,
          ...rest
        } = toSaleDto({
          ...r,
          items: [],
          payments: withPayments.filter((p) => p.saleId === r.id),
        } as Sale);
        return {
          ...rest,
          branch: r.branch ? { id: r.branch.id, code: r.branch.code, name: r.branch.name } : null,
          products: productsOf(r.id),
          itemDiscount: toMoney(itemDiscountOf(r.id)),
          grossAmount: toMoney(new Decimal(r.subtotal).plus(itemDiscountOf(r.id))),
          discountTotal: toMoney(itemDiscountOf(r.id).plus(r.discountAmount)),
          refund: toMoney(refundOf(r.id)),
          enteredBy: enteredBy(r.createdBy),
          deletedAt: r.deletedAt ? new Date(r.deletedAt).toISOString() : null,
          deletedByName: enteredBy(r.deletedBy),
          returns: returnsOf(r.id)?.count ?? 0,
          returnedQty: new Decimal(returnsOf(r.id)?.qty ?? 0).toFixed(3),
          labels: labels.get(r.id)?.labels ?? [],
          replacements: replacements.get(r.id) ?? [],
          netAmount: toMoney(r.total),
        };
      }),
      meta: {
        ...pageMeta(query, Number(totals?.count ?? 0)),
        totals: {
          qty: new Decimal(totals?.qty ?? 0).toFixed(3),
          subtotal: toMoney(totals?.subtotal ?? 0),
          discount: toMoney(totals?.discount ?? 0),
          itemDiscount: toMoney(totals?.itemDiscount ?? 0),
          gross: toMoney(new Decimal(totals?.subtotal ?? 0).plus(totals?.itemDiscount ?? 0)),
          discountTotal: toMoney(new Decimal(totals?.discount ?? 0).plus(totals?.itemDiscount ?? 0)),
          deliveryCharge: toMoney(totals?.deliveryCharge ?? 0),
          total: toMoney(totals?.total ?? 0),
          received: toMoney(totals?.received ?? 0),
          remaining: toMoney(totals?.remaining ?? 0),
          refund: toMoney(totals?.refund ?? 0),
          net: toMoney(totals?.total ?? 0),
        },
        ...(byBranch
          ? {
              byBranch: byBranch.map((b) => ({
                branchId: b.branchId,
                branchName: b.branchName,
                count: Number(b.count),
                qty: new Decimal(b.qty ?? 0).toFixed(3),
                total: toMoney(b.total ?? 0),
                received: toMoney(b.received ?? 0),
                remaining: toMoney(b.remaining ?? 0),
              })),
            }
          : {}),
      },
    };
  },

  async get(branchId: string, id: string) {
    const sale = await getOrder(branchId, id);
    const batches = await stockLedger.batchesFor(AppDataSource.manager, stockBranchOf(sale), [
      { referenceType: REFERENCE, referenceIds: [id] },
    ]);
    const pieces = await inventoryItemsService.itemsOf(AppDataSource.manager, { saleId: id });
    const dto = toSaleDto(sale);
    const asDispatch = sale.branchId !== branchId;
    const stockMap = await stockProducts(
      AppDataSource.manager,
      sale,
      dto.items.map((i) => i.productId),
      false,
    );
    const map = asDispatch ? stockMap : null;
    const back = new Map([...stockMap].map(([saleProduct, stockProduct]) => [stockProduct, saleProduct]));
    const shown = (productId: string) => (asDispatch ? productId : (back.get(productId) ?? productId));
    return {
      ...dto,
      items: map
        ? dto.items.map((i) => {
            const productId = map.get(i.productId) ?? i.productId;
            return { ...i, productId, product: i.product ? { ...i.product, id: productId } : null };
          })
        : dto.items,
      batches: batches.map((b) => ({
        ...b,
        productId: shown(b.productId),
        qty: toQuantity(b.qty.negated()),
      })),
      serials: pieces.map((p) => ({ serial: p.serial, productId: shown(p.productId), status: p.status })),
      gdn: sale.gdnNo ? await gdnOf(sale) : null,
    };
  },

  async priceProducts(branchId: string, items: { productId: string; qty: string }[], manager: EntityManager) {
    const fulfiller = region.directOnlineSales ? null : await dispatchDepartment(manager);
    const lines = await resolveLines(
      branchId,
      items.map((i) => ({ productId: i.productId, qty: i.qty })),
      manager,
      fulfiller?.id ?? branchId,
    );
    return lines.map((l) => ({ productId: l.productId, qty: l.qty, unitPrice: l.unitPrice }));
  },

  async assertPaymentAccount(
    branchId: string,
    accountSheetId: string,
    method: 'cash' | 'online',
    manager: EntityManager,
  ) {
    await assertAccountSheet(branchId, accountSheetId, manager, method);
  },

  async create(
    actor: Actor,
    branchId: string,
    input: CreateSaleInput,
    proofs: Express.Multer.File[] = [],
    options: { manager?: EntityManager; preApprovedPayments?: number[] } = {},
  ) {
    assertProofIndexes(input.payments, proofs.length);
    const online = input.saleType === 'online';
    const booked = online && !region.directOnlineSales;
    if (booked && input.serials?.length) {
      throw AppError.badRequest(
        'Online orders are scanned when they are dispatched, not when they are booked',
      );
    }
    const uploaded = await uploadProofs(branchId, proofs);
    return withUploads(uploaded, () =>
      withTransaction(async (em) => {
        const branch = await repo(Branch, em).findOneByOrFail({ id: branchId });
        if (branch.kind === 'warehouse') {
          throw AppError.conflict(
            'The Super Admin stock does not sell. Transfer the stock to a branch first.',
          );
        }
        if (branch.kind === 'dispatch') {
          throw AppError.conflict(
            'The Dispatch Department does not book sales. Branches book online orders.',
          );
        }
        if (online && !branch.onlineSales) {
          throw AppError.forbidden(
            `${branch.name} does not take online orders. Only branches allowed by the Super Admin book online sales.`,
          );
        }
        const fulfiller = booked ? await dispatchDepartment(em) : null;
        const patient = input.patient
          ? await patientsService.createRecord(actor, branchId, input.patient, em)
          : await patientsService.require(input.patientId as string, em);
        if (input.doctorId) await doctorsService.assertSells(branchId, input.doctorId, patient.id, em);
        const lines = await resolveLines(branchId, input.items, em, fulfiller?.id ?? branchId);
        const received = input.payments.reduce((sum, p) => sum.plus(p.amount), new Decimal(0));
        const totals = saleTotals(
          lines,
          received,
          input,
          booked && input.payments.length > 0,
          online ? region.onlineDeliveryCharge : 0,
        );
        const seq = await nextSequence(em, branchId, 'sale');
        const date =
          input.payments
            .map((p) => p.date)
            .filter((d): d is string => Boolean(d))
            .sort()[0] ??
          input.date ??
          today();
        const gdnNo = booked
          ? null
          : `${branch.code}-GDN-${String(await nextGlobalSequence(em, 'gdn')).padStart(6, '0')}`;

        const sale = await sales.create(
          branchId,
          actor.userId,
          {
            invoiceSeq: seq,
            invoiceNo: `${branch.code}-${String(seq).padStart(6, '0')}`,
            patientId: patient.id,
            doctorId: input.doctorId ?? null,
            doctorRecorded: input.doctorId !== undefined,
            patientCity: patient.city,
            saleType: input.saleType,
            city: input.city ?? branch.city,
            date,
            note: input.note ?? null,
            deliveryStatus: online ? (booked ? 'pending' : 'delivered') : null,
            dispatchedOn: online && !booked ? date : null,
            deliveredOn: online && !booked ? date : null,
            fulfillmentBranchId: fulfiller?.id ?? null,
            gdnNo,
            dispatchedBy: booked ? null : actor.userId,
            ...totals,
          },
          em,
        );
        await insertItems(em, actor, sale, lines);
        await discountRequestsService.consume(em, actor, branchId, sale.id, input.items);
        await discountRequestsService.consumeOverall(em, actor, branchId, sale.id, {
          discountAmount: totals.discountAmount,
          discountPercent: totals.discountPercent,
          discountRequestId: input.discountRequestId,
        });
        for (const [index, payment] of input.payments.entries()) {
          const proofs = proofIndexesOf(payment).flatMap((i) => uploaded[i] ?? []);
          const saved = await insertPayment(em, actor, sale, payment, proofs);
          if (options.preApprovedPayments?.includes(index) && !saved.approvedAt) {
            await repo(SalePayment, em).update(
              { id: saved.id },
              { approvedAt: new Date(), approvedBy: actor.userId },
            );
          }
        }
        if (options.preApprovedPayments?.length) {
          await recompute(em, sale, { discountPercent: sale.discountPercent });
        }
        const wanted = soldByProduct(lines);
        if (booked && sale.fulfillmentBranchId) {
          await assertDispatchAvailable(em, sale, wanted);
        } else if (booked) {
          await assertAvailable(em, branchId, wanted, { excludeSaleId: sale.id });
        } else {
          await assertAvailable(em, branchId, wanted, { onlyWhenReserved: true });
          await postSaleStock(em, actor, sale, wanted, input.serials ?? [], date);
        }
        const dto = toSaleDto(await getSale(branchId, sale.id, em));
        await audit(actor, sale, 'create', em, null, dto);
        return dto;
      }, options.manager),
    );
  },

  async update(actor: Actor, branchId: string, id: string, input: UpdateSaleInput) {
    return withTransaction(async (em) => {
      const sale = await getSale(branchId, id, em);
      assertCanChange(actor, sale);
      const before = toSaleDto(sale);
      if (
        (input.items || input.saleType) &&
        (sale.deliveryStatus === 'returned' || (await returnsService.hasReturns(em, sale.id)))
      ) {
        throw AppError.conflict('A sale with returns cannot change its items or type');
      }
      if (input.saleType && input.saleType !== sale.saleType) {
        throw AppError.conflict(
          'The sale type cannot change after the sale is saved. Delete it and add it again.',
        );
      }
      if (input.items && sale.deliveryStatus === 'cancelled') {
        throw AppError.conflict('This order was cancelled');
      }

      if (input.items && awaitingDispatch(sale)) {
        if (input.serials?.length) {
          throw AppError.badRequest('Online orders are scanned when they are dispatched');
        }
        const lines = await resolveLines(branchId, input.items, em, sale.fulfillmentBranchId ?? branchId);
        for (const old of sale.items ?? []) await saleItems.softDelete(old, actor.userId, em);
        await insertItems(em, actor, sale, lines);
        await discountRequestsService.consume(em, actor, branchId, sale.id, input.items);
        if (sale.fulfillmentBranchId) await assertDispatchAvailable(em, sale, soldByProduct(lines));
        else await assertAvailable(em, branchId, soldByProduct(lines), { excludeSaleId: sale.id });
      } else if (input.items && sale.fulfillmentBranchId) {
        throw AppError.conflict(
          'The Dispatch Department already sent this order. Receive a return instead of changing its items.',
        );
      } else if (input.items) {
        const lines = await resolveLines(branchId, input.items, em);
        for (const old of sale.items ?? []) await saleItems.softDelete(old, actor.userId, em);
        await insertItems(em, actor, sale, lines);
        await discountRequestsService.consume(em, actor, branchId, sale.id, input.items);
        const wanted = soldByProduct(lines);
        const net = await netStock(em, sale);
        await assertAvailable(em, branchId, wanted, {
          onlyWhenReserved: true,
          already: new Map([...net].map(([productId, qty]) => [productId, qty.negated()])),
        });
        const editDate = input.date ?? sale.date;
        const note = `${sale.invoiceNo} edited`;
        const old = (await inventoryItemsService.itemsOf(em, { saleId: sale.id })).filter(
          (i) => i.status === 'sold',
        );
        const tracked = await inventoryItemsService.trackedProducts(em, branchId, [
          ...new Set([...wanted.keys(), ...net.keys(), ...old.map((i) => i.productId)]),
        ]);
        const keep = new Set(input.serials ? normalizeSerials(input.serials) : old.map((i) => i.serial));
        const oldSerials = new Set(old.map((i) => i.serial));
        const released = await inventoryItemsService.release(em, actor, {
          where: { ids: old.filter((i) => !keep.has(i.serial)).map((i) => i.id) },
          from: ['sold'],
          to: 'in_stock',
          event: 'sale_edited',
          ref: { type: REFERENCE, id: sale.id, label: sale.invoiceNo },
          clear: ['sale'],
        });
        const added = await takeForSale(
          em,
          actor,
          sale,
          [...keep].filter((serial) => !oldSerials.has(serial)),
          tracked,
          editDate,
        );
        await assertScanned(em, wanted, tracked, [...old.filter((i) => keep.has(i.serial)), ...added]);
        const productIds = new Set([...wanted.keys(), ...net.keys()].filter((id) => !tracked.has(id)));
        const adjustments = [...productIds]
          .map((productId) => ({
            productId,
            type: 'sale_edit_adjust' as const,
            qty: (wanted.get(productId) ?? new Decimal(0)).negated().minus(net.get(productId) ?? 0),
            date: input.date ?? sale.date,
            note: `${sale.invoiceNo} edited`,
            restoreFrom: [{ referenceType: REFERENCE, referenceIds: [sale.id] }],
          }))
          .filter((m) => !m.qty.isZero());
        const pieceMoves = [
          ...inventoryItemsService.movements(released, 1, { type: 'sale_edit_adjust', date: editDate, note }),
          ...inventoryItemsService.movements(added, -1, { type: 'sale_edit_adjust', date: editDate, note }),
        ];
        if (adjustments.length + pieceMoves.length > 0) {
          await stockLedger.apply(em, ledgerRef(actor, sale), [...adjustments, ...pieceMoves]);
        }
      }
      if (input.patientId && input.patientId !== sale.patientId) {
        const patient = await patientsService.require(input.patientId, em);
        sale.patientCity = patient.city;
      }
      if (input.doctorId && input.doctorId !== sale.doctorId)
        await doctorsService.assertSells(branchId, input.doctorId, input.patientId ?? sale.patientId, em);
      if (input.doctorId !== undefined) sale.doctorRecorded = true;
      const { items: _items, discountPercent, discountRequestId, ...fields } = input;
      const earlier = {
        percent: new Decimal(sale.discountPercent),
        amount: new Decimal(sale.discountAmount),
      };
      const soldDirectly =
        region.directOnlineSales && sale.deliveryStatus === 'delivered' && sale.dispatchedOn === sale.date;
      const movedDate = input.date && (sale.saleType === 'office' || soldDirectly) ? input.date : null;
      Object.assign(sale, fields, { updatedBy: actor.userId });
      if (movedDate && soldDirectly) Object.assign(sale, { dispatchedOn: movedDate, deliveredOn: movedDate });
      delete sale.items;
      delete sale.payments;
      delete sale.patient;
      delete sale.doctor;
      await sales.save(sale, em);
      if (movedDate) {
        await stockLedger.redate(em, ledgerRef(actor, sale), movedDate, `${sale.invoiceNo} date changed`);
      }
      const totals = await recompute(em, sale, { discountPercent: discountPercent ?? sale.discountPercent });
      if (
        discountRequestId ||
        new Decimal(totals.discountPercent).gt(earlier.percent) ||
        totals.discountAmount.gt(earlier.amount)
      ) {
        await discountRequestsService.consumeOverall(em, actor, branchId, id, {
          discountAmount: totals.discountAmount,
          discountPercent: totals.discountPercent,
          discountRequestId,
        });
      }
      const after = toSaleDto(await getSale(branchId, id, em));
      await audit(actor, sale, 'update', em, before, after);
      return after;
    });
  },

  async setDelivery(actor: Actor, branchId: string, id: string, status: 'delivered' | 'returned') {
    if (status === 'returned' && !region.clinic) throw AppError.forbidden('Returns are not used here');
    return withTransaction(async (em) => {
      const sale = await getOrder(branchId, id, em);
      if (sale.saleType !== 'online')
        throw AppError.unprocessable('Only online sales have a delivery status');
      if (sale.deliveryStatus === status) return toSaleDto(sale);
      if (sale.deliveryStatus === 'pending') throw AppError.conflict(`Dispatch ${sale.invoiceNo} first`);
      if (sale.deliveryStatus === 'cancelled') throw AppError.conflict('This order was cancelled');
      if (sale.deliveryStatus === 'returned') throw AppError.conflict('This sale was already returned');
      if (status === 'returned') await returnsService.createForReturnedDelivery(em, actor, sale);
      const before = { deliveryStatus: sale.deliveryStatus, deliveredOn: sale.deliveredOn };
      const deliveredOn = status === 'delivered' ? today() : sale.deliveredOn;
      await repo(Sale, em).update({ id }, { deliveryStatus: status, deliveredOn, updatedBy: actor.userId });
      await audit(actor, sale, `delivery:${status}`, em, before, { deliveryStatus: status, deliveredOn });
      return toSaleDto(await getOrder(branchId, id, em));
    });
  },

  async dispatch(actor: Actor, branchId: string, id: string, input: DispatchInput) {
    return withTransaction(async (em) => {
      const sale = await getOrder(branchId, id, em);
      if (sale.saleType !== 'online') throw AppError.unprocessable('Only online orders are dispatched');
      if (sale.fulfillmentBranchId && sale.fulfillmentBranchId !== branchId) {
        throw AppError.forbidden('The Dispatch Department sends this order from its own stock');
      }
      if (!awaitingDispatch(sale)) {
        throw AppError.conflict(`${sale.invoiceNo} is ${sale.deliveryStatus}, not waiting for dispatch`);
      }
      const unverified = (sale.payments ?? []).filter((p) => !p.approvedAt);
      if (unverified.length) {
        throw AppError.conflict(
          `${sale.invoiceNo} cannot be dispatched yet: ${unverified.length === 1 ? '1 payment is' : `${unverified.length} payments are`} not verified. Approve the payment first.`,
          { unverifiedPayments: unverified.map((p) => p.id) },
        );
      }
      const date = input.date ?? today();
      if (date < sale.date) throw AppError.badRequest('The dispatch date cannot be before the order date');
      const sender = stockBranchOf(sale);
      const [from] = (await em.query('SELECT code FROM branches WHERE id = $1', [sender])) as {
        code: string;
      }[];
      const gdnNo = `${from?.code ?? 'DSP'}-GDN-${String(await nextGlobalSequence(em, 'gdn')).padStart(6, '0')}`;
      await postSaleStock(
        em,
        actor,
        sale,
        soldByProduct(sale.items ?? []),
        normalizeSerials(input.serials ?? []),
        date,
      );
      await repo(Sale, em).update(
        { id },
        {
          deliveryStatus: 'delivered',
          dispatchedOn: date,
          deliveredOn: date,
          dispatchedBy: actor.userId,
          gdnNo,
          updatedBy: actor.userId,
        },
      );
      await audit(
        actor,
        sale,
        'dispatch',
        em,
        { deliveryStatus: 'pending' },
        { deliveryStatus: 'delivered', dispatchedOn: date, gdnNo },
      );
      return toSaleDto(await getOrder(branchId, id, em));
    });
  },

  async cancelOrder(actor: Actor, branchId: string, id: string, input: CancelOrderInput) {
    return withTransaction(async (em) => {
      const sale = await getOrder(branchId, id, em);
      assertCanChange(actor, sale);
      if (!awaitingDispatch(sale)) {
        throw AppError.conflict('Only an online order that is still waiting for dispatch can be cancelled');
      }
      if (input.refund) await returnsService.refundCancelledOrder(em, actor, sale, input.refund);
      await repo(Sale, em).update(
        { id },
        { deliveryStatus: 'cancelled', cancelledOn: today(), updatedBy: actor.userId },
      );
      await audit(
        actor,
        sale,
        'cancel',
        em,
        { deliveryStatus: 'pending' },
        { deliveryStatus: 'cancelled', refund: input.refund ?? null },
      );
      return toSaleDto(await getOrder(branchId, id, em));
    });
  },

  async onlineCatalog(query: { search?: string; categoryId?: string }) {
    const department = await dispatchDepartment(AppDataSource.manager);
    if (!department) return { dispatch: null, categories: [], items: [] };
    const categories = (await AppDataSource.query(
      `SELECT c.id, c.name FROM categories c
        WHERE c.branch_id = $1 AND c.deleted_at IS NULL
          AND EXISTS (SELECT 1 FROM products p WHERE p.category_id = c.id AND p.deleted_at IS NULL)
        ORDER BY c.name`,
      [department.id],
    )) as { id: string; name: string }[];
    const params: unknown[] = [department.id, today()];
    const where = ['p.branch_id = $1', 'p.deleted_at IS NULL', "p.status = 'active'"];
    if (query.search) {
      params.push(`%${escapeLike(query.search)}%`);
      where.push(
        `(p.name ILIKE $${params.length} OR p.sku ILIKE $${params.length} OR p.batch_no ILIKE $${params.length} OR p.barcode ILIKE $${params.length})`,
      );
    }
    if (query.categoryId) {
      params.push(query.categoryId);
      where.push(`c.name = (SELECT name FROM categories WHERE id = $${params.length})`);
    }
    const rows: {
      id: string;
      name: string;
      batchNo: string | null;
      unit: string;
      salePrice: string;
      imagePath: string | null;
      trackSerials: boolean;
      categoryName: string | null;
      sellable: string;
      reserved: string;
    }[] = await AppDataSource.query(
      `SELECT p.id, p.name, p.batch_no AS "batchNo", p.unit, p.sale_price::text AS "salePrice",
              COALESCE(p.image_path, (SELECT o.image_path FROM products o WHERE o.id = p.origin_product_id)) AS "imagePath",
              p.track_serials AS "trackSerials", c.name AS "categoryName",
              COALESCE((SELECT SUM(m.qty) FROM stock_movements m LEFT JOIN product_batches b ON b.id = m.batch_id
                         WHERE m.product_id = p.id AND (b.expiry_date IS NULL OR b.expiry_date >= $2::date + ${MIN_SHELF_DAYS})), 0)::text AS sellable,
              COALESCE((SELECT SUM(si.qty) FROM sale_items si
                          JOIN sales s ON s.id = si.sale_id
                          JOIN products sp ON sp.id = si.product_id
                         WHERE si.deleted_at IS NULL AND ${RESERVING_STOCK} AND s.fulfillment_branch_id = $1
                           AND (si.product_id = p.id
                             OR (sp.origin_product_id IS NOT NULL AND sp.origin_product_id = p.origin_product_id))), 0)::text AS reserved
         FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
        WHERE ${where.join(' AND ')}
        ORDER BY p.name
        LIMIT 300`,
      params,
    );
    return {
      dispatch: { id: department.id, name: department.name },
      categories,
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        batchNo: r.batchNo,
        unit: r.unit,
        salePrice: toMoney(r.salePrice),
        imageUrl: publicUrl(BUCKETS.productImages, r.imagePath),
        trackSerials: r.trackSerials,
        categoryName: r.categoryName,
        available: toQuantity(Decimal.max(new Decimal(r.sellable).minus(r.reserved), 0)),
      })),
    };
  },

  async deliveryCalendar(branchId: string, month: string) {
    const column = (await isDispatchBranch(AppDataSource.manager, branchId))
      ? 's.fulfillment_branch_id'
      : 's.branch_id';
    const from = `${month}-01`;
    const [y, m] = month.split('-').map(Number) as [number, number];
    const to = `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
    const [placed, dispatched, waiting] = await Promise.all([
      AppDataSource.query(
        `SELECT to_char(s.date, 'YYYY-MM-DD') AS date, COUNT(*)::int AS orders,
                COUNT(*) FILTER (WHERE s.delivery_status = 'pending')::int AS awaiting,
                COUNT(*) FILTER (WHERE s.delivery_status = 'dispatched')::int AS dispatched,
                COUNT(*) FILTER (WHERE s.delivery_status = 'delivered')::int AS delivered,
                COUNT(*) FILTER (WHERE s.delivery_status = 'returned')::int AS returned,
                COUNT(*) FILTER (WHERE s.delivery_status = 'cancelled')::int AS cancelled,
                COALESCE(SUM(s.total) FILTER (WHERE s.delivery_status <> 'cancelled'), 0)::numeric(12,2)::text AS amount
           FROM sales s
          WHERE ${column} = $1 AND s.sale_type = 'online' AND s.deleted_at IS NULL AND s.date BETWEEN $2 AND $3
          GROUP BY s.date`,
        [branchId, from, to],
      ) as Promise<Record<string, unknown>[]>,
      AppDataSource.query(
        `SELECT to_char(s.dispatched_on, 'YYYY-MM-DD') AS date, COUNT(*)::int AS orders
           FROM sales s
          WHERE ${column} = $1 AND s.sale_type = 'online' AND s.deleted_at IS NULL
            AND s.dispatched_on BETWEEN $2 AND $3
          GROUP BY s.dispatched_on`,
        [branchId, from, to],
      ) as Promise<{ date: string; orders: number }[]>,
      AppDataSource.query(
        `SELECT COUNT(*)::int AS orders, to_char(MIN(s.date), 'YYYY-MM-DD') AS oldest
           FROM sales s WHERE ${column} = $1 AND ${RESERVING}`,
        [branchId],
      ) as Promise<{ orders: number; oldest: string | null }[]>,
    ]);
    const sent = new Map(dispatched.map((d) => [d.date, d.orders]));
    const dates = new Set([...placed.map((p) => String(p.date)), ...sent.keys()]);
    const empty = {
      orders: 0,
      awaiting: 0,
      dispatched: 0,
      delivered: 0,
      returned: 0,
      cancelled: 0,
      amount: '0.00',
    };
    const days = [...dates].sort().map((date) => ({
      ...empty,
      ...(placed.find((p) => p.date === date) ?? {}),
      date,
      dispatchedOn: sent.get(date) ?? 0,
    }));
    return { month, from, to, days, awaiting: waiting[0] ?? { orders: 0, oldest: null } };
  },

  async deliveries(branchId: string, query: DeliveriesQuery) {
    const asDispatch = await isDispatchBranch(AppDataSource.manager, branchId);
    const qb = (
      asDispatch
        ? withDetails(repo(Sale).createQueryBuilder('sale')).where('sale.fulfillmentBranchId = :branchId', {
            branchId,
          })
        : detailed(branchId)
    )
      .leftJoinAndSelect('sale.branch', 'origin')
      .andWhere("sale.saleType = 'online'");
    if (query.date && query.by === 'dispatch') qb.andWhere('sale.dispatchedOn = :date', { date: query.date });
    else if (query.date) qb.andWhere('sale.date = :date', { date: query.date });
    if (query.status) {
      qb.andWhere('sale.deliveryStatus IN (:...statuses)', {
        statuses:
          query.status === 'dispatched' || query.status === 'delivered'
            ? ['dispatched', 'delivered']
            : [query.status],
      });
    }
    const rows = await qb
      .orderBy('sale.date', 'ASC')
      .addOrderBy('sale.invoiceSeq', 'ASC')
      .take(500)
      .getMany();
    const productIds = [...new Set(rows.flatMap((r) => (r.items ?? []).map((i) => i.productId)))];
    const map = asDispatch
      ? await stockProducts(
          AppDataSource.manager,
          { branchId: '', fulfillmentBranchId: branchId },
          productIds,
          false,
        )
      : new Map(productIds.map((id) => [id, id]));
    const tracked = await inventoryItemsService.trackedProducts(AppDataSource.manager, branchId, [
      ...new Set(map.values()),
    ]);
    return rows.map((r) => {
      const dto = toSaleDto(r);
      return {
        id: dto.id,
        invoiceNo: dto.invoiceNo,
        date: dto.date,
        deliveryStatus: dto.deliveryStatus,
        dispatchedOn: r.dispatchedOn,
        gdnNo: r.gdnNo,
        deliveredOn: r.deliveredOn,
        total: dto.total,
        received: dto.received,
        remaining: dto.remaining,
        paymentStatus: dto.paymentStatus,
        city: dto.city,
        note: dto.note,
        branch: r.branch ? { id: r.branch.id, code: r.branch.code, name: r.branch.name } : null,
        createdBy: r.createdBy,
        customer: r.patient
          ? {
              id: r.patient.id,
              patientNo: r.patient.patientNo,
              name: r.patient.name,
              phone: r.patient.phone,
              address: r.patient.address,
            }
          : null,
        items: dto.items.map((i) => {
          const productId = map.get(i.productId) ?? i.productId;
          return {
            productId,
            name: i.product?.name ?? '',
            bundle: i.bundle?.name ?? null,
            qty: i.qty,
            tracked: tracked.has(productId),
          };
        }),
      };
    });
  },

  async remove(actor: Actor, branchId: string, id: string) {
    await withTransaction(async (em) => {
      const sale = await getSale(branchId, id, em);
      assertCanChange(actor, sale);
      if (await returnsService.hasReturns(em, sale.id)) {
        throw AppError.conflict('A sale with returns cannot be deleted; delete its returns first');
      }
      const before = toSaleDto(sale);
      await inventoryItemsService.release(em, actor, {
        where: { saleId: sale.id },
        from: ['sold'],
        to: 'in_stock',
        event: 'sale_deleted',
        ref: { type: REFERENCE, id: sale.id, label: sale.invoiceNo },
        clear: ['sale'],
      });
      await stockLedger.reverse(em, ledgerRef(actor, sale), `${sale.invoiceNo} removed`);
      for (const item of sale.items ?? []) await saleItems.softDelete(item, actor.userId, em);
      for (const payment of sale.payments ?? []) await salePayments.softDelete(payment, actor.userId, em);
      await sales.softDelete(sale, actor.userId, em);
      await audit(actor, sale, 'delete', em, before);
    });
  },

  async addPayment(
    actor: Actor,
    branchId: string,
    id: string,
    input: Omit<SalePaymentInput, 'proofIndex' | 'proofIndexes'>,
    proofs: Express.Multer.File[] = [],
  ) {
    if (proofs.length > 0 && input.method !== 'online')
      throw AppError.badRequest('Only online payments take a screenshot');
    if (proofs.length > MAX_PROOFS) throw AppError.badRequest(`Attach at most ${MAX_PROOFS} screenshots`);
    const existing = await getSale(branchId, id);
    assertCanChange(actor, existing);
    const uploaded = await uploadProofs(branchId, proofs);
    return withUploads(uploaded, () =>
      withTransaction(async (em) => {
        const sale = await getSale(branchId, id, em);
        const payment = await insertPayment(em, actor, sale, input, uploaded);
        await recompute(em, sale, { discountPercent: sale.discountPercent });
        await audit(actor, sale, 'add_payment', em, null, { paymentId: payment.id, amount: payment.amount });
        return toSaleDto(await getSale(branchId, id, em));
      }),
    );
  },

  async updatePayment(
    actor: Actor,
    branchId: string,
    id: string,
    paymentId: string,
    input: UpdateSalePaymentInput,
  ) {
    const dto = await withTransaction(async (em) => {
      const sale = await getSale(branchId, id, em);
      assertCanChange(actor, sale);
      const payment = await salePayments.findOneBy(branchId, { id: paymentId, saleId: id }, em);
      if (!payment) throw AppError.notFound('Payment');
      if (input.accountSheetId) await assertAccountSheet(branchId, input.accountSheetId, em);
      const before = toSalePaymentDto(payment);
      const money = (['amount', 'method', 'accountSheetId', 'date'] as const).some(
        (key) => key in input && String(input[key]) !== String(payment[key]),
      );
      Object.assign(payment, input, { updatedBy: actor.userId });
      if (input.method || input.accountSheetId)
        await assertAccountSheet(branchId, payment.accountSheetId, em, payment.method);
      if (money)
        Object.assign(
          payment,
          approvesItself(sale.saleType)
            ? { approvedAt: new Date(), approvedBy: actor.userId }
            : { approvedAt: null, approvedBy: null },
        );
      if (payment.method === 'cash') {
        await dropProofs(em, actor, branchId, payment.id);
        Object.assign(payment, CASH_CLEARED);
      }
      await salePayments.save(payment, em);
      await recompute(em, sale, { discountPercent: sale.discountPercent });
      await audit(actor, sale, 'update_payment', em, before, input);
      return toSaleDto(await getSale(branchId, id, em));
    });
    return dto;
  },

  async addPaymentProofs(
    actor: Actor,
    branchId: string,
    id: string,
    paymentId: string,
    files: Express.Multer.File[],
  ) {
    if (files.length === 0) throw AppError.badRequest('Attach at least one screenshot');
    const sale = await getSale(branchId, id);
    assertCanChange(actor, sale);
    const payment = sale.payments?.find((p) => p.id === paymentId);
    if (!payment) throw AppError.notFound('Payment');
    if (payment.method !== 'online') throw AppError.badRequest('Only online payments take a screenshot');
    if (liveProofs(payment).length + files.length > MAX_PROOFS)
      throw AppError.badRequest(`A payment keeps at most ${MAX_PROOFS} screenshots`);
    const uploaded = await uploadProofs(branchId, files);
    return withUploads(uploaded, () =>
      withTransaction(async (em) => {
        await saveProofs(em, actor, payment, uploaded);
        await audit(actor, sale, 'add_payment_proof', em, null, { paymentId, files: uploaded.length });
        return toSaleDto(await getSale(branchId, id, em));
      }),
    );
  },

  async removePaymentProof(actor: Actor, branchId: string, id: string, paymentId: string, proofId: string) {
    const sale = await getSale(branchId, id);
    assertCanChange(actor, sale);
    const proof = await paymentProofs.findOneBy(branchId, { id: proofId, paymentId });
    if (!proof || !sale.payments?.some((p) => p.id === paymentId))
      throw AppError.notFound('Payment screenshot');
    const dto = await withTransaction(async (em) => {
      await paymentProofs.softDelete(proof, actor.userId, em);
      await audit(actor, sale, 'remove_payment_proof', em, { paymentId, proof: proof.originalName });
      return toSaleDto(await getSale(branchId, id, em));
    });
    return dto;
  },

  async paymentProofUrl(branchId: string, id: string, paymentId: string, proofId?: string) {
    const sale = await getSale(branchId, id);
    const payment = sale.payments?.find((p) => p.id === paymentId);
    const proofs = payment ? liveProofs(payment) : [];
    const proof = proofId ? proofs.find((p) => p.id === proofId) : proofs[0];
    if (!proof) throw AppError.notFound('Payment screenshot');
    return createSignedUrl(BUCKETS.paymentProofs, proof.filePath);
  },

  async approvePayments(actor: Actor, branchId: string, id: string, paymentIds?: string[]) {
    return withTransaction(async (em) => {
      const sale = await getSale(branchId, id, em);
      if (sale.deliveryStatus === 'cancelled') {
        throw AppError.conflict(
          `${sale.invoiceNo} was cancelled, so its payments can no longer be approved. Approve and refund before cancelling.`,
        );
      }
      const pending = (sale.payments ?? []).filter(
        (p) => !p.approvedAt && (!paymentIds?.length || paymentIds.includes(p.id)),
      );
      if (paymentIds?.length && pending.length !== paymentIds.length) {
        throw AppError.conflict('Some of these payments are not on this sale or are already approved');
      }
      if (pending.length === 0)
        throw AppError.conflict(`${sale.invoiceNo} has no payment waiting for approval`);
      const approvedAt = new Date();
      for (const payment of pending) {
        await repo(SalePayment, em).update(
          { id: payment.id },
          { approvedAt, approvedBy: actor.userId, updatedBy: actor.userId },
        );
      }
      await recompute(em, sale, { discountPercent: sale.discountPercent });
      await audit(actor, sale, 'approve_payments', em, null, {
        payments: pending.map((p) => ({ id: p.id, amount: p.amount })),
      });
      return toSaleDto(await getSale(branchId, id, em));
    });
  },

  async removePayment(actor: Actor, branchId: string, id: string, paymentId: string) {
    await withTransaction(async (em) => {
      const sale = await getSale(branchId, id, em);
      assertCanChange(actor, sale);
      const payment = await salePayments.findOneBy(branchId, { id: paymentId, saleId: id }, em);
      if (!payment) throw AppError.notFound('Payment');
      await salePayments.softDelete(payment, actor.userId, em);
      await recompute(em, sale, { discountPercent: sale.discountPercent });
      await audit(actor, sale, 'remove_payment', em, toSalePaymentDto(payment));
    });
  },
};
