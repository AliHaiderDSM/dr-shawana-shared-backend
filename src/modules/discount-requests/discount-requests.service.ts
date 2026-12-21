import { type EntityManager } from 'typeorm';
import { region } from '../../config/region';
import { AppDataSource } from '../../database/data-source';
import { repo, withTransaction } from '../../database/transaction';
import { Decimal, toMoney, toQuantity } from '../../database/transformers';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { auditService } from '../audit/audit.service';
import { Branch } from '../branches/branch.entity';
import { Bundle } from '../bundles/bundle.entity';
import { pageMeta } from '../../lib/pagination';
import { nextSequence } from '../sequences/sequences';
import { Product } from '../products/product.entity';
import { dispatchDepartment } from '../sales/fulfilment';
import { DiscountRequest } from './discount-request.entity';
import { type CreateDiscountRequestInput, type DiscountRequestListQuery } from './discount-requests.schemas';

export const FREE_DISCOUNT_PERCENT = new Decimal(5);

const skipsApproval = (actor: Actor) => actor.isSuperAdmin || !region.discountApproval;

interface Row {
  id: string;
  requestNo: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  requesterId: string | null;
  requesterName: string | null;
  requesterRole: string | null;
  productId: string | null;
  bundleId: string | null;
  itemName: string;
  qty: string;
  unitPrice: string;
  discountPercent: string;
  note: string | null;
  status: DiscountRequest['status'];
  deciderId: string | null;
  deciderName: string | null;
  deciderRole: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  saleId: string | null;
  invoiceNo: string | null;
  purpose: DiscountRequest['purpose'];
  appointmentId: string | null;
  appointmentNo: string | null;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  createdAt: Date;
}

const SELECT = `
  SELECT r.id, r.request_no AS "requestNo", r.branch_id AS "branchId", b.name AS "branchName", b.code AS "branchCode",
         r.created_by AS "requesterId", NULLIF(TRIM(CONCAT(rq.first_name, ' ', rq.last_name)), '') AS "requesterName",
         rq.role::text AS "requesterRole",
         r.product_id AS "productId", r.bundle_id AS "bundleId", COALESCE(p.name, bu.name, CASE WHEN r.purpose = 'appointment' THEN 'Appointment fee discount' WHEN r.product_id IS NULL AND r.bundle_id IS NULL THEN 'Overall discount on the sale' END, 'Item') AS "itemName",
         r.purpose::text AS purpose, r.appointment_id AS "appointmentId",
         CASE WHEN ap.id IS NULL THEN NULL ELSE CONCAT('APP#', ap.appointment_no, CASE WHEN ap.repeat_no IS NULL THEN '' ELSE CONCAT('.', ap.repeat_no) END) END AS "appointmentNo",
         r.qty::text AS qty, r.unit_price::text AS "unitPrice", r.discount_percent::text AS "discountPercent",
         r.note, r.status, r.decided_by AS "deciderId",
         NULLIF(TRIM(CONCAT(dc.first_name, ' ', dc.last_name)), '') AS "deciderName", dc.role::text AS "deciderRole",
         r.decided_at AS "decidedAt", r.decision_note AS "decisionNote", r.sale_id AS "saleId",
         s.invoice_no AS "invoiceNo", COALESCE(sp.id, ap_p.id, rp.id) AS "customerId",
         COALESCE(sp.name, ap_p.name, rp.name, r.customer_name) AS "customerName",
         COALESCE(sp.phone, ap_p.phone, rp.phone) AS "customerPhone", r.created_at AS "createdAt"
    FROM discount_requests r
    JOIN branches b ON b.id = r.branch_id
    LEFT JOIN staff_profiles rq ON rq.id = r.created_by
    LEFT JOIN staff_profiles dc ON dc.id = r.decided_by
    LEFT JOIN products p ON p.id = r.product_id
    LEFT JOIN bundles bu ON bu.id = r.bundle_id
    LEFT JOIN sales s ON s.id = r.sale_id
    LEFT JOIN patients sp ON sp.id = s.patient_id
    LEFT JOIN patients rp ON rp.id = r.patient_id
    LEFT JOIN appointments ap ON ap.id = r.appointment_id
    LEFT JOIN patients ap_p ON ap_p.id = ap.patient_id
   WHERE r.deleted_at IS NULL`;

