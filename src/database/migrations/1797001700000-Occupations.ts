import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Occupations1797001700000 implements MigrationInterface {
  name = 'Occupations1797001700000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "occupations" ("created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_by" uuid, "updated_by" uuid, "deleted_at" TIMESTAMP WITH TIME ZONE, "deleted_by" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "name" character varying(150) NOT NULL, "name_key" character varying(150) NOT NULL, CONSTRAINT "PK_occupations" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_occupations_name_key" ON "occupations" ("name_key") WHERE "deleted_at" IS NULL`,
    );
    await queryRunner.query(`ALTER TABLE "occupations" ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(
      `INSERT INTO "occupations" ("name", "name_key") VALUES
        ('Businessman', 'businessman'),
        ('Shopkeeper', 'shopkeeper'),
        ('Trader', 'trader'),
        ('Factory owner', 'factory owner'),
        ('Landlord', 'landlord'),
        ('Farmer', 'farmer'),
        ('Doctor', 'doctor'),
        ('Dentist', 'dentist'),
        ('Pharmacist', 'pharmacist'),
        ('Nurse', 'nurse'),
        ('Engineer', 'engineer'),
        ('Software engineer', 'software engineer'),
        ('IT professional', 'it professional'),
        ('Architect', 'architect'),
        ('Teacher', 'teacher'),
        ('Professor', 'professor'),
        ('Lecturer', 'lecturer'),
        ('School principal', 'school principal'),
        ('Banker', 'banker'),
        ('Accountant', 'accountant'),
        ('Chartered accountant', 'chartered accountant'),
        ('Lawyer', 'lawyer'),
        ('Judge', 'judge'),
        ('Civil servant', 'civil servant'),
        ('Government employee', 'government employee'),
        ('Army officer', 'army officer'),
        ('Navy officer', 'navy officer'),
        ('Air Force officer', 'air force officer'),
        ('Police officer', 'police officer'),
        ('Customs officer', 'customs officer'),
        ('Private job', 'private job'),
        ('Manager', 'manager'),
        ('Sales executive', 'sales executive'),
        ('Marketing professional', 'marketing professional'),
        ('HR professional', 'hr professional'),
        ('Consultant', 'consultant'),
        ('Contractor', 'contractor'),
        ('Builder', 'builder'),
        ('Real estate agent', 'real estate agent'),
        ('Property dealer', 'property dealer'),
        ('Driver', 'driver'),
        ('Pilot', 'pilot'),
        ('Electrician', 'electrician'),
        ('Plumber', 'plumber'),
        ('Mechanic', 'mechanic'),
        ('Carpenter', 'carpenter'),
        ('Tailor', 'tailor'),
        ('Labourer', 'labourer'),
        ('Security guard', 'security guard'),
        ('Journalist', 'journalist'),
        ('Media professional', 'media professional'),
        ('Chef', 'chef'),
        ('Restaurant owner', 'restaurant owner'),
        ('Hotel business', 'hotel business'),
        ('Transporter', 'transporter'),
        ('Importer / Exporter', 'importer / exporter'),
        ('Textile business', 'textile business'),
        ('Overseas (abroad)', 'overseas (abroad)'),
        ('Self-employed', 'self-employed'),
        ('Freelancer', 'freelancer'),
        ('Student', 'student'),
        ('Retired', 'retired'),
        ('Unemployed', 'unemployed'),
        ('Late', 'late')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_occupations_name_key"`);
    await queryRunner.query(`DROP TABLE "occupations"`);
  }
}
