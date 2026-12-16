import type { MigrationInterface, QueryRunner } from 'typeorm';

const NEW_TESTS = ['progesterone', 'lh', 'shbg', 'prolactin', 'amh', 'cortisol'];

export class HormonePanelUnits1797001500000 implements MigrationInterface {
  name = 'HormonePanelUnits1797001500000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const test of NEW_TESTS) {
      await queryRunner.query(`ALTER TYPE "blood_test" ADD VALUE IF NOT EXISTS '${test}'`);
    }
    await queryRunner.query(`ALTER TABLE "blood_work_results" ADD "qualifier" character varying(1)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "blood_work_results" DROP COLUMN "qualifier"`);
  }
}
