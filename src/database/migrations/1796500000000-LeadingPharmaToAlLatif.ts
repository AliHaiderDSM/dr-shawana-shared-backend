import type { MigrationInterface, QueryRunner } from 'typeorm';

const OLD_NAME = 'Leading Pharma';
const NEW_NAME = 'Al-Latif Center';

export class LeadingPharmaToAlLatif1796500000000 implements MigrationInterface {
  name = 'LeadingPharmaToAlLatif1796500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "stock_outs" SET "destination" = $1, "updated_at" = now()
        WHERE "to_branch_id" IS NULL AND lower(trim("destination")) = lower($2)`,
      [NEW_NAME, OLD_NAME],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "stock_outs" SET "destination" = $1, "updated_at" = now()
        WHERE "to_branch_id" IS NULL AND "destination" = $2`,
      [OLD_NAME, NEW_NAME],
    );
  }
}
