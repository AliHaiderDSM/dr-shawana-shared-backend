import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ConsultationCategory1797001800000 implements MigrationInterface {
  name = 'ConsultationCategory1797001800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "consultations" ADD "category" character varying(20)`);
    await queryRunner.query(
      `ALTER TABLE "consultations" ADD CONSTRAINT "CHK_consultations_category" CHECK ("category" IS NULL OR "category" IN ('serious', 'moderate', 'mild', 'follow_up'))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_consultations_category" ON "consultations" ("category")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_consultations_category"`);
    await queryRunner.query(`ALTER TABLE "consultations" DROP CONSTRAINT "CHK_consultations_category"`);
    await queryRunner.query(`ALTER TABLE "consultations" DROP COLUMN "category"`);
  }
}
