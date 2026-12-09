import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PaymentApproverRole1797000800000 implements MigrationInterface {
  name = 'PaymentApproverRole1797000800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."staff_role" ADD VALUE IF NOT EXISTS 'payment_approver'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "staff_profiles" SET "role" = 'accountant' WHERE "role"::text = 'payment_approver'`,
    );
  }
}
