import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AnnouncementShowCount1797000300000 implements MigrationInterface {
  name = 'AnnouncementShowCount1797000300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "announcements" ADD "show_count" integer NOT NULL DEFAULT '1'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "announcements" DROP COLUMN "show_count"`);
  }
}
