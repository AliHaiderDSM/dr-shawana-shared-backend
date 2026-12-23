import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ReplacementSender1797002400000 implements MigrationInterface {
  name = 'ReplacementSender1797002400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sale_replacements" ADD "sender_branch_id" uuid`);
    await queryRunner.query(
      `ALTER TABLE "sale_replacements" ADD CONSTRAINT "FK_sale_replacements_sender_branch" FOREIGN KEY ("sender_branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_sale_replacements_sender_branch" ON "sale_replacements" ("sender_branch_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_sale_replacements_sender_branch"`);
    await queryRunner.query(
      `ALTER TABLE "sale_replacements" DROP CONSTRAINT "FK_sale_replacements_sender_branch"`,
    );
    await queryRunner.query(`ALTER TABLE "sale_replacements" DROP COLUMN "sender_branch_id"`);
  }
}
