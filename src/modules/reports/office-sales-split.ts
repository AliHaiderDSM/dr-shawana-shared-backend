import { Decimal, toMoney } from '../../database/transformers';

export interface AttributedSale {
  branch: string;
  amount: string;
  doctors: { id: string; name: string }[];
}

export function splitOfficeSales(sales: AttributedSale[], shownDoctorIds: ReadonlySet<string>) {
  let other = new Decimal(0);
  let shared = new Decimal(0);
  const parts = new Map<string | null, Decimal>();
  for (const sale of sales) {
    const shownCount = sale.doctors.filter((d) => shownDoctorIds.has(d.id)).length;
    if (shownCount > 0) {
      shared = shared.plus(new Decimal(sale.amount).times(shownCount - 1));
      continue;
    }
    const label = sale.doctors.map((d) => d.name).join(' / ') || null;
    other = other.plus(sale.amount);
    parts.set(label, (parts.get(label) ?? new Decimal(0)).plus(sale.amount));
  }
  return {
    amount: toMoney(other),
    sharedAmount: toMoney(shared),
    parts: [...parts]
      .filter(([, amount]) => !amount.isZero())
      .sort(([, a], [, b]) => b.comparedTo(a))
      .map(([doctor, amount]) => ({ doctor, amount: toMoney(amount) })),
  };
}
