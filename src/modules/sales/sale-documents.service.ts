import { In, type SelectQueryBuilder } from 'typeorm';
import { toQuantity } from '../../database/transformers';
import { repo } from '../../database/transaction';
import { AppError } from '../../lib/errors';
import { DEFAULT_PAGE_SIZE, pageMeta } from '../../lib/pagination';
import { Branch } from '../branches/branch.entity';
import { companyService } from '../company/company.service';
import { Patient } from '../patients/patient.entity';
import { Sale } from './sale.entity';
import { salesService, toSalePaymentDto } from './sales.service';
import { type DeliverySlipsQuery } from './sales.schemas';

async function header(branchId: string) {
  const [company, branch] = await Promise.all([
    companyService.get().catch(() => null),
    repo(Branch).findOneBy({ id: branchId }),
  ]);
  if (!branch) throw AppError.notFound('Branch');
  return {
    company: company
      ? {
          name: company.name,
          phone: company.phone,
          email: company.email,
          address: company.address,
          logoPath: company.logoPath,
        }
      : null,
    branch: {
      id: branch.id,
      name: branch.name,
      code: branch.code,
      city: branch.city,
      address: branch.address,
      phone: branch.phone,
    },
  };
}

const PRINTED_NUMBER = `CAST(substring(sale.invoiceNo from '[0-9]+$') AS bigint)`;

export const saleDocumentsService = {
  async bill(branchId: string, id: string) {
    const sale = await salesService.getOrderRecord(branchId, id);
    const patient = await repo(Patient).findOneBy({ id: sale.patientId });
    const dto = salesService.toDto(sale);
    const payments = (sale.payments ?? []).map(toSalePaymentDto);
    return {
      ...(await header(sale.branchId)),
      customer: patient
        ? {
            patientNo: patient.patientNo,
            name: patient.name,
            phone: patient.phone,
            address: patient.address,
            city: patient.city,
          }
        : null,
      sale: {
        invoiceNo: dto.invoiceNo,
        date: dto.date,
        saleType: dto.saleType,
        city: dto.city,
        totalQty: dto.totalQty,
        subtotal: dto.subtotal,
        discountPercent: dto.discountPercent,
        discountAmount: dto.discountAmount,
        deliveryCharge: dto.deliveryCharge,
        total: dto.total,
        received: dto.received,
        remaining: dto.remaining,
        paymentStatus: dto.paymentStatus,
        note: dto.note,
      },
      items: dto.items.map((i, index) => ({
        sr: index + 1,
        product: i.product?.name ?? '',
        bundle: i.bundle?.name ?? null,
        qty: i.qty,
        unitPrice: i.unitPrice,
        discountPercent: i.discountPercent,
        discountAmount: i.discountAmount,
        lineTotal: i.lineTotal,
      })),
      payments: {
        cash: payments.filter((p) => p.method === 'cash'),
        online: payments.filter((p) => p.method === 'online'),
      },
    };
  },

  async deliverySlips(branchId: string | null, query: DeliverySlipsQuery) {
    const from = query.from;
    const to = query.to ?? from;
    const viewer = branchId ? await repo(Branch).findOneBy({ id: branchId }) : null;
    const filtered = (qb: SelectQueryBuilder<Sale>) => {
      qb.andWhere("(sale.deliveryStatus IS NULL OR sale.deliveryStatus <> 'cancelled')");
      if (viewer?.kind === 'dispatch') qb.andWhere('sale.fulfillmentBranchId = :branchId', { branchId });
      else if (branchId) qb.andWhere('sale.branchId = :branchId', { branchId });
      if (query.saleIds) qb.andWhere('sale.id IN (:...saleIds)', { saleIds: query.saleIds });
      if (query.patientId) qb.andWhere('sale.patientId = :patientId', { patientId: query.patientId });
      if (query.saleType) qb.andWhere('sale.saleType = :saleType', { saleType: query.saleType });
      const dateColumn =
        query.dateBy === 'dispatched'
          ? "COALESCE(sale.dispatchedOn, CASE WHEN sale.saleType = 'office' THEN sale.date END)"
          : 'sale.date';
      if (from) qb.andWhere(`${dateColumn} >= :from`, { from });
      if (to) qb.andWhere(`${dateColumn} <= :to`, { to });
      if (query.invoiceFrom)
        qb.andWhere(`${PRINTED_NUMBER} >= :invoiceFrom`, { invoiceFrom: query.invoiceFrom });
      if (query.invoiceTo) qb.andWhere(`${PRINTED_NUMBER} <= :invoiceTo`, { invoiceTo: query.invoiceTo });
      return qb;
    };
    const listed = filtered(
      repo(Sale)
        .createQueryBuilder('sale')
        .leftJoinAndSelect('sale.patient', 'patient')
        .leftJoinAndSelect('sale.branch', 'branch')
        .leftJoinAndSelect('sale.items', 'item', 'item.deletedAt IS NULL')
        .leftJoinAndSelect('item.product', 'product'),
    )
      .addSelect(PRINTED_NUMBER, 'printed_no')
      .orderBy('printed_no', 'DESC')
      .addOrderBy('sale.date', 'DESC')
      .addOrderBy('sale.createdAt', 'DESC')
      .addOrderBy('sale.id', 'ASC');
    const size = query.pageSize ?? DEFAULT_PAGE_SIZE;
    const [rows, total] = query.page
      ? await listed
          .skip((query.page - 1) * size)
          .take(size)
          .getManyAndCount()
      : [await listed.getMany(), 0];
    const summary = query.page
      ? ((await filtered(repo(Sale).createQueryBuilder('sale'))
          .select('COALESCE(SUM(sale.totalQty), 0)::text', 'totalQty')
          .getRawOne()) as { totalQty: string } | undefined)
      : undefined;
    const company = await companyService.get().catch(() => null);
    const fulfillers = new Map(
      (
        await repo(Branch).findBy({
          id: In([...new Set(rows.flatMap((r) => (r.fulfillmentBranchId ? [r.fulfillmentBranchId] : [])))]),
        })
      ).map((b) => [b.id, b]),
    );
    const senderOf = (branch: Branch | undefined) => ({
      name: company?.name ?? branch?.name ?? '',
      phone: branch?.phone ?? company?.phone ?? null,
      city: branch?.city ?? '',
      address: branch?.address ?? company?.address ?? null,
    });
    return {
      logoPath: company?.logoPath ?? null,
      slipsPerPage: 2,
      ...(query.page
        ? {
            meta: pageMeta({ page: query.page, pageSize: size }, total),
            totalQty: toQuantity(summary?.totalQty ?? 0),
          }
        : {}),
      slips: rows.map((sale) => ({
        saleId: sale.id,
        invoiceNo: sale.invoiceNo,
        date: sale.date,
        dispatchedOn: sale.dispatchedOn ?? (sale.saleType === 'office' ? sale.date : null),
        saleType: sale.saleType,
        branch: sale.branch ? { code: sale.branch.code, name: sale.branch.name } : null,
        to: {
          name: sale.patient?.name ?? '',
          phone: sale.patient?.phone ?? '',
          city: sale.patient?.city ?? sale.patientCity,
          address: sale.patient?.address ?? null,
        },
        items: (sale.items ?? []).map((i) => ({
          productId: i.productId,
          name: i.product?.name ?? '',
          qty: i.qty,
        })),
        from: senderOf(sale.fulfillmentBranchId ? fulfillers.get(sale.fulfillmentBranchId) : sale.branch),
      })),
    };
  },
};