function toDto(r: Row) {
  const gross = new Decimal(r.qty).times(r.unitPrice);
  return {
    id: r.id,
    requestNo: r.requestNo,
    branch: { id: r.branchId, name: r.branchName, code: r.branchCode },
    requestedBy: r.requesterId
      ? { id: r.requesterId, name: r.requesterName ?? 'Staff', role: r.requesterRole ?? '' }
      : null,
    scope:
      r.purpose === 'appointment'
        ? ('appointment' as const)
        : r.productId || r.bundleId
          ? ('item' as const)
          : ('sale' as const),
    productId: r.productId,
    bundleId: r.bundleId,
    itemName: r.itemName,
    qty: toQuantity(r.qty),
    unitPrice: toMoney(r.unitPrice),
    discountPercent: new Decimal(r.discountPercent).toFixed(2),
    discountAmount: toMoney(gross.times(r.discountPercent).div(100)),
    note: r.note,
    status: r.status,
    decidedBy: r.deciderId
      ? { id: r.deciderId, name: r.deciderName ?? 'Super Admin', role: r.deciderRole ?? '' }
      : null,
    decidedAt: r.decidedAt ? new Date(r.decidedAt).toISOString() : null,
    decisionNote: r.decisionNote,
    saleId: r.saleId,
    invoiceNo: r.invoiceNo,
    appointmentId: r.appointmentId,
    appointmentNo: r.appointmentNo,
    customer: r.customerName ? { id: r.customerId, name: r.customerName, phone: r.customerPhone } : null,
    createdAt: new Date(r.createdAt).toISOString(),
  };
}

async function findOne(id: string, manager?: EntityManager) {
  const [row] = (await (manager ?? AppDataSource.manager).query(`${SELECT} AND r.id = $1`, [id])) as Row[];
  if (!row) throw AppError.notFound('Discount request');
  return toDto(row);
}

async function lockRequest(manager: EntityManager, id: string) {
  const request = await repo(DiscountRequest, manager)
    .createQueryBuilder('r')
    .setLock('pessimistic_write')
    .where('r.id = :id', { id })
    .getOne();
  if (!request) throw AppError.notFound('Discount request');
  return request;
}

async function record(
  manager: EntityManager,
  actor: Actor,
  request: DiscountRequest,
  action: string,
  before: object | null,
) {
  await auditService.record(
    {
      actor,
      branchId: request.branchId,
      action,
      entity: 'discount_request',
      entityId: request.id,
      before,
      after: { status: request.status, discountPercent: request.discountPercent, qty: request.qty },
    },
    manager,
  );
}

const isOverall = (request: DiscountRequest) =>
  request.purpose === 'sale' && !request.productId && !request.bundleId;

export interface OverallDiscount {
  discountAmount: Decimal;
  discountPercent?: string;
  discountRequestId?: string;
}

export interface DiscountedLine {
  productId?: string;
  bundleId?: string;
  qty: string;
  discountPercent?: string;
  discountRequestId?: string;
}

const PERCENT_ROUNDING = new Decimal('0.005');

const approvedLimit = (request: { unitPrice: Decimal | string; discountPercent: Decimal | string }) =>
  toMoney(
    new Decimal(request.unitPrice)
      .times(new Decimal(request.discountPercent).plus(PERCENT_ROUNDING))
      .div(100),
  );

