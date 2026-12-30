import { type EntityManager } from 'typeorm';
import { region } from '../../config/region';
import { branchScopedRepository } from '../../database/branch-scoped.repository';
import { repo, withTransaction } from '../../database/transaction';
import { Decimal, type DecimalInput, toMoney, toQuantity } from '../../database/transformers';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { withoutInternals } from '../../lib/http';
import { escapeLike, paginate } from '../../lib/pagination';
import { today } from '../../lib/validation';
import { auditService } from '../audit/audit.service';
import { normalizeSerials } from '../inventory/inventory-items.service';
import { phoneLike } from '../patients/phone';
import { Sale } from '../sales/sale.entity';
import { salesService } from '../sales/sales.service';
import {
  type CreateExchangeInput,
  type ExchangeListQuery,
  type ExchangeQuoteInput,
} from './exchanges.schemas';
import { returnsService } from './returns.service';
import { SaleExchangeItem } from './sale-exchange-item.entity';
import { SaleExchange } from './sale-exchange.entity';

const exchanges = branchScopedRepository(SaleExchange, 'ex');
const exchangeItems = branchScopedRepository(SaleExchangeItem, 'exi');

const money = (value: DecimalInput) => toMoney(value).toFixed(2);

function settlementOf(record: {
  returnedValue: DecimalInput;
  givenValue: DecimalInput;
  refundDifference: boolean;
}) {
  const returned = new Decimal(record.returnedValue);
  const given = new Decimal(record.givenValue);
  const transfer = Decimal.min(returned, given);
  const extra = Decimal.max(given.minus(returned), 0);
  const cashBack = record.refundDifference ? Decimal.max(returned.minus(given), 0) : new Decimal(0);
  return { transfer, extra, cashBack, refund: transfer.plus(cashBack) };
}

function toItemDto(i: SaleExchangeItem) {
  return {
    id: i.id,
    productId: i.productId,
    product: i.product ? { id: i.product.id, name: i.product.name, barcode: i.product.barcode } : null,
    qty: toQuantity(i.qty),
    unitPrice: toMoney(i.unitPrice),
    total: toMoney(new Decimal(i.qty).times(i.unitPrice)),
    serials: i.serials ?? [],
  };
}

function toExchangeDto(r: SaleExchange) {
  const {
    sale,
    items,
    saleReturn,
    newSale,
    accountSheet,
    extraAccountSheet,
    extraMethod,
    extraAccountSheetId: _extraAccountSheetId,
    extraSenderBank,
    extraSenderAccountTitle,
    extraSenderAccountNo,
    accountSheetId: _accountSheetId,
    branch: _branch,
    ...rest
  } = withoutInternals(r);
  const live = (items ?? []).filter((i) => !i.deletedAt);
  const settlement = settlementOf(r);
  const sheet = (s?: { id: string; accountName: string } | null) =>
    s ? { id: s.id, accountName: s.accountName } : null;
  return {
    ...rest,
    returnedValue: toMoney(r.returnedValue),
    givenValue: toMoney(r.givenValue),
    difference: money(new Decimal(r.givenValue).minus(r.returnedValue)),
    accountSheet: sheet(accountSheet),
    extraPayment: extraMethod
      ? {
          method: extraMethod,
          accountSheet: sheet(extraAccountSheet),
          senderBank: extraSenderBank,
          senderAccountTitle: extraSenderAccountTitle,
          senderAccountNo: extraSenderAccountNo,
        }
      : null,
    settlement: {
      transfer: money(settlement.transfer),
      extra: money(settlement.extra),
      cashBack: money(settlement.cashBack),
      refund: money(settlement.refund),
    },
    returned: live.filter((i) => i.direction === 'returned').map(toItemDto),
    given: live.filter((i) => i.direction === 'given').map(toItemDto),
    returnNo: saleReturn?.returnNo ?? null,
    newInvoiceNo: newSale?.invoiceNo ?? null,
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
  };
}

