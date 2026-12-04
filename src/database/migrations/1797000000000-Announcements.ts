import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Announcements1797000000000 implements MigrationInterface {
  name = 'Announcements1797000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TYPE "public"."announcement_audience" AS ENUM('patient', 'doctor', 'both')`,
    );
    await queryRunner.query(
      `CREATE TABLE "announcements" ("created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_by" uuid, "updated_by" uuid, "deleted_at" TIMESTAMP WITH TIME ZONE, "deleted_by" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "title" character varying(200) NOT NULL, "body" text NOT NULL, "image_path" character varying(255), "audience" "public"."announcement_audience" NOT NULL DEFAULT 'both', "cta_label" character varying(100), "cta_url" text, "starts_at" TIMESTAMP WITH TIME ZONE, "ends_at" TIMESTAMP WITH TIME ZONE, "is_active" boolean NOT NULL DEFAULT true, "sort_order" integer NOT NULL DEFAULT '0', CONSTRAINT "PK_announcements" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_announcements_active_audience" ON "announcements" ("is_active", "audience")`,
    );
    await queryRunner.query(`ALTER TABLE "announcements" ENABLE ROW LEVEL SECURITY`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_announcements_active_audience"`);
    await queryRunner.query(`DROP TABLE "announcements"`);
    await queryRunner.query(`DROP TYPE "public"."announcement_audience"`);
  }
}
