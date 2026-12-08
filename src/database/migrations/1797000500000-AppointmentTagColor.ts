import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AppointmentTagColor1797000500000 implements MigrationInterface {
  name = 'AppointmentTagColor1797000500000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "appointment_tags" ADD "color" character varying(20) NOT NULL DEFAULT '#64748b'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "appointment_tags" DROP COLUMN "color"`);
  }
}
