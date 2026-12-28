import type { MigrationInterface, QueryRunner } from 'typeorm';

export class BatchEarlyDispatch1797003000000 implements MigrationInterface {
  name = 'BatchEarlyDispatch1797003000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "product_batches" ADD "early_dispatch_at" TIMESTAMP WITH TIME ZONE`);
    await queryRunner.query(`ALTER TABLE "product_batches" ADD "early_dispatch_by" uuid`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "product_batches" DROP COLUMN "early_dispatch_by"`);
    await queryRunner.query(`ALTER TABLE "product_batches" DROP COLUMN "early_dispatch_at"`);
  }
}
