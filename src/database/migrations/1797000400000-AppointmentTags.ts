import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AppointmentTags1797000400000 implements MigrationInterface {
  name = 'AppointmentTags1797000400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "appointment_tags" ("created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_by" uuid, "updated_by" uuid, "deleted_at" TIMESTAMP WITH TIME ZONE, "deleted_by" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "branch_id" uuid NOT NULL, "name" character varying(100) NOT NULL, "name_key" character varying(100) NOT NULL, CONSTRAINT "PK_appointment_tags" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_appointment_tags_branch" ON "appointment_tags" ("branch_id")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_appointment_tags_branch_name" ON "appointment_tags" ("branch_id", "name_key") WHERE "deleted_at" IS NULL`,
    );
    await queryRunner.query(
      `CREATE TABLE "appointment_tag_links" ("created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_by" uuid, "updated_by" uuid, "deleted_at" TIMESTAMP WITH TIME ZONE, "deleted_by" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "tag_id" uuid NOT NULL, "appointment_id" uuid NOT NULL, CONSTRAINT "UQ_appointment_tag_links_tag_appointment" UNIQUE ("tag_id", "appointment_id"), CONSTRAINT "PK_appointment_tag_links" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_appointment_tag_links_tag" ON "appointment_tag_links" ("tag_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_appointment_tag_links_appointment" ON "appointment_tag_links" ("appointment_id")`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tags" ADD CONSTRAINT "FK_appointment_tags_branch" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" ADD CONSTRAINT "FK_appointment_tag_links_tag" FOREIGN KEY ("tag_id") REFERENCES "appointment_tags"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" ADD CONSTRAINT "FK_appointment_tag_links_appointment" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
    );
    await queryRunner.query(`ALTER TABLE "appointment_tags" ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(`ALTER TABLE "appointment_tag_links" ENABLE ROW LEVEL SECURITY`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" DROP CONSTRAINT "FK_appointment_tag_links_appointment"`,
    );
    await queryRunner.query(
      `ALTER TABLE "appointment_tag_links" DROP CONSTRAINT "FK_appointment_tag_links_tag"`,
    );
    await queryRunner.query(`ALTER TABLE "appointment_tags" DROP CONSTRAINT "FK_appointment_tags_branch"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_appointment_tag_links_appointment"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_appointment_tag_links_tag"`);
    await queryRunner.query(`DROP TABLE "appointment_tag_links"`);
    await queryRunner.query(`DROP INDEX "public"."UQ_appointment_tags_branch_name"`);
    await queryRunner.query(`DROP INDEX "public"."IDX_appointment_tags_branch"`);
    await queryRunner.query(`DROP TABLE "appointment_tags"`);
  }
}