function detailed(branchId: string | null, manager?: EntityManager) {
  const qb = repo(SaleExchange, manager)
    .createQueryBuilder('ex')
    .leftJoinAndSelect('ex.sale', 'sale')
    .leftJoinAndSelect('sale.patient', 'patient')
    .leftJoinAndSelect('ex.saleReturn', 'ret')
    .leftJoinAndSelect('ex.newSale', 'newSale')
    .leftJoinAndSelect('ex.accountSheet', 'sheet')
    .leftJoinAndSelect('ex.extraAccountSheet', 'extraSheet')
    .leftJoinAndSelect('ex.items', 'item', 'item.deletedAt IS NULL')
    .leftJoinAndSelect('item.product', 'product');
  if (branchId) {
    qb.where('(ex.branchId = :branchId OR sale.fulfillmentBranchId = :branchId)', { branchId });
  }
  return qb;
}

async function getExchange(branchId: string | null, id: string, manager?: EntityManager) {
  const found = await detailed(branchId, manager).andWhere('ex.id = :id', { id }).getOne();
  if (!found) throw AppError.notFound('Exchange');
  return found;
}

async function lockSale(manager: EntityManager, saleId: string) {
  const sale = await repo(Sale, manager)
    .createQueryBuilder('s')
    .setLock('pessimistic_write')
    .where('s.id = :saleId', { saleId })
    .getOne();
  if (!sale) throw AppError.notFound('Sale');
  return sale;
}

function assertRequester(sale: Sale, branchId: string) {
  if (sale.branchId !== branchId && sale.fulfillmentBranchId !== branchId) throw AppError.notFound('Sale');
}

function blockedReason(sale: Sale) {
  if (region.directOnlineSales) return 'Exchanges are not used in this region';
  if (sale.cancelledOn || sale.deliveryStatus === 'cancelled') return 'This sale was cancelled';
  if (sale.saleType !== 'online')
    return 'An exchange is for online orders. For an office sale, return the product and make a new sale.';
  if (sale.deliveryStatus === 'pending')
    return 'This online order was not dispatched yet. Edit the order instead.';
  return null;
}

function assertExchangeable(sale: Sale) {
  const reason = blockedReason(sale);
  if (reason) throw AppError.conflict(reason);
}

async function pendingReturned(manager: EntityManager, saleId: string) {
  const rows = (await manager.query(
    `SELECT i.product_id AS "productId", SUM(i.qty)::text AS qty
       FROM sale_exchange_items i
       JOIN sale_exchanges e ON e.id = i.sale_exchange_id AND e.deleted_at IS NULL AND e.status = 'pending_approval'
      WHERE e.sale_id = $1 AND i.direction = 'returned' AND i.deleted_at IS NULL
      GROUP BY i.product_id`,
    [saleId],
  )) as { productId: string; qty: string }[];
  return new Map(rows.map((r) => [r.productId, new Decimal(r.qty)]));
}

async function exchangeableLines(manager: EntityManager, sale: Sale) {
  const returnable = await returnsService.returnable(sale.branchId, sale.id);
  const pending = await pendingReturned(manager, sale.id);
  return returnable.items.map((i) => ({
    productId: i.productId,
    name: i.product.name,
    sold: new Decimal(i.sold),
    exchangeable: Decimal.max(new Decimal(i.returnable).minus(pending.get(i.productId) ?? 0), 0),
    unitPrice: new Decimal(i.unitPrice),
    trackSerials: i.trackSerials,
    serials: i.serials,
    unlabelled: new Decimal(i.unlabelled),
  }));
}

