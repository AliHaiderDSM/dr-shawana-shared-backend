import type { MigrationInterface, QueryRunner } from 'typeorm';

const TABLES = ['materials', 'material_categories', 'product_recipes', 'material_batches'];

export class ManufacturingEnteredBy1796700000000 implements MigrationInterface {
  name = 'ManufacturingEnteredBy1796700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of TABLES)
      await queryRunner.query(`ALTER TABLE "${table}" ADD "entered_by_name" character varying(150)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of TABLES)
      await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN "entered_by_name"`);
  }
}
