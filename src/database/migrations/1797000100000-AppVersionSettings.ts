import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AppVersionSettings1797000100000 implements MigrationInterface {
  name = 'AppVersionSettings1797000100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "app_version_settings" ("created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_by" uuid, "updated_by" uuid, "deleted_at" TIMESTAMP WITH TIME ZONE, "deleted_by" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "latest_version" character varying(20) NOT NULL, "min_supported_version" character varying(20) NOT NULL, "android_url" text NOT NULL, "ios_url" text, "message" text, CONSTRAINT "PK_app_version_settings" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(`ALTER TABLE "app_version_settings" ENABLE ROW LEVEL SECURITY`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "app_version_settings"`);
  }
}
