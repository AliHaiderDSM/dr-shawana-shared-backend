import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AppVersionSeen1797000200000 implements MigrationInterface {
  name = 'AppVersionSeen1797000200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "app_version_seen" ("created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_by" uuid, "updated_by" uuid, "deleted_at" TIMESTAMP WITH TIME ZONE, "deleted_by" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "version" character varying(20) NOT NULL, "platform" character varying(10) NOT NULL DEFAULT 'unknown', "hits" integer NOT NULL DEFAULT 0, "last_seen_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_app_version_seen" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_app_version_seen" ON "app_version_seen" ("version", "platform")`,
    );
    await queryRunner.query(`ALTER TABLE "app_version_seen" ENABLE ROW LEVEL SECURITY`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "UQ_app_version_seen"`);
    await queryRunner.query(`DROP TABLE "app_version_seen"`);
  }
}
