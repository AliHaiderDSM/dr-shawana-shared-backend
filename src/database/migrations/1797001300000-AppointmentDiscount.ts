import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AppointmentDiscount1797001300000 implements MigrationInterface {
  name = 'AppointmentDiscount1797001300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "appointments" ADD "discount_amount" numeric(12,2) NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointments" ADD "discount_percent" numeric(5,2) NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(`CREATE TYPE "public"."discount_request_purpose" AS ENUM('sale', 'appointment')`);
    await queryRunner.query(
      `ALTER TABLE "discount_requests" ADD "purpose" "public"."discount_request_purpose" NOT NULL DEFAULT 'sale'`,
    );
    await queryRunner.query(`ALTER TABLE "discount_requests" ADD "appointment_id" uuid`);
    await queryRunner.query(
      `CREATE INDEX "IDX_b7b7addfb45347564df2ec495c" ON "discount_requests" ("appointment_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "discount_requests" ADD CONSTRAINT "FK_b7b7addfb45347564df2ec495cc" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "discount_requests" DROP CONSTRAINT "FK_b7b7addfb45347564df2ec495cc"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_b7b7addfb45347564df2ec495c"`);
    await queryRunner.query(`ALTER TABLE "discount_requests" DROP COLUMN "appointment_id"`);
    await queryRunner.query(`ALTER TABLE "discount_requests" DROP COLUMN "purpose"`);
    await queryRunner.query(`DROP TYPE "public"."discount_request_purpose"`);
    await queryRunner.query(`ALTER TABLE "appointments" DROP COLUMN "discount_percent"`);
    await queryRunner.query(`ALTER TABLE "appointments" DROP COLUMN "discount_amount"`);
  }
}
