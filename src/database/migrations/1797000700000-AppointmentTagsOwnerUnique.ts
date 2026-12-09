import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AppointmentTagsOwnerUnique1797000700000 implements MigrationInterface {
  name = 'AppointmentTagsOwnerUnique1797000700000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_appointment_tags_branch_name"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_appointment_tags_branch_owner_name" ON "appointment_tags" ("branch_id", "created_by", "name_key") WHERE "deleted_at" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_appointment_tags_branch_owner_name"`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_appointment_tags_branch_name" ON "appointment_tags" ("branch_id", "name_key") WHERE "deleted_at" IS NULL`,
    );
  }
}
