import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VisitingDoctors1797001900000 implements MigrationInterface {
  name = 'VisitingDoctors1797001900000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "doctors" ADD "visiting" boolean NOT NULL DEFAULT false`);
    await queryRunner.query(
      `CREATE TABLE "doctor_visits" ("created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_by" uuid, "updated_by" uuid, "deleted_at" TIMESTAMP WITH TIME ZONE, "deleted_by" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "branch_id" uuid NOT NULL, "doctor_id" uuid NOT NULL, "from_date" date NOT NULL, "to_date" date, CONSTRAINT "PK_doctor_visits" PRIMARY KEY ("id"), CONSTRAINT "CHK_doctor_visits_dates" CHECK ("to_date" IS NULL OR "to_date" >= "from_date"), CONSTRAINT "FK_doctor_visits_branch" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT, CONSTRAINT "FK_doctor_visits_doctor" FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE RESTRICT)`,
    );
    await queryRunner.query(`CREATE INDEX "IDX_doctor_visits_branch" ON "doctor_visits" ("branch_id")`);
    await queryRunner.query(
      `CREATE INDEX "IDX_doctor_visits_doctor_from" ON "doctor_visits" ("doctor_id", "from_date")`,
    );
    await queryRunner.query(`ALTER TABLE "doctor_visits" ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(`ALTER TABLE "sales" ADD "doctor_id" uuid`);
    await queryRunner.query(`ALTER TABLE "sales" ADD "doctor_recorded" boolean NOT NULL DEFAULT false`);
    await queryRunner.query(
      `ALTER TABLE "sales" ADD CONSTRAINT "FK_sales_doctor" FOREIGN KEY ("doctor_id") REFERENCES "doctors"("id") ON DELETE RESTRICT`,
    );
    await queryRunner.query(`CREATE INDEX "IDX_sales_doctor" ON "sales" ("doctor_id")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_sales_doctor"`);
    await queryRunner.query(`ALTER TABLE "sales" DROP CONSTRAINT "FK_sales_doctor"`);
    await queryRunner.query(`ALTER TABLE "sales" DROP COLUMN "doctor_recorded"`);
    await queryRunner.query(`ALTER TABLE "sales" DROP COLUMN "doctor_id"`);
    await queryRunner.query(`DROP TABLE "doctor_visits"`);
    await queryRunner.query(`ALTER TABLE "doctors" DROP COLUMN "visiting"`);
  }
}
