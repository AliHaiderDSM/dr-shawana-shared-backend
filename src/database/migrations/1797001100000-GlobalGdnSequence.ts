import type { MigrationInterface, QueryRunner } from 'typeorm';

export class GlobalGdnSequence1797001100000 implements MigrationInterface {
  name = 'GlobalGdnSequence1797001100000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "global_sequences" ("key" character varying(30) NOT NULL, "last_value" integer NOT NULL DEFAULT '0', CONSTRAINT "PK_global_sequences" PRIMARY KEY ("key"))`,
    );
    await queryRunner.query(`ALTER TABLE "global_sequences" ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(
      `INSERT INTO "global_sequences" ("key", "last_value")
       SELECT 'gdn', COALESCE(MAX((substring("gdn_no" from '(\\d+)$'))::int), 0)
         FROM "sales" WHERE "gdn_no" IS NOT NULL
       ON CONFLICT ("key") DO NOTHING`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "global_sequences"`);
  }
}
