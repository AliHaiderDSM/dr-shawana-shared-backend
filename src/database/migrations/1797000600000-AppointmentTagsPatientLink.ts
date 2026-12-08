import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AppointmentTagsPatientLink1797000600000 implements MigrationInterface {
  name = 'AppointmentTagsPatientLink1797000600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "appointment_tag_links" ADD "patient_id" uuid`);
    await queryRunner.query(
      `UPDATE "appointment_tag_links" l
          SET "patient_id" = a."patient_id"
         FROM "appointments" a
        WHERE a."id" = l."appointment_id"`,
    );
    await queryRunner.query(
      `DELETE FROM "appointment_tag_links"
        WHERE "patient_id" IS NULL
           OR "id" NOT IN (
             SELECT MIN("id"::text)::uuid
               FROM "appointment_tag_links"
              WHERE "patient_id" IS NOT NULL
              GROUP BY "tag_id", "patient_id"
           )`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" DROP CONSTRAINT "FK_appointment_tag_links_appointment"`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" DROP CONSTRAINT "UQ_appointment_tag_links_tag_appointment"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_appointment_tag_links_appointment"`);
    await queryRunner.query(`ALTER TABLE "appointment_tag_links" DROP COLUMN "appointment_id"`);
    await queryRunner.query(`ALTER TABLE "appointment_tag_links" ALTER COLUMN "patient_id" SET NOT NULL`);
    await queryRunner.query(
      `CREATE INDEX "IDX_appointment_tag_links_patient" ON "appointment_tag_links" ("patient_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" ADD CONSTRAINT "UQ_appointment_tag_links_tag_patient" UNIQUE ("tag_id", "patient_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" ADD CONSTRAINT "FK_appointment_tag_links_patient" FOREIGN KEY ("patient_id") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" DROP CONSTRAINT "FK_appointment_tag_links_patient"`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" DROP CONSTRAINT "UQ_appointment_tag_links_tag_patient"`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_appointment_tag_links_patient"`);
    await queryRunner.query(`DELETE FROM "appointment_tag_links"`);
    await queryRunner.query(`ALTER TABLE "appointment_tag_links" ADD "appointment_id" uuid NOT NULL`);
    await queryRunner.query(`ALTER TABLE "appointment_tag_links" DROP COLUMN "patient_id"`);
    await queryRunner.query(
      `CREATE INDEX "IDX_appointment_tag_links_appointment" ON "appointment_tag_links" ("appointment_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" ADD CONSTRAINT "UQ_appointment_tag_links_tag_appointment" UNIQUE ("tag_id", "appointment_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" ADD CONSTRAINT "FK_appointment_tag_links_appointment" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
  }
}
