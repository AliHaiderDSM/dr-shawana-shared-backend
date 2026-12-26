import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ChatLastMessageSender1797002900000 implements MigrationInterface {
  name = 'ChatLastMessageSender1797002900000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "chat_conversations" ADD "last_message_sender" character varying(10)`,
    );
    await queryRunner.query(
      `ALTER TABLE "chat_conversations" ADD CONSTRAINT "CHK_chat_conversations_last_sender" CHECK ("last_message_sender" IS NULL OR "last_message_sender" IN ('patient', 'doctor'))`,
    );
    await queryRunner.query(
      `UPDATE "chat_conversations" c SET "last_message_sender" = (
         SELECT m.sender FROM "chat_messages" m WHERE m.conversation_id = c.id
          ORDER BY m.created_at DESC LIMIT 1)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "chat_conversations" DROP CONSTRAINT "CHK_chat_conversations_last_sender"`,
    );
    await queryRunner.query(`ALTER TABLE "chat_conversations" DROP COLUMN "last_message_sender"`);
  }
}
