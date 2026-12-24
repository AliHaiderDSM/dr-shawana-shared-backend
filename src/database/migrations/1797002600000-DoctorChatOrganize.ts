import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DoctorChatOrganize1797002600000 implements MigrationInterface {
  name = 'DoctorChatOrganize1797002600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "chat_conversations" ADD "doctor_pinned_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "chat_conversations" ADD "doctor_archived_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "chat_conversations" ADD "doctor_marked_unread" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "chat_conversations" DROP COLUMN "doctor_marked_unread"`);
    await queryRunner.query(`ALTER TABLE "chat_conversations" DROP COLUMN "doctor_archived_at"`);
    await queryRunner.query(`ALTER TABLE "chat_conversations" DROP COLUMN "doctor_pinned_at"`);
  }
}
