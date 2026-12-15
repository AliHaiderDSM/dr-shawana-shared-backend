import { Decimal, toMoney, type DecimalInput } from '../../database/transformers';
import { type PaymentStatus } from './sale.entity';

export interface PricedLine {
  qty: DecimalInput;
  unitPrice: DecimalInput;
  discountPercent?: DecimalInput;
}

export interface DiscountChoice {
  autoDiscount?: boolean;
  discountPercent?: DecimalInput;
  keptDiscount?: { subtotal: DecimalInput; amount: DecimalInput };
}

export function lineDiscount(line: PricedLine) {
  const gross = new Decimal(line.qty).times(line.unitPrice);
  return toMoney(gross.times(line.discountPercent ?? 0).div(100));
}

export function lineTotal(line: PricedLine) {
  return toMoney(new Decimal(line.qty).times(line.unitPrice).minus(lineDiscount(line)));
}

export function saleTotals(
  lines: PricedLine[],
  received: DecimalInput,
  discount: DiscountChoice,
  awaitingApproval = false,
  charge: DecimalInput = 0,
) {
  const subtotal = toMoney(lines.reduce((sum, l) => sum.plus(lineTotal(l)), new Decimal(0)));
  const deliveryCharge = toMoney(charge);
  const paid = toMoney(received);
  const unpaid = Decimal.min(subtotal, Decimal.max(0, subtotal.plus(deliveryCharge).minus(paid)));
  let discountPercent: Decimal;
  let discountAmount: Decimal;
  if (discount.autoDiscount) {
    discountAmount = toMoney(unpaid);
    discountPercent = subtotal.isZero()
      ? new Decimal(0)
      : discountAmount.div(subtotal).times(100).toDecimalPlaces(2);
  } else if (discount.keptDiscount && subtotal.eq(discount.keptDiscount.subtotal)) {
    discountAmount = toMoney(Decimal.min(new Decimal(discount.keptDiscount.amount), unpaid));
    discountPercent = subtotal.isZero()
      ? new Decimal(0)
      : discountAmount.div(subtotal).times(100).toDecimalPlaces(2);
  } else {
    discountPercent = new Decimal(discount.discountPercent ?? 0).toDecimalPlaces(2);
    discountAmount = toMoney(subtotal.times(discountPercent).div(100));
  }
  const total = toMoney(subtotal.minus(discountAmount).plus(deliveryCharge));
  const remaining = toMoney(total.minus(paid));
  const totalQty = lines.reduce((sum, l) => sum.plus(l.qty), new Decimal(0));
  const paymentStatus: PaymentStatus = awaitingApproval
    ? 'awaiting_approval'
    : paid.lte(0) && total.gt(0)
      ? 'unpaid'
      : remaining.gt(0)
        ? 'partial'
        : 'paid';
  return {
    totalQty: totalQty.toFixed(3),
    subtotal,
    discountPercent: discountPercent.toFixed(2),
    discountAmount,
    deliveryCharge,
    total,
    received: paid,
    remaining,
    paymentStatus,
  };
}
