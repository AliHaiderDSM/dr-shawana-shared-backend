import type { MigrationInterface, QueryRunner } from 'typeorm';

const OFFICES: [office: string, city: string][] = [
  ['Islamabad Office', 'Islamabad'],
  ['Multan Office', 'Multan'],
  ['Karachi Office', 'Karachi'],
  ['Lahore Office', 'Lahore'],
];

const BRANCH_IN_CITY = `(SELECT b.name FROM branches b
   WHERE b.kind::text = 'branch' AND b.deleted_at IS NULL AND lower(b.city) = lower($2)
   ORDER BY b.created_at LIMIT 1)`;

export class PosSoftOfficesToBranches1796600000000 implements MigrationInterface {
  name = 'PosSoftOfficesToBranches1796600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [office, city] of OFFICES) {
      await queryRunner.query(
        `UPDATE "stock_outs" SET "destination" = ${BRANCH_IN_CITY}, "updated_at" = now()
          WHERE "to_branch_id" IS NULL AND lower(trim("destination")) = lower($1)
            AND ${BRANCH_IN_CITY} IS NOT NULL`,
        [office, city],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [office, city] of OFFICES) {
      await queryRunner.query(
        `UPDATE "stock_outs" SET "destination" = $1, "updated_at" = now()
          WHERE "to_branch_id" IS NULL AND "destination" = ${BRANCH_IN_CITY}`,
        [office, city],
      );
    }
  }
}
