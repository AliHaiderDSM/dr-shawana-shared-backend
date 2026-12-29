import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RequestEventMessage1797003200000 implements MigrationInterface {
  name = 'RequestEventMessage1797003200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "patient_request_events" ADD "message" text`);
    await queryRunner.query(
      `UPDATE "patient_request_events" e SET "message" = r."message"
         FROM "patient_requests" r
        WHERE r."id" = e."request_id" AND e."by_patient" AND e."status" = 'submitted'`,
    );
    await queryRunner.query(
      `UPDATE "patient_request_events" e SET "message" = r."reply"
         FROM "patient_requests" r
        WHERE r."id" = e."request_id" AND r."reply" IS NOT NULL AND e."by_patient" = false
          AND e."created_at" = r."replied_at"`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "patient_request_events" DROP COLUMN "message"`);
  }
}