async function priceExchange(manager: EntityManager, sale: Sale, input: ExchangeQuoteInput) {
  const lines = await exchangeableLines(manager, sale);
  const problems = input.returned.flatMap((item) => {
    const line = lines.find((l) => l.productId === item.productId);
    const left = line?.exchangeable ?? new Decimal(0);
    return new Decimal(item.qty).greaterThan(left)
      ? [
          {
            productId: item.productId,
            productName: line?.name ?? null,
            exchangeable: toQuantity(left).toFixed(3),
            requested: toQuantity(item.qty).toFixed(3),
          },
        ]
      : [];
  });
  if (problems.length) {
    throw AppError.unprocessable(
      'Only the products of this sale can be sent back, up to what was sold and not returned yet',
      { items: problems },
    );
  }
  const priced = await salesService.priceProducts(sale.branchId, input.given, manager);
  const names = new Map(
    (
      (await manager.query('SELECT id, name FROM products WHERE id = ANY($1)', [
        input.given.map((g) => g.productId),
      ])) as { id: string; name: string }[]
    ).map((p) => [p.id, p.name]),
  );
  const returned = input.returned.map((item) => {
    const line = lines.find((l) => l.productId === item.productId)!;
    const qty = new Decimal(item.qty);
    return {
      productId: item.productId,
      name: line.name,
      qty,
      unitPrice: toMoney(line.unitPrice),
      total: toMoney(qty.times(line.unitPrice)),
      trackSerials: line.trackSerials,
      soldSerials: line.serials,
      unlabelled: line.unlabelled,
    };
  });
  const given = priced.map((p) => ({
    productId: p.productId,
    name: names.get(p.productId) ?? '',
    qty: p.qty,
    unitPrice: toMoney(p.unitPrice),
    total: toMoney(p.qty.times(p.unitPrice)),
  }));
  const returnedValue = toMoney(returned.reduce((sum, l) => sum.plus(l.total), new Decimal(0)));
  const givenValue = toMoney(given.reduce((sum, l) => sum.plus(l.total), new Decimal(0)));
  return { returned, given, returnedValue, givenValue };
}

const quoteLineDto = (l: {
  productId: string;
  name: string;
  qty: Decimal;
  unitPrice: Decimal;
  total: Decimal;
}) => ({
  productId: l.productId,
  name: l.name,
  qty: toQuantity(l.qty),
  unitPrice: toMoney(l.unitPrice),
  total: toMoney(l.total),
});

async function audit(
  actor: Actor,
  record: { id: string; branchId: string },
  action: string,
  manager: EntityManager,
  before?: object | null,
  after?: object | null,
) {
  await auditService.record(
    { actor, branchId: record.branchId, action, entity: 'sale_exchange', entityId: record.id, before, after },
    manager,
  );
}

async function nextSeq(manager: EntityManager, saleId: string) {
  const [row] = (await manager.query(
    `SELECT COALESCE(MAX(exchange_seq), 0) + 1 AS next FROM sale_exchanges WHERE sale_id = $1`,
    [saleId],
  )) as { next: number }[];
  return Number(row?.next ?? 1);
}

function assertSerials(
  returned: {
    productId: string;
    name: string;
    qty: Decimal;
    trackSerials: boolean;
    soldSerials: string[];
    unlabelled: Decimal;
  }[],
  input: CreateExchangeInput['returned'],
) {
  for (const line of returned) {
    const serials = normalizeSerials(input.find((i) => i.productId === line.productId)?.serials ?? []);
    if (!line.trackSerials) {
      if (serials.length) throw AppError.badRequest(`${line.name} is not tracked by label`);
      continue;
    }
    if (line.qty.lessThan(serials.length) || line.qty.minus(serials.length).greaterThan(line.unlabelled)) {
      throw AppError.unprocessable(`Pick the label of every ${line.name} sent back`, {
        items: [
          { productId: line.productId, required: line.qty.toFixed(0), scanned: String(serials.length) },
        ],
      });
    }
    const foreign = serials.filter((s) => !line.soldSerials.includes(s));
    if (foreign.length) throw AppError.badRequest(`${foreign[0]} was not sold on this sale`);
  }
}

