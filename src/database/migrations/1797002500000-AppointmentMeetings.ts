import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AppointmentMeetings1797002500000 implements MigrationInterface {
  name = 'AppointmentMeetings1797002500000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "chat_meetings" ADD "appointment_id" uuid`);
    await queryRunner.query(
      `ALTER TABLE "chat_meetings" ADD CONSTRAINT "FK_chat_meetings_appointment" FOREIGN KEY ("appointment_id") REFERENCES "appointments"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_chat_meetings_appointment" ON "chat_meetings" ("appointment_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."IDX_chat_meetings_appointment"`);
    await queryRunner.query(`ALTER TABLE "chat_meetings" DROP CONSTRAINT "FK_chat_meetings_appointment"`);
    await queryRunner.query(`ALTER TABLE "chat_meetings" DROP COLUMN "appointment_id"`);
  }
}
