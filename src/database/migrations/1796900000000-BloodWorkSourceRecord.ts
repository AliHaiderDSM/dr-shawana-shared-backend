import type { MigrationInterface, QueryRunner } from 'typeorm';

export class BloodWorkSourceRecord1796900000000 implements MigrationInterface {
  name = 'BloodWorkSourceRecord1796900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "blood_work_results" ADD "source_record_id" uuid`);
    await queryRunner.query(
      `CREATE INDEX "IDX_blood_work_results_source_record" ON "blood_work_results" ("source_record_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "IDX_blood_work_results_source_record"`);
    await queryRunner.query(`ALTER TABLE "blood_work_results" DROP COLUMN "source_record_id"`);
  }
}
