import { type Decimal } from 'decimal.js';
import { Check, Column, Entity, Index, JoinColumn, ManyToOne, OneToMany } from 'typeorm';
import { BranchScopedEntity } from '../../database/branch-scoped.entity';
import { moneyColumn } from '../../database/transformers';
import { AccountSheet } from '../accounts/account-sheet.entity';
import { PAYMENT_METHODS, type PaymentMethod } from '../appointments/appointment-payment.entity';
import { Sale } from '../sales/sale.entity';
import { SaleExchangeItem } from './sale-exchange-item.entity';
import { SaleReturn } from './sale-return.entity';

export const EXCHANGE_STATUSES = ['pending_approval', 'approved', 'rejected'] as const;
export type ExchangeStatus = (typeof EXCHANGE_STATUSES)[number];

@Entity('sale_exchanges')
@Index('UQ_sale_exchanges_sale_seq', ['saleId', 'exchangeSeq'], { unique: true })
@Index('IDX_sale_exchanges_branch_date', ['branchId', 'date'])
@Check('CHK_sale_exchanges_status', `"status" IN ('pending_approval', 'approved', 'rejected')`)
@Check('CHK_sale_exchanges_extra', `("extra_method" IS NULL) = ("extra_account_sheet_id" IS NULL)`)
export class SaleExchange extends BranchScopedEntity {
  @Column({ name: 'exchange_seq', type: 'integer' })
  exchangeSeq: number;

  @Index('IDX_sale_exchanges_exchange_no')
  @Column({ name: 'exchange_no', type: 'varchar', length: 40 })
  exchangeNo: string;

  @Index('IDX_sale_exchanges_sale')
  @Column({ name: 'sale_id', type: 'uuid' })
  saleId: string;

  @ManyToOne(() => Sale, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'sale_id', foreignKeyConstraintName: 'FK_sale_exchanges_sale' })
  sale?: Sale;

  @Column({ type: 'date' })
  date: string;

  @Column({ type: 'text' })
  note: string;

  @Index('IDX_sale_exchanges_status')
  @Column({ type: 'varchar', length: 20, default: 'pending_approval' })
  status: ExchangeStatus;

  @Column({ ...moneyColumn(), name: 'returned_value' })
  returnedValue: Decimal;

  @Column({ ...moneyColumn(), name: 'given_value' })
  givenValue: Decimal;

  @Column({ type: 'enum', enum: PAYMENT_METHODS, enumName: 'payment_method' })
  method: PaymentMethod;

  @Column({ name: 'account_sheet_id', type: 'uuid' })
  accountSheetId: string;

  @ManyToOne(() => AccountSheet, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'account_sheet_id', foreignKeyConstraintName: 'FK_sale_exchanges_account_sheet' })
  accountSheet?: AccountSheet;

  @Column({ name: 'refund_difference', type: 'boolean', default: false })
  refundDifference: boolean;

  @Column({
    name: 'extra_method',
    type: 'enum',
    enum: PAYMENT_METHODS,
    enumName: 'payment_method',
    nullable: true,
  })
  extraMethod: PaymentMethod | null;

  @Column({ name: 'extra_account_sheet_id', type: 'uuid', nullable: true })
  extraAccountSheetId: string | null;

  @ManyToOne(() => AccountSheet, { onDelete: 'RESTRICT' })
  @JoinColumn({
    name: 'extra_account_sheet_id',
    foreignKeyConstraintName: 'FK_sale_exchanges_extra_account_sheet',
  })
  extraAccountSheet?: AccountSheet | null;

  @Column({ name: 'extra_sender_bank', type: 'varchar', length: 150, nullable: true })
  extraSenderBank: string | null;

  @Column({ name: 'extra_sender_account_title', type: 'varchar', length: 150, nullable: true })
  extraSenderAccountTitle: string | null;

  @Column({ name: 'extra_sender_account_no', type: 'varchar', length: 100, nullable: true })
  extraSenderAccountNo: string | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;

  @Column({ name: 'decision_note', type: 'text', nullable: true })
  decisionNote: string | null;

  @Index('IDX_sale_exchanges_sale_return')
  @Column({ name: 'sale_return_id', type: 'uuid', nullable: true })
  saleReturnId: string | null;

  @ManyToOne(() => SaleReturn, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'sale_return_id', foreignKeyConstraintName: 'FK_sale_exchanges_sale_return' })
  saleReturn?: SaleReturn | null;

  @Index('IDX_sale_exchanges_new_sale')
  @Column({ name: 'new_sale_id', type: 'uuid', nullable: true })
  newSaleId: string | null;

  @ManyToOne(() => Sale, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'new_sale_id', foreignKeyConstraintName: 'FK_sale_exchanges_new_sale' })
  newSale?: Sale | null;

  @OneToMany(() => SaleExchangeItem, (item) => item.exchange)
  items?: SaleExchangeItem[];
}
