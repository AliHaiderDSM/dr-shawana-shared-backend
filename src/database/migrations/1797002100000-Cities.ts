import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Cities1797002100000 implements MigrationInterface {
  name = 'Cities1797002100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "cities" ("created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_by" uuid, "updated_by" uuid, "deleted_at" TIMESTAMP WITH TIME ZONE, "deleted_by" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "country" character varying(100) NOT NULL, "country_key" character varying(100) NOT NULL, "name" character varying(100) NOT NULL, "name_key" character varying(100) NOT NULL, CONSTRAINT "PK_cities" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_cities_country_name" ON "cities" ("country_key", "name_key") WHERE "deleted_at" IS NULL`,
    );
    await queryRunner.query(`ALTER TABLE "cities" ENABLE ROW LEVEL SECURITY`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_cities_country_name"`);
    await queryRunner.query(`DROP TABLE "cities"`);
  }
}
