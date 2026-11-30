import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SalesRole1796400000000 implements MigrationInterface {
  name = 'SalesRole1796400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "public"."staff_role" ADD VALUE IF NOT EXISTS 'sales'`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "staff_profiles" SET "role" = 'team_manager' WHERE "role"::text = 'sales'`,
    );
  }
}
