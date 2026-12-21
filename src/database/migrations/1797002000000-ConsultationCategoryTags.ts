import type { MigrationInterface, QueryRunner } from 'typeorm';

const NEW =
  "'celebrity', 'male_patient', 'transgender', 'cancer_survivor', 'medical_professional', 'vip', 'complex_case', 'challenging'";
const OLD = "'serious', 'moderate', 'mild', 'follow_up'";

export class ConsultationCategoryTags1797002000000 implements MigrationInterface {
  name = 'ConsultationCategoryTags1797002000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "consultations" DROP CONSTRAINT "CHK_consultations_category"`);
    await queryRunner.query(
      `ALTER TABLE "consultations" ADD CONSTRAINT "CHK_consultations_category" CHECK ("category" IS NULL OR "category" IN (${NEW}, ${OLD}))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "consultations" SET "category" = NULL WHERE "category" IN (${NEW})`);
    await queryRunner.query(`ALTER TABLE "consultations" DROP CONSTRAINT "CHK_consultations_category"`);
    await queryRunner.query(
      `ALTER TABLE "consultations" ADD CONSTRAINT "CHK_consultations_category" CHECK ("category" IS NULL OR "category" IN (${OLD}))`,
    );
  }
}
