import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AskDoctorRequests1797003100000 implements MigrationInterface {
  name = 'AskDoctorRequests1797003100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "patient_request_category" ADD VALUE IF NOT EXISTS 'ask_doctor'`);
    await queryRunner.query(`ALTER TABLE "branches" ADD "doctor_questions" boolean NOT NULL DEFAULT false`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_branches_doctor_questions" ON "branches" ("doctor_questions") WHERE "doctor_questions" AND "deleted_at" IS NULL`,
    );
    await queryRunner.query(
      `UPDATE "branches" SET "doctor_questions" = true
        WHERE "id" = (SELECT "id" FROM "branches" WHERE "code" = 'DRS' AND "kind"::text = 'branch' AND "deleted_at" IS NULL LIMIT 1)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_branches_doctor_questions"`);
    await queryRunner.query(`ALTER TABLE "branches" DROP COLUMN "doctor_questions"`);
  }
}
