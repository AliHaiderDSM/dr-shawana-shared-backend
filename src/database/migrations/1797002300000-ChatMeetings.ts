import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ChatMeetings1797002300000 implements MigrationInterface {
  name = 'ChatMeetings1797002300000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "chat_meetings" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "conversation_id" uuid NOT NULL,
        "starts_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "ends_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "status" character varying(16) NOT NULL DEFAULT 'scheduled',
        "provider" character varying(16) NOT NULL DEFAULT 'google_meet',
        "space_name" character varying(120) NOT NULL,
        "meeting_uri" character varying(200) NOT NULL,
        "created_by" uuid,
        "cancelled_at" TIMESTAMP WITH TIME ZONE,
        "cancelled_by" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_chat_meetings" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_chat_meetings_status" CHECK ("status" IN ('scheduled', 'cancelled')),
        CONSTRAINT "CHK_chat_meetings_provider" CHECK ("provider" IN ('google_meet')),
        CONSTRAINT "CHK_chat_meetings_time" CHECK ("ends_at" > "starts_at"),
        CONSTRAINT "FK_chat_meetings_conversation" FOREIGN KEY ("conversation_id") REFERENCES "chat_conversations"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_chat_meetings_created_by" FOREIGN KEY ("created_by") REFERENCES "staff_profiles"("id") ON DELETE SET NULL,
        CONSTRAINT "FK_chat_meetings_cancelled_by" FOREIGN KEY ("cancelled_by") REFERENCES "staff_profiles"("id") ON DELETE SET NULL
      )`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_chat_meetings_conversation" ON "chat_meetings" ("conversation_id", "starts_at")`,
    );
    await queryRunner.query(`ALTER TABLE "chat_meetings" ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(`ALTER TABLE "chat_messages" ADD "meeting_id" uuid`);
    await queryRunner.query(
      `ALTER TABLE "chat_messages" ADD CONSTRAINT "FK_chat_messages_meeting" FOREIGN KEY ("meeting_id") REFERENCES "chat_meetings"("id") ON DELETE SET NULL`,
    );
    await queryRunner.query(`CREATE INDEX "IDX_chat_messages_meeting" ON "chat_messages" ("meeting_id")`);
    await queryRunner.query(`ALTER TABLE "chat_messages" DROP CONSTRAINT "CHK_chat_messages_kind"`);
    await queryRunner.query(
      `ALTER TABLE "chat_messages" ADD CONSTRAINT "CHK_chat_messages_kind" CHECK ("kind" IS NULL OR "kind" IN ('record_upload', 'meeting'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "chat_messages" WHERE "kind" = 'meeting'`);
    await queryRunner.query(`ALTER TABLE "chat_messages" DROP CONSTRAINT "CHK_chat_messages_kind"`);
    await queryRunner.query(
      `ALTER TABLE "chat_messages" ADD CONSTRAINT "CHK_chat_messages_kind" CHECK ("kind" IS NULL OR "kind" IN ('record_upload'))`,
    );
    await queryRunner.query(`DROP INDEX "public"."IDX_chat_messages_meeting"`);
    await queryRunner.query(`ALTER TABLE "chat_messages" DROP CONSTRAINT "FK_chat_messages_meeting"`);
    await queryRunner.query(`ALTER TABLE "chat_messages" DROP COLUMN "meeting_id"`);
    await queryRunner.query(`DROP TABLE "chat_meetings"`);
  }
}
