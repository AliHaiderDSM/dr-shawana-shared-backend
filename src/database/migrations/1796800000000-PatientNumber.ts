import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class PatientNumber1796800000000 implements MigrationInterface {
  name = 'PatientNumber1796800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE SEQUENCE IF NOT EXISTS "patients_patient_no_seq"`);
    await queryRunner.query(`ALTER TABLE "patients" ADD "patient_no" integer`);
    await queryRunner.query(`
      UPDATE "patients" p
      SET "patient_no" = s.rn
      FROM (SELECT "id", row_number() OVER (ORDER BY "created_at", "id") AS rn FROM "patients") s
      WHERE p."id" = s."id"
    `);
    await queryRunner.query(`
      SELECT setval(
        'patients_patient_no_seq',
        COALESCE((SELECT MAX("patient_no") FROM "patients"), 1),
        (SELECT COUNT(*) FROM "patients") > 0
      )
    `);
    await queryRunner.query(
      `ALTER TABLE "patients" ALTER COLUMN "patient_no" SET DEFAULT nextval('patients_patient_no_seq')`,
    );
    await queryRunner.query(`ALTER TABLE "patients" ALTER COLUMN "patient_no" SET NOT NULL`);
    await queryRunner.query(
      `ALTER SEQUENCE "patients_patient_no_seq" OWNED BY "patients"."patient_no"`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_patients_patient_no" ON "patients" ("patient_no")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_patients_patient_no"`);
    await queryRunner.query(`ALTER TABLE "patients" DROP COLUMN "patient_no"`);
    await queryRunner.query(`DROP SEQUENCE IF EXISTS "patients_patient_no_seq"`);
  }
}
