import { type MigrationInterface, type QueryRunner } from 'typeorm';

export class SaleExchanges1797003400000 implements MigrationInterface {
  name = 'SaleExchanges1797003400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "public"."sale_return_reason" ADD VALUE IF NOT EXISTS 'exchange'`);
    await queryRunner.query(
      `CREATE TABLE "sale_exchanges" ("created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_by" uuid, "updated_by" uuid, "deleted_at" TIMESTAMP WITH TIME ZONE, "deleted_by" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "branch_id" uuid NOT NULL, "exchange_seq" integer NOT NULL, "exchange_no" character varying(40) NOT NULL, "sale_id" uuid NOT NULL, "date" date NOT NULL, "note" text NOT NULL, "status" character varying(20) NOT NULL DEFAULT 'pending_approval', "returned_value" numeric(12,2) NOT NULL, "given_value" numeric(12,2) NOT NULL, "method" "public"."payment_method" NOT NULL, "account_sheet_id" uuid NOT NULL, "refund_difference" boolean NOT NULL DEFAULT false, "extra_method" "public"."payment_method", "extra_account_sheet_id" uuid, "extra_sender_bank" character varying(150), "extra_sender_account_title" character varying(150), "extra_sender_account_no" character varying(100), "decided_by" uuid, "decided_at" TIMESTAMP WITH TIME ZONE, "decision_note" text, "sale_return_id" uuid, "new_sale_id" uuid, CONSTRAINT "CHK_sale_exchanges_extra" CHECK (("extra_method" IS NULL) = ("extra_account_sheet_id" IS NULL)), CONSTRAINT "CHK_sale_exchanges_status" CHECK ("status" IN ('pending_approval', 'approved', 'rejected')), CONSTRAINT "PK_64dfdd4ff80cf3ef13d030bfca4" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_b5576f15d4a124022ef3a2a4da" ON "sale_exchanges"  ("branch_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_sale_exchanges_exchange_no" ON "sale_exchanges"  ("exchange_no") `,
    );
    await queryRunner.query(`CREATE INDEX "IDX_sale_exchanges_sale" ON "sale_exchanges"  ("sale_id") `);
    await queryRunner.query(`CREATE INDEX "IDX_sale_exchanges_status" ON "sale_exchanges"  ("status") `);
    await queryRunner.query(
      `CREATE INDEX "IDX_sale_exchanges_sale_return" ON "sale_exchanges"  ("sale_return_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_sale_exchanges_new_sale" ON "sale_exchanges"  ("new_sale_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_sale_exchanges_branch_date" ON "sale_exchanges"  ("branch_id", "date") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_sale_exchanges_sale_seq" ON "sale_exchanges"  ("sale_id", "exchange_seq") `,
    );
    await queryRunner.query(
      `CREATE TABLE "sale_exchange_items" ("created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "created_by" uuid, "updated_by" uuid, "deleted_at" TIMESTAMP WITH TIME ZONE, "deleted_by" uuid, "id" uuid NOT NULL DEFAULT gen_random_uuid(), "branch_id" uuid NOT NULL, "sale_exchange_id" uuid NOT NULL, "direction" character varying(10) NOT NULL, "product_id" uuid NOT NULL, "qty" numeric(12,3) NOT NULL, "unit_price" numeric(12,2) NOT NULL, "serials" text array NOT NULL DEFAULT '{}', CONSTRAINT "CHK_sale_exchange_items_direction" CHECK ("direction" IN ('returned', 'given')), CONSTRAINT "CHK_sale_exchange_items_qty" CHECK ("qty" > 0), CONSTRAINT "PK_1bb0085ca608b3e9637eb5da7e8" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_201be198d651f4885e6388da5f" ON "sale_exchange_items"  ("branch_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_sale_exchange_items_exchange" ON "sale_exchange_items"  ("sale_exchange_id") `,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_sale_exchange_items_product" ON "sale_exchange_items"  ("product_id") `,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_exchanges" ADD CONSTRAINT "FK_b5576f15d4a124022ef3a2a4daa" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_exchanges" ADD CONSTRAINT "FK_sale_exchanges_sale" FOREIGN KEY ("sale_id") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_exchanges" ADD CONSTRAINT "FK_sale_exchanges_account_sheet" FOREIGN KEY ("account_sheet_id") REFERENCES "account_sheets"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_exchanges" ADD CONSTRAINT "FK_sale_exchanges_extra_account_sheet" FOREIGN KEY ("extra_account_sheet_id") REFERENCES "account_sheets"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_exchanges" ADD CONSTRAINT "FK_sale_exchanges_sale_return" FOREIGN KEY ("sale_return_id") REFERENCES "sale_returns"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_exchanges" ADD CONSTRAINT "FK_sale_exchanges_new_sale" FOREIGN KEY ("new_sale_id") REFERENCES "sales"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_exchange_items" ADD CONSTRAINT "FK_201be198d651f4885e6388da5f3" FOREIGN KEY ("branch_id") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_exchange_items" ADD CONSTRAINT "FK_sale_exchange_items_exchange" FOREIGN KEY ("sale_exchange_id") REFERENCES "sale_exchanges"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(
      `ALTER TABLE "sale_exchange_items" ADD CONSTRAINT "FK_sale_exchange_items_product" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
    );
    await queryRunner.query(`ALTER TABLE "sale_exchanges" ENABLE ROW LEVEL SECURITY`);
    await queryRunner.query(`ALTER TABLE "sale_exchange_items" ENABLE ROW LEVEL SECURITY`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "sale_exchange_items"`);
    await queryRunner.query(`DROP TABLE "sale_exchanges"`);
  }
}
