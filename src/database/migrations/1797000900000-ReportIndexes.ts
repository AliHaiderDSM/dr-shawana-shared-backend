import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ReportIndexes1797000900000 implements MigrationInterface {
  name = 'ReportIndexes1797000900000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "IDX_sales_online_fulfillment" ON "sales" ("fulfillment_branch_id", "date") WHERE "sale_type" = 'online' AND "deleted_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_appointments_branch_date" ON "appointments" ("branch_id", "date") WHERE "deleted_at" IS NULL AND "repeat_no" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_appointment_payments_appt_date" ON "appointment_payments" ("appointment_id", "date") WHERE "deleted_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_appointment_refunds_appt_date" ON "appointment_refunds" ("appointment_id", "date") WHERE "deleted_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_appointment_refunds_appt_date"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_appointment_payments_appt_date"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_appointments_branch_date"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_sales_online_fulfillment"`);
  }
}
