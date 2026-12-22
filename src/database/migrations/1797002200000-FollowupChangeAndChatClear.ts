import type { MigrationInterface, QueryRunner } from 'typeorm';

export class FollowupChangeAndChatClear1797002200000 implements MigrationInterface {
  name = 'FollowupChangeAndChatClear1797002200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "prescriptions" ADD "followup_changed_at" TIMESTAMP WITH TIME ZONE, ADD "followup_changed_by" uuid, ADD "followup_changed_via" character varying(16)`,
    );
    await queryRunner.query(
      `ALTER TABLE "prescriptions" ADD CONSTRAINT "CHK_prescriptions_followup_changed_via" CHECK ("followup_changed_via" IS NULL OR "followup_changed_via" IN ('dashboard', 'app'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "chat_conversations" ADD "doctor_cleared_at" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "chat_conversations" DROP COLUMN "doctor_cleared_at"`);
    await queryRunner.query(
      `ALTER TABLE "prescriptions" DROP CONSTRAINT "CHK_prescriptions_followup_changed_via"`,
    );
    await queryRunner.query(
      `ALTER TABLE "prescriptions" DROP COLUMN "followup_changed_via", DROP COLUMN "followup_changed_by", DROP COLUMN "followup_changed_at"`,
    );
  }
}
