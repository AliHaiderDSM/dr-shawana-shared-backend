import type { MigrationInterface, QueryRunner } from 'typeorm';

export class WhatsappLoginCodes1797001600000 implements MigrationInterface {
  name = 'WhatsappLoginCodes1797001600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "patient_activation_codes" ADD "channel" character varying(10) NOT NULL DEFAULT 'clinic'`,
    );
    await queryRunner.query(
      `ALTER TABLE "patient_activation_codes" ADD CONSTRAINT "CHK_patient_activation_codes_channel" CHECK ("channel" IN ('clinic', 'whatsapp'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "patient_activation_codes" WHERE "channel" = 'whatsapp'`);
    await queryRunner.query(
      `ALTER TABLE "patient_activation_codes" DROP CONSTRAINT "CHK_patient_activation_codes_channel"`,
    );
    await queryRunner.query(`ALTER TABLE "patient_activation_codes" DROP COLUMN "channel"`);
  }
}