function assertSettlement(
  values: { returnedValue: Decimal; givenValue: Decimal },
  input: Pick<CreateExchangeInput, 'extraPayment' | 'refundDifference'>,
) {
  if (values.givenValue.lte(0)) throw AppError.badRequest('The new products have no price');
  const costlier = values.givenValue.greaterThan(values.returnedValue);
  if (costlier && !input.extraPayment) {
    throw AppError.badRequest(
      `The new products cost ${money(values.givenValue.minus(values.returnedValue))} more. Add how the patient paid the difference.`,
    );
  }
  if (!costlier && input.extraPayment) {
    throw AppError.badRequest('The new products do not cost more, so there is no difference to pay');
  }
  if (input.refundDifference && !values.returnedValue.greaterThan(values.givenValue)) {
    throw AppError.badRequest('The new products do not cost less, so there is no difference to refund');
  }
}

export const exchangesService = {
  async exchangeable(branchId: string, saleId: string) {
    const manager = repo(Sale).manager;
    const sale = await repo(Sale).findOneBy({ id: saleId });
    if (!sale) throw AppError.notFound('Sale');
    assertRequester(sale, branchId);
    const reason = blockedReason(sale);
    const lines = reason ? [] : await exchangeableLines(manager, sale);
    return {
      saleId,
      invoiceNo: sale.invoiceNo,
      allowed: !reason,
      blockedReason: reason,
      items: lines.map((l) => ({
        productId: l.productId,
        name: l.name,
        sold: toQuantity(l.sold),
        exchangeable: toQuantity(l.exchangeable),
        unitPrice: toMoney(l.unitPrice),
        trackSerials: l.trackSerials,
        serials: l.serials,
        unlabelled: toQuantity(l.unlabelled),
      })),
    };
  },

  async quote(branchId: string, saleId: string, input: ExchangeQuoteInput) {
    const manager = repo(Sale).manager;
    const sale = await repo(Sale).findOneBy({ id: saleId });
    if (!sale) throw AppError.notFound('Sale');
    assertRequester(sale, branchId);
    assertExchangeable(sale);
    const priced = await priceExchange(manager, sale, input);
    return {
      returnedValue: priced.returnedValue,
      givenValue: priced.givenValue,
      difference: money(priced.givenValue.minus(priced.returnedValue)),
      returned: priced.returned.map(quoteLineDto),
      given: priced.given.map(quoteLineDto),
    };
  },

  async create(actor: Actor, branchId: string, saleId: string, input: CreateExchangeInput) {
    return withTransaction(async (em) => {
      const sale = await lockSale(em, saleId);
      assertRequester(sale, branchId);
      assertExchangeable(sale);
      const priced = await priceExchange(em, sale, input);
      assertSerials(priced.returned, input.returned);
      assertSettlement(priced, input);
      await salesService.assertPaymentAccount(sale.branchId, input.accountSheetId, input.method, em);
      if (input.extraPayment) {
        await salesService.assertPaymentAccount(
          sale.branchId,
          input.extraPayment.accountSheetId,
          input.extraPayment.method,
          em,
        );
      }
      const seq = await nextSeq(em, sale.id);
      const extra = input.extraPayment;
      const online = extra?.method === 'online';
      const created = await exchanges.create(
        sale.branchId,
        actor.userId,
        {
          exchangeSeq: seq,
          exchangeNo: `${sale.invoiceNo}-EX${seq}`,
          saleId: sale.id,
          date: input.date ?? today(),
          note: input.note,
          status: 'pending_approval',
          returnedValue: priced.returnedValue,
          givenValue: priced.givenValue,
          method: input.method,
          accountSheetId: input.accountSheetId,
          refundDifference: input.refundDifference ?? false,
          extraMethod: extra?.method ?? null,
          extraAccountSheetId: extra?.accountSheetId ?? null,
          extraSenderBank: online ? (extra?.senderBank ?? null) : null,
          extraSenderAccountTitle: online ? (extra?.senderAccountTitle ?? null) : null,
          extraSenderAccountNo: online ? (extra?.senderAccountNo ?? null) : null,
        },
        em,
      );
      for (const line of priced.returned) {
        await exchangeItems.create(
          sale.branchId,
          actor.userId,
          {
            saleExchangeId: created.id,
            direction: 'returned',
            productId: line.productId,
            qty: toQuantity(line.qty),
            unitPrice: line.unitPrice,
            serials: normalizeSerials(
              input.returned.find((i) => i.productId === line.productId)?.serials ?? [],
            ),
          },
          em,
        );
      }
      for (const line of priced.given) {
        await exchangeItems.create(
          sale.branchId,
          actor.userId,
          {
            saleExchangeId: created.id,
            direction: 'given',
            productId: line.productId,
            qty: toQuantity(line.qty),
            unitPrice: line.unitPrice,
            serials: [],
          },
          em,
        );
      }
      const dto = toExchangeDto(await getExchange(null, created.id, em));
      await audit(actor, created, 'create', em, null, dto);
      return dto;
    });
  },

  async list(branchId: string | null, query: ExchangeListQuery) {
    const qb = detailed(branchId);
    if (query.status) qb.andWhere('ex.status = :status', { status: query.status });
    if (query.saleId) qb.andWhere('ex.saleId = :saleId', { saleId: query.saleId });
    if (query.from) qb.andWhere('ex.date >= :from', { from: query.from });
    if (query.to) qb.andWhere('ex.date <= :to', { to: query.to });
    if (query.search) {
      qb.andWhere(
        '(ex.exchangeNo ILIKE :term OR sale.invoiceNo ILIKE :term OR newSale.invoiceNo ILIKE :term OR patient.name ILIKE :term OR patient.phoneNormalized LIKE :phone)',
        { term: `%${escapeLike(query.search)}%`, phone: phoneLike(query.search) },
      );
    }
    const { items, meta } = await paginate(
      qb,
      { ...query, search: undefined },
      { sortMap: { date: 'ex.date', createdAt: 'ex.createdAt', exchangeNo: 'ex.exchangeNo' } },
    );
    return { items: items.map(toExchangeDto), meta };
  },

  async get(branchId: string | null, id: string) {
    return toExchangeDto(await getExchange(branchId, id));
  },

  async approve(actor: Actor, id: string, note?: string | null) {
    return withTransaction(async (em) => {
      const record = await getExchange(null, id, em);
      const sale = await lockSale(em, record.saleId);
      if (record.status !== 'pending_approval') {
        throw AppError.conflict(`${record.exchangeNo} was already ${record.status.replace('_', ' ')}`);
      }
      assertExchangeable(sale);
      const returnedItems = (record.items ?? []).filter((i) => i.direction === 'returned' && !i.deletedAt);
      const givenItems = (record.items ?? []).filter((i) => i.direction === 'given' && !i.deletedAt);
      const priced = await salesService.priceProducts(
        sale.branchId,
        givenItems.map((i) => ({ productId: i.productId, qty: new Decimal(i.qty).toString() })),
        em,
      );
      const givenNow = toMoney(priced.reduce((sum, p) => sum.plus(p.qty.times(p.unitPrice)), new Decimal(0)));
      if (!givenNow.equals(record.givenValue)) {
        throw AppError.conflict(
          `The price of the new products changed (${money(record.givenValue)} then, ${money(givenNow)} now). Delete ${record.exchangeNo} and make it again.`,
        );
      }
      const act: Actor = { ...actor, branchId: sale.branchId };
      const settlement = settlementOf(record);
      const date = today();
      const exchangeNote = `Exchange ${record.exchangeNo}: ${record.note}`;
      const saleReturn = await returnsService.create(
        act,
        sale.branchId,
        {
          saleId: sale.id,
          date,
          reason: 'exchange',
          note: exchangeNote,
          items: returnedItems.map((i) => ({
            productId: i.productId,
            qty: new Decimal(i.qty).toString(),
            ...(i.serials?.length ? { serials: i.serials } : {}),
          })),
          ...(settlement.refund.greaterThan(0)
            ? {
                refund: {
                  amount: money(settlement.refund),
                  method: record.method,
                  accountSheetId: record.accountSheetId,
                  date,
                },
              }
            : {}),
        },
        em,
      );
      const payments = [
        ...(settlement.transfer.greaterThan(0)
          ? [
              {
                method: record.method,
                amount: money(settlement.transfer),
                date,
                accountSheetId: record.accountSheetId,
              },
            ]
          : []),
        ...(settlement.extra.greaterThan(0) && record.extraMethod && record.extraAccountSheetId
          ? [
              {
                method: record.extraMethod,
                amount: money(settlement.extra),
                date,
                accountSheetId: record.extraAccountSheetId,
                senderBank: record.extraSenderBank,
                senderAccountTitle: record.extraSenderAccountTitle,
                senderAccountNo: record.extraSenderAccountNo,
              },
            ]
          : []),
      ];
      const newSale = await salesService.create(
        act,
        sale.branchId,
        {
          patientId: sale.patientId,
          ...(sale.doctorRecorded ? { doctorId: sale.doctorId } : {}),
          date,
          saleType: sale.saleType,
          city: sale.city,
          note: `${exchangeNote} (in place of ${sale.invoiceNo})`.slice(0, 2000),
          items: givenItems.map((i) => ({ productId: i.productId, qty: new Decimal(i.qty).toString() })),
          payments,
        },
        [],
        {
          manager: em,
          preApprovedPayments: settlement.transfer.greaterThan(0) ? [0] : [],
        },
      );
      await repo(SaleExchange, em).update(
        { id },
        {
          status: 'approved',
          decidedBy: actor.userId,
          decidedAt: new Date(),
          decisionNote: note ?? null,
          saleReturnId: saleReturn.id,
          newSaleId: newSale.id,
          updatedBy: actor.userId,
        },
      );
      const saved = await getExchange(null, id, em);
      await audit(
        act,
        saved,
        'approve',
        em,
        { status: record.status },
        { status: 'approved', saleReturnId: saleReturn.id, newSaleId: newSale.id, note: note ?? null },
      );
      return toExchangeDto(saved);
    });
  },

  async reject(actor: Actor, id: string, note?: string | null) {
    if (!note) throw AppError.badRequest('Write why the exchange is rejected');
    return withTransaction(async (em) => {
      const record = await getExchange(null, id, em);
      await lockSale(em, record.saleId);
      if (record.status !== 'pending_approval') {
        throw AppError.conflict(`${record.exchangeNo} was already ${record.status.replace('_', ' ')}`);
      }
      await repo(SaleExchange, em).update(
        { id },
        {
          status: 'rejected',
          decidedBy: actor.userId,
          decidedAt: new Date(),
          decisionNote: note,
          updatedBy: actor.userId,
        },
      );
      const saved = await getExchange(null, id, em);
      await audit(actor, saved, 'reject', em, { status: record.status }, { status: 'rejected', note });
      return toExchangeDto(saved);
    });
  },

  async remove(actor: Actor, branchId: string, id: string) {
    await withTransaction(async (em) => {
      const record = await getExchange(branchId, id, em);
      if (record.status !== 'pending_approval') {
        throw AppError.conflict('Only an exchange still waiting for approval can be deleted');
      }
      const before = toExchangeDto(record);
      for (const item of record.items ?? []) await exchangeItems.softDelete(item, actor.userId, em);
      await exchanges.softDelete(record, actor.userId, em);
      await audit(actor, record, 'delete', em, before);
    });
  },
};
