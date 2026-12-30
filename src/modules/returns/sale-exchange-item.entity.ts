import { type Decimal } from 'decimal.js';
import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BranchScopedEntity } from '../../database/branch-scoped.entity';
import { moneyColumn, quantityColumn } from '../../database/transformers';
import { Product } from '../products/product.entity';
import { SaleExchange } from './sale-exchange.entity';

export const EXCHANGE_DIRECTIONS = ['returned', 'given'] as const;
export type ExchangeDirection = (typeof EXCHANGE_DIRECTIONS)[number];

@Entity('sale_exchange_items')
@Check('CHK_sale_exchange_items_qty', `"qty" > 0`)
@Check('CHK_sale_exchange_items_direction', `"direction" IN ('returned', 'given')`)
export class SaleExchangeItem extends BranchScopedEntity {
  @Index('IDX_sale_exchange_items_exchange')
  @Column({ name: 'sale_exchange_id', type: 'uuid' })
  saleExchangeId: string;

  @ManyToOne(() => SaleExchange, (e) => e.items, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'sale_exchange_id', foreignKeyConstraintName: 'FK_sale_exchange_items_exchange' })
  exchange?: SaleExchange;

  @Column({ type: 'varchar', length: 10 })
  direction: ExchangeDirection;

  @Index('IDX_sale_exchange_items_product')
  @Column({ name: 'product_id', type: 'uuid' })
  productId: string;

  @ManyToOne(() => Product, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'product_id', foreignKeyConstraintName: 'FK_sale_exchange_items_product' })
  product?: Product;

  @Column(quantityColumn())
  qty: Decimal;

  @Column({ ...moneyColumn(), name: 'unit_price' })
  unitPrice: Decimal;

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  serials: string[];
}
