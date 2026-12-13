import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ChatMessageKind1797001000000 implements MigrationInterface {
  name = 'ChatMessageKind1797001000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "chat_messages" ADD "kind" character varying(32)`);
    await queryRunner.query(
      `ALTER TABLE "chat_messages" ADD CONSTRAINT "CHK_chat_messages_kind" CHECK ("kind" IS NULL OR "kind" IN ('record_upload'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "chat_messages" DROP CONSTRAINT "CHK_chat_messages_kind"`);
    await queryRunner.query(`ALTER TABLE "chat_messages" DROP COLUMN "kind"`);
  }
}
