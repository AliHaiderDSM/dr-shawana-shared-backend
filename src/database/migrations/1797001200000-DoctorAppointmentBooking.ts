import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DoctorAppointmentBooking1797001200000 implements MigrationInterface {
  name = 'DoctorAppointmentBooking1797001200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "staff_profiles" ADD "can_book_appointments" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "staff_profiles" DROP COLUMN "can_book_appointments"`);
  }
}
