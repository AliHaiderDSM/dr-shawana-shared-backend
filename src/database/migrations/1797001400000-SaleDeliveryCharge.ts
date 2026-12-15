import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SaleDeliveryCharge1797001400000 implements MigrationInterface {
  name = 'SaleDeliveryCharge1797001400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sales" ADD "delivery_charge" numeric(12,2) NOT NULL DEFAULT '0'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sales" DROP COLUMN "delivery_charge"`);
  }
}
