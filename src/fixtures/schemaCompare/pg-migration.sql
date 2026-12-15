-- rustgrip_cmp_a → rustgrip_cmp_b

-- Drop views that change or go away
DROP VIEW "rustgrip_cmp_b"."big_orders";
-- DESTRUCTIVE
DROP VIEW "rustgrip_cmp_b"."stale";

-- Drop foreign keys that change or go away
ALTER TABLE "rustgrip_cmp_b"."order" DROP CONSTRAINT "order_customer_id_fkey";

-- Drop constraints and indexes that change or go away
DROP INDEX "rustgrip_cmp_b"."order_qty_idx";

-- Drop tables
-- DESTRUCTIVE
DROP TABLE "rustgrip_cmp_b"."old_stuff";

-- Create tables
CREATE TABLE "rustgrip_cmp_b"."audit" (
  "id" bigserial NOT NULL,
  "at" timestamp with time zone DEFAULT now(),
  "what" text,
  PRIMARY KEY ("id")
);

-- Columns
ALTER TABLE "rustgrip_cmp_b"."customer" ALTER COLUMN "email" TYPE character varying(200) USING "email"::character varying(200);
ALTER TABLE "rustgrip_cmp_b"."customer" ALTER COLUMN "email" SET NOT NULL;
ALTER TABLE "rustgrip_cmp_b"."customer" ALTER COLUMN "name" SET DEFAULT 'anon'::text;
ALTER TABLE "rustgrip_cmp_b"."customer" ALTER COLUMN "created_at" SET NOT NULL;
-- DESTRUCTIVE
ALTER TABLE "rustgrip_cmp_b"."customer" DROP COLUMN "legacy_code";
ALTER TABLE "rustgrip_cmp_b"."order" ALTER COLUMN "customer_id" TYPE bigint USING "customer_id"::bigint;
ALTER TABLE "rustgrip_cmp_b"."order" ALTER COLUMN "qty" TYPE integer USING "qty"::integer;
-- DESTRUCTIVE
ALTER TABLE "rustgrip_cmp_b"."order" ALTER COLUMN "note" TYPE character varying(50) USING "note"::character varying(50);
ALTER TABLE "rustgrip_cmp_b"."order" ADD COLUMN "product_id" integer;
ALTER TABLE "rustgrip_cmp_b"."product" ALTER COLUMN "sku" TYPE text USING "sku"::text;

-- Add primary keys, constraints and indexes
ALTER TABLE "rustgrip_cmp_b"."customer" ADD CONSTRAINT "customer_email_key" UNIQUE ("email");
CREATE INDEX "order_customer_idx" ON "rustgrip_cmp_b"."order" USING btree (customer_id);
CREATE INDEX "product_sku_lower" ON "rustgrip_cmp_b"."product" USING btree (lower(sku));
ALTER TABLE "rustgrip_cmp_b"."product" ADD CONSTRAINT "product_price_check" CHECK ((price >= (0)::numeric));

-- Add foreign keys
ALTER TABLE "rustgrip_cmp_b"."order" ADD CONSTRAINT "order_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "rustgrip_cmp_b"."customer" ("id") ON DELETE CASCADE;
ALTER TABLE "rustgrip_cmp_b"."order" ADD CONSTRAINT "order_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "rustgrip_cmp_b"."product" ("id");

-- Create views
CREATE VIEW "rustgrip_cmp_b"."big_orders" AS
SELECT id,
    qty
   FROM rustgrip_cmp_b."order"
  WHERE (qty > 10);
CREATE VIEW "rustgrip_cmp_b"."huge_orders" AS
SELECT id
   FROM rustgrip_cmp_b.big_orders
  WHERE (qty > 100);
