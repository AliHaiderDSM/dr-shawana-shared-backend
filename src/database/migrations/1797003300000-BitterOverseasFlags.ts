import type { MigrationInterface, QueryRunner } from 'typeorm';

const BEFORE =
  "'celebrity', 'male_patient', 'transgender', 'cancer_survivor', 'medical_professional', 'vip', 'complex_case', 'challenging', 'serious', 'moderate', 'mild', 'follow_up'";
const ADDED = "'bitter', 'overseas'";

export class BitterOverseasFlags1797003300000 implements MigrationInterface {
  name = 'BitterOverseasFlags1797003300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "consultations" DROP CONSTRAINT "CHK_consultations_category"`);
    await queryRunner.query(
      `ALTER TABLE "consultations" ADD CONSTRAINT "CHK_consultations_category" CHECK ("category" IS NULL OR "category" IN (${BEFORE}, ${ADDED}))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "consultations" SET "category" = NULL WHERE "category" IN (${ADDED})`);
    await queryRunner.query(`ALTER TABLE "consultations" DROP CONSTRAINT "CHK_consultations_category"`);
    await queryRunner.query(
      `ALTER TABLE "consultations" ADD CONSTRAINT "CHK_consultations_category" CHECK ("category" IS NULL OR "category" IN (${BEFORE}))`,
    );
  }
}
