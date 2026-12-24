import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ChatMessageDelete1797002700000 implements MigrationInterface {
  name = 'ChatMessageDelete1797002700000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "chat_messages" ADD "deleted_at" TIMESTAMP WITH TIME ZONE`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "chat_messages" DROP COLUMN "deleted_at"`);
  }
}
