import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ConsultationPatientFlags1797002800000 implements MigrationInterface {
  name = 'ConsultationPatientFlags1797002800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "consultations" ADD "loyal_patient" boolean NOT NULL DEFAULT false`);
    await queryRunner.query(`ALTER TABLE "consultations" ADD "affordability" character varying(30)`);
    await queryRunner.query(`ALTER TABLE "consultations" ADD "unaffordable_item" character varying(30)`);
    await queryRunner.query(`ALTER TABLE "consultations" ADD "financial_assistance" character varying(20)`);
    await queryRunner.query(
      `ALTER TABLE "consultations" ADD CONSTRAINT "CHK_consultations_affordability" CHECK ("affordability" IS NULL OR "affordability" IN ('no_budget_constraints', 'limited_budget', 'unable_to_afford'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "consultations" ADD CONSTRAINT "CHK_consultations_unaffordable_item" CHECK ("unaffordable_item" IS NULL OR ("affordability" = 'unable_to_afford' AND "unaffordable_item" IN ('medication', 'follow_up_appointment', 'skincare', 'supplements')))`,
    );
    await queryRunner.query(
      `ALTER TABLE "consultations" ADD CONSTRAINT "CHK_consultations_financial_assistance" CHECK ("financial_assistance" IS NULL OR "financial_assistance" IN ('off_25', 'off_50', 'complimentary'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "consultations" DROP CONSTRAINT "CHK_consultations_financial_assistance"`,
    );
    await queryRunner.query(
      `ALTER TABLE "consultations" DROP CONSTRAINT "CHK_consultations_unaffordable_item"`,
    );
    await queryRunner.query(`ALTER TABLE "consultations" DROP CONSTRAINT "CHK_consultations_affordability"`);
    await queryRunner.query(`ALTER TABLE "consultations" DROP COLUMN "financial_assistance"`);
    await queryRunner.query(`ALTER TABLE "consultations" DROP COLUMN "unaffordable_item"`);
    await queryRunner.query(`ALTER TABLE "consultations" DROP COLUMN "affordability"`);
    await queryRunner.query(`ALTER TABLE "consultations" DROP COLUMN "loyal_patient"`);
  }
}
