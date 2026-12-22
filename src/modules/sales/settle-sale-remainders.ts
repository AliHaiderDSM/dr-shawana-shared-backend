import { type DataSource } from 'typeorm';
import { Decimal, toMoney } from '../../database/transformers';
import { auditService } from '../audit/audit.service';

export interface SettleOptions {
  invoices: string[];
  maxRemaining: string;
  apply: boolean;
}

export interface SettleRow {
  invoiceNo: string;
  total: string;
  received: string;
  remaining: string;
  result: 'settled' | 'would settle' | 'skipped';
  reason?: string;
}

interface SaleRow {
  id: string;
  branchId: string;
  invoiceNo: string;
  paymentStatus: string;
  subtotal: string;
  discountAmount: string;
  discountPercent: string;
  total: string;
  received: string;
  remaining: string;
}

function skipReason(sale: SaleRow, max: Decimal) {
  const remaining = new Decimal(sale.remaining);
  if (sale.paymentStatus !== 'partial') return `payment status is ${sale.paymentStatus}`;
  if (remaining.lte(0)) return 'nothing is left to pay';
  if (remaining.gt(max)) return `Rs ${sale.remaining} left is more than Rs ${toMoney(max).toFixed(2)}`;
  return null;
}

export async function settleSaleRemainders(dataSource: DataSource, options: SettleOptions) {
  const max = new Decimal(options.maxRemaining);
  const wanted = [...new Set(options.invoices.map((i) => i.trim().toUpperCase()).filter(Boolean))];
  return dataSource.transaction(async (em) => {
    const sales = (await em.query(
      `SELECT id, branch_id AS "branchId", invoice_no AS "invoiceNo", payment_status::text AS "paymentStatus",
              subtotal::text, discount_amount::text AS "discountAmount", discount_percent::text AS "discountPercent",
              total::text, received::text, remaining::text
         FROM sales
        WHERE deleted_at IS NULL AND upper(invoice_no) = ANY($1::text[])
        ORDER BY invoice_no
        FOR UPDATE`,
      [wanted],
    )) as SaleRow[];
    const found = new Set(sales.map((s) => s.invoiceNo.toUpperCase()));
    const rows: SettleRow[] = wanted
      .filter((invoice) => !found.has(invoice))
      .map((invoice) => ({
        invoiceNo: invoice,
        total: '',
        received: '',
        remaining: '',
        result: 'skipped',
        reason: 'invoice not found',
      }));
    for (const sale of sales) {
      const base = {
        invoiceNo: sale.invoiceNo,
        total: sale.total,
        received: sale.received,
        remaining: sale.remaining,
      };
      const reason = skipReason(sale, max);
      if (reason) {
        rows.push({ ...base, result: 'skipped', reason });
        continue;
      }
      if (!options.apply) {
        rows.push({ ...base, result: 'would settle' });
        continue;
      }
      const subtotal = new Decimal(sale.subtotal);
      const discountAmount = toMoney(new Decimal(sale.discountAmount).plus(sale.remaining));
      const discountPercent = subtotal.isZero()
        ? new Decimal(0)
        : Decimal.min(100, discountAmount.div(subtotal).times(100).toDecimalPlaces(2));
      const total = toMoney(new Decimal(sale.total).minus(sale.remaining));
      await em.query(
        `UPDATE sales
            SET discount_amount = $2, discount_percent = $3, total = $4, remaining = 0,
                payment_status = 'paid', updated_at = now()
          WHERE id = $1`,
        [sale.id, discountAmount.toFixed(2), discountPercent.toFixed(2), total.toFixed(2)],
      );
      await auditService.record(
        {
          actor: null,
          branchId: sale.branchId,
          action: 'settle_remainder',
          entity: 'sale',
          entityId: sale.id,
          before: {
            discountAmount: sale.discountAmount,
            discountPercent: sale.discountPercent,
            total: sale.total,
            remaining: sale.remaining,
            paymentStatus: sale.paymentStatus,
          },
          after: {
            discountAmount: discountAmount.toFixed(2),
            discountPercent: discountPercent.toFixed(2),
            total: total.toFixed(2),
            remaining: '0.00',
            paymentStatus: 'paid',
          },
        },
        em,
      );
      rows.push({ ...base, result: 'settled' });
    }
    return rows;
  });
}