export const discountRequestsService = {
  async list(branchId: string | null, query: DiscountRequestListQuery) {
    const params: unknown[] = [];
    let where = '';
    if (branchId) {
      params.push(branchId);
      where += ` AND r.branch_id = $${params.length}`;
    }
    if (query.status) {
      params.push(query.status);
      where += ` AND r.status = $${params.length}`;
    }
    if (query.ids?.length) {
      params.push(query.ids);
      where += ` AND r.id = ANY($${params.length}::uuid[])`;
    }
    if (query.requestedBy) {
      params.push(query.requestedBy);
      where += ` AND r.created_by = $${params.length}`;
    }
    if (query.from) {
      params.push(query.from);
      where += ` AND r.created_at >= $${params.length}::date`;
    }
    if (query.to) {
      params.push(query.to);
      where += ` AND r.created_at < ($${params.length}::date + INTERVAL '1 day')`;
    }

    const countRows = (await AppDataSource.query(
      `SELECT COUNT(*)::int AS count FROM discount_requests r WHERE r.deleted_at IS NULL${where}`,
      params,
    )) as { count: number }[];
    const count = countRows[0]?.count ?? 0;

    const order = ` ORDER BY (r.status = 'pending') DESC, r.created_at DESC`;
    let limit = '';
    if (!query.ids?.length) {
      params.push(query.pageSize);
      const limitParam = params.length;
      params.push((query.page - 1) * query.pageSize);
      limit = ` LIMIT $${limitParam} OFFSET $${params.length}`;
    }
    const rows = (await AppDataSource.query(`${SELECT}${where}${order}${limit}`, params)) as Row[];
    return { data: rows.map(toDto), meta: pageMeta(query, count) };
  },

  async requesters(branchId: string | null) {
    const params: unknown[] = [];
    let where = '';
    if (branchId) {
      params.push(branchId);
      where += ` AND r.branch_id = $${params.length}`;
    }
    const rows = (await AppDataSource.query(
      `SELECT DISTINCT r.created_by AS id, NULLIF(TRIM(CONCAT(sp.first_name, ' ', sp.last_name)), '') AS name
         FROM discount_requests r
         JOIN staff_profiles sp ON sp.id = r.created_by
        WHERE r.deleted_at IS NULL AND r.created_by IS NOT NULL${where}
        ORDER BY name`,
      params,
    )) as { id: string; name: string | null }[];
    return rows.map((r) => ({ id: r.id, name: r.name ?? 'Staff' }));
  },

  async pendingCount() {
    const [row] = (await AppDataSource.query(
      `SELECT COUNT(*)::int AS count FROM discount_requests WHERE status = 'pending' AND deleted_at IS NULL`,
    )) as { count: number }[];
    return { pending: row?.count ?? 0 };
  },

  async create(actor: Actor, branchId: string, input: CreateDiscountRequestInput) {
    return withTransaction(async (em) => {
      let unitPrice: Decimal;
      if (!input.productId && !input.bundleId) {
        unitPrice = toMoney(input.saleAmount ?? 0);
      } else if (input.productId) {
        const department = await dispatchDepartment(em);
        const product = await repo(Product, em).findOne({
          where: [
            { id: input.productId, branchId },
            ...(department ? [{ id: input.productId, branchId: department.id }] : []),
          ],
        });
        if (!product) throw AppError.badRequest('The product was not found');
        unitPrice = toMoney(product.salePrice);
      } else {
        const bundle = await repo(Bundle, em).findOneBy({ id: input.bundleId as string, branchId });
        if (!bundle) throw AppError.badRequest('The bundle was not found in this branch');
        unitPrice = toMoney(bundle.totalPrice);
      }
      const purpose = input.purpose ?? 'sale';
      if (input.appointmentId) {
        if (purpose !== 'appointment')
          throw AppError.badRequest('Only an appointment discount takes an appointment');
        const [appointment] = (await em.query(
          'SELECT id FROM appointments WHERE id = $1 AND (branch_id = $2 OR $3::boolean) AND deleted_at IS NULL',
          [input.appointmentId, branchId, actor.canBookAllBranches],
        )) as { id: string }[];
        if (!appointment) throw AppError.badRequest('The appointment was not found in this branch');
      }
      if (input.patientId) {
        const [patient] = (await em.query('SELECT id FROM patients WHERE id = $1 AND deleted_at IS NULL', [
          input.patientId,
        ])) as { id: string }[];
        if (!patient) throw AppError.badRequest('The customer was not found');
      }
      const branch = await repo(Branch, em).findOneByOrFail({ id: branchId });
      const seq = await nextSequence(em, branchId, 'discount_request');
      const requests = repo(DiscountRequest, em);
      const saved = await requests.save(
        requests.create({
          branchId,
          requestNo: `${branch.code}-DR-${String(seq).padStart(6, '0')}`,
          productId: input.productId ?? null,
          bundleId: input.bundleId ?? null,
          qty: toQuantity(input.productId || input.bundleId ? (input.qty ?? 1) : 1),
          unitPrice,
          discountPercent: new Decimal(input.discountPercent).toFixed(2),
          note: input.note ?? null,
          patientId: input.patientId ?? null,
          customerName: input.patientId ? null : input.customerName || null,
          purpose,
          appointmentId: input.appointmentId ?? null,
          status: 'pending',
          createdBy: actor.userId,
          updatedBy: actor.userId,
        }),
      );
      await record(em, actor, saved, 'create', null);
      return findOne(saved.id, em);
    });
  },

  async cancel(actor: Actor, branchId: string, id: string) {
    return withTransaction(async (em) => {
      const request = await lockRequest(em, id);
      if (request.branchId !== branchId) throw AppError.notFound('Discount request');
      if (!['pending', 'approved'].includes(request.status)) {
        throw AppError.conflict(`This request is already ${request.status}`);
      }
      const before = { status: request.status };
      request.status = 'cancelled';
      request.updatedBy = actor.userId;
      await repo(DiscountRequest, em).save(request);
      await record(em, actor, request, 'cancel', before);
      return findOne(id, em);
    });
  },

  async decide(actor: Actor, id: string, approve: boolean, note: string | null | undefined) {
    return withTransaction(async (em) => {
      const request = await lockRequest(em, id);
      if (request.status !== 'pending') throw AppError.conflict(`This request is already ${request.status}`);
      const before = { status: request.status };
      Object.assign(request, {
        status: approve ? 'approved' : 'rejected',
        decidedBy: actor.userId,
        decidedAt: new Date(),
        decisionNote: note ?? null,
        updatedBy: actor.userId,
      });
      await repo(DiscountRequest, em).save(request);
      await record(em, actor, request, approve ? 'approve' : 'reject', before);
      return findOne(id, em);
    });
  },

  async consume(
    manager: EntityManager,
    actor: Actor,
    branchId: string,
    saleId: string,
    inputs: DiscountedLine[],
  ) {
    const used = new Set<string>();
    const earlier = await repo(DiscountRequest, manager).findBy({ saleId, status: 'used' });
    for (const [index, input] of inputs.entries()) {
      const percent = new Decimal(input.discountPercent ?? 0);
      if (percent.lte(FREE_DISCOUNT_PERCENT) || skipsApproval(actor)) continue;
      if (!input.productId && !input.bundleId) continue;
      const label = `Item ${index + 1}`;
      const requestId =
        input.discountRequestId ??
        earlier.find(
          (r) =>
            !used.has(r.id) &&
            (r.productId ?? undefined) === input.productId &&
            (r.bundleId ?? undefined) === input.bundleId &&
            new Decimal(r.discountPercent).eq(percent),
        )?.id;
      if (!requestId) {
        throw AppError.unprocessable(
          `${label}: a product discount needs the Super Admin's approval. Send a discount request first.`,
          { index },
        );
      }
      if (used.has(requestId)) {
        throw AppError.unprocessable(`${label}: one approval covers one line only`, { index });
      }
      const request = await lockRequest(manager, requestId);
      const reusable = request.status === 'used' && request.saleId === saleId;
      if (request.branchId !== branchId) {
        throw AppError.unprocessable(`${label}: the approval is for another branch`, { index });
      }
      if (request.status === 'pending') {
        throw AppError.unprocessable(`${label}: the discount is still waiting for the Super Admin`, {
          index,
        });
      }
      if (request.status !== 'approved' && !reusable) {
        throw AppError.unprocessable(`${label}: the discount request was ${request.status}`, { index });
      }
      if (
        isOverall(request) ||
        request.purpose !== 'sale' ||
        (request.productId ?? null) !== (input.productId ?? null) ||
        (request.bundleId ?? null) !== (input.bundleId ?? null)
      ) {
        throw AppError.unprocessable(`${label}: the approval is for a different item`, { index });
      }
      if (!new Decimal(request.discountPercent).eq(percent)) {
        throw AppError.unprocessable(
          `${label}: the approved discount is ${new Decimal(request.discountPercent).toFixed(2)}%`,
          { index },
        );
      }
      if (new Decimal(input.qty).gt(request.qty)) {
        throw AppError.unprocessable(
          `${label}: the approval covers at most ${toQuantity(request.qty).toString()}`,
          { index },
        );
      }
      used.add(request.id);
      if (!reusable) {
        request.status = 'used';
        request.saleId = saleId;
        request.updatedBy = actor.userId;
        await repo(DiscountRequest, manager).save(request);
      }
    }
    await manager.query(
      `UPDATE discount_requests SET status = 'approved', sale_id = NULL, updated_by = $3
        WHERE sale_id = $1 AND status = 'used' AND NOT (id = ANY($2::uuid[]))
          AND (product_id IS NOT NULL OR bundle_id IS NOT NULL)`,
      [saleId, [...used], actor.userId],
    );
  },

  async consumeOverall(
    manager: EntityManager,
    actor: Actor,
    branchId: string,
    saleId: string,
    discount: OverallDiscount,
  ) {
    if (skipsApproval(actor)) return;
    const earlier = (await repo(DiscountRequest, manager).findBy({ saleId, status: 'used' })).find(isOverall);
    const keep: string[] = [];
    const overallPercent = new Decimal(discount.discountPercent ?? 0);
    if (discount.discountAmount.gt(0) && overallPercent.gt(FREE_DISCOUNT_PERCENT)) {
      const requestId = discount.discountRequestId ?? earlier?.id;
      if (!requestId) {
        throw AppError.unprocessable(
          "The overall discount needs the Super Admin's approval. Send a discount request first.",
          { field: 'discountPercent' },
        );
      }
      const request = await lockRequest(manager, requestId);
      const reusable = request.status === 'used' && request.saleId === saleId;
      if (request.branchId !== branchId || !isOverall(request)) {
        throw AppError.unprocessable('This approval is not for an overall discount of this branch', {
          field: 'discountPercent',
        });
      }
      if (request.status === 'pending') {
        throw AppError.unprocessable('The overall discount is still waiting for the Super Admin', {
          field: 'discountPercent',
        });
      }
      if (request.status !== 'approved' && !reusable) {
        throw AppError.unprocessable(`The overall discount request was ${request.status}`, {
          field: 'discountPercent',
        });
      }
      const allowed = toMoney(new Decimal(request.unitPrice).times(request.discountPercent).div(100));
      if (discount.discountAmount.gt(approvedLimit(request))) {
        throw AppError.unprocessable(
          `The approved overall discount is ${new Decimal(request.discountPercent).toFixed(2)}% (${allowed.toFixed(2)}). Ask again for a bigger discount.`,
          { field: 'discountPercent' },
        );
      }
      keep.push(request.id);
      if (!reusable) {
        request.status = 'used';
        request.saleId = saleId;
        request.updatedBy = actor.userId;
        await repo(DiscountRequest, manager).save(request);
      }
    }
    await manager.query(
      `UPDATE discount_requests SET status = 'approved', sale_id = NULL, updated_by = $3
        WHERE sale_id = $1 AND status = 'used' AND NOT (id = ANY($2::uuid[]))
          AND product_id IS NULL AND bundle_id IS NULL`,
      [saleId, keep, actor.userId],
    );
  },

  async consumeAppointment(
    manager: EntityManager,
    actor: Actor,
    branchId: string,
    appointmentId: string,
    discount: OverallDiscount,
  ) {
    const keep: string[] = [];
    const percent = new Decimal(discount.discountPercent ?? 0);
    if (!actor.isSuperAdmin && discount.discountAmount.gt(0) && percent.gt(FREE_DISCOUNT_PERCENT)) {
      const earlier = await repo(DiscountRequest, manager).findOneBy({
        appointmentId,
        status: 'used',
        purpose: 'appointment',
      });
      const requestId = discount.discountRequestId ?? earlier?.id;
      if (!requestId) {
        throw AppError.unprocessable(
          "A discount above 5% needs the Super Admin's approval. Send a discount request first.",
          { field: 'fee' },
        );
      }
      const request = await lockRequest(manager, requestId);
      const reusable = request.status === 'used' && request.appointmentId === appointmentId;
      const askedHere = request.branchId === branchId || request.branchId === actor.branchId;
      if (
        (!askedHere && !reusable) ||
        request.purpose !== 'appointment' ||
        (request.appointmentId !== null && request.appointmentId !== appointmentId)
      ) {
        throw AppError.unprocessable('This approval is not for this appointment', { field: 'fee' });
      }
      if (request.status === 'pending') {
        throw AppError.unprocessable('The discount is still waiting for the Super Admin', { field: 'fee' });
      }
      if (request.status !== 'approved' && !reusable) {
        throw AppError.unprocessable(`The discount request was ${request.status}`, { field: 'fee' });
      }
      const allowed = toMoney(new Decimal(request.unitPrice).times(request.discountPercent).div(100));
      if (discount.discountAmount.gt(approvedLimit(request))) {
        throw AppError.unprocessable(
          `The approved discount is ${new Decimal(request.discountPercent).toFixed(2)}% (${allowed.toFixed(2)}). Ask again for a bigger discount.`,
          { field: 'fee' },
        );
      }
      keep.push(request.id);
      if (!reusable) {
        request.status = 'used';
        request.appointmentId = appointmentId;
        request.updatedBy = actor.userId;
        await repo(DiscountRequest, manager).save(request);
      }
    }
    await manager.query(
      `UPDATE discount_requests SET status = 'approved', updated_by = $3
        WHERE appointment_id = $1 AND status = 'used' AND NOT (id = ANY($2::uuid[]))`,
      [appointmentId, keep, actor.userId],
    );
  },
};
