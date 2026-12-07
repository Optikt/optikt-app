CREATE TYPE "public"."cashea_order_status" AS ENUM('OPEN', 'PARTIALLY_SETTLED', 'SETTLED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."cashea_tranche_status" AS ENUM('PENDING', 'SETTLED', 'CANCELLED');--> statement-breakpoint
CREATE SEQUENCE "public"."cashea_settlements_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "cashea_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sale_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"cashea_reference" varchar(100),
	"snapshot_plan_name" varchar(120) NOT NULL,
	"snapshot_tech_service_rate_pct" double precision NOT NULL,
	"snapshot_factoring_rate_pct" double precision NOT NULL,
	"snapshot_iva_rate_pct" double precision NOT NULL,
	"snapshot_islr_retention_rate_pct" double precision NOT NULL,
	"installments_count" integer NOT NULL,
	"tranches_count" integer NOT NULL,
	"order_date" date NOT NULL,
	"order_total_usd" double precision NOT NULL,
	"initial_amount_usd" double precision NOT NULL,
	"financed_amount_usd" double precision NOT NULL,
	"tech_service_base_usd" double precision NOT NULL,
	"tech_service_iva_usd" double precision NOT NULL,
	"tech_service_islr_retained_usd" double precision NOT NULL,
	"tech_service_total_usd" double precision NOT NULL,
	"total_factoring_fee_usd" double precision NOT NULL,
	"total_expected_net_usd" double precision NOT NULL,
	"truncation_rule" varchar(20) NOT NULL,
	"status" "cashea_order_status" DEFAULT 'OPEN' NOT NULL,
	"is_historical_backfill" boolean DEFAULT false NOT NULL,
	"notes" varchar(1000),
	"cancelled_at" timestamp with time zone,
	"cancelled_by_id" uuid,
	"cancellation_notes" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cashea_orders_installments_valid" CHECK ("cashea_orders"."installments_count" IN (3, 6, 9) AND "cashea_orders"."tranches_count" = "cashea_orders"."installments_count" / 3),
	CONSTRAINT "cashea_orders_amounts_valid" CHECK ("cashea_orders"."initial_amount_usd" >= 0 AND "cashea_orders"."financed_amount_usd" > 0 AND ABS(("cashea_orders"."initial_amount_usd" + "cashea_orders"."financed_amount_usd") - "cashea_orders"."order_total_usd") <= 0.01)
);
--> statement-breakpoint
CREATE TABLE "cashea_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" varchar(50) NOT NULL,
	"name" varchar(120) NOT NULL,
	"description" varchar(500),
	"tech_service_rate_pct" double precision NOT NULL,
	"factoring_rate_pct" double precision NOT NULL,
	"iva_rate_pct" double precision DEFAULT 16 NOT NULL,
	"islr_retention_rate_pct" double precision DEFAULT 2 NOT NULL,
	"allowed_installments" integer[] NOT NULL,
	"default_installments" integer DEFAULT 3 NOT NULL,
	"default_initial_pct" double precision,
	"is_default" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cashea_plans_rates_non_negative" CHECK ("cashea_plans"."tech_service_rate_pct" >= 0 AND "cashea_plans"."factoring_rate_pct" >= 0 AND "cashea_plans"."iva_rate_pct" >= 0 AND "cashea_plans"."islr_retention_rate_pct" >= 0),
	CONSTRAINT "cashea_plans_default_installments_valid" CHECK ("cashea_plans"."default_installments" IN (3, 6, 9))
);
--> statement-breakpoint
CREATE TABLE "cashea_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"settlement_number" integer DEFAULT nextval('cashea_settlements_number_seq') NOT NULL,
	"cycle_start_date" date NOT NULL,
	"cycle_end_date" date NOT NULL,
	"expected_payout_date" date NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"payment_method" "payment_method" DEFAULT 'TRANSFERENCIA_BS' NOT NULL,
	"bank_name" varchar(80) DEFAULT 'BNC' NOT NULL,
	"bank_reference" varchar(100) NOT NULL,
	"tranches_count" integer NOT NULL,
	"gross_financed_usd" double precision NOT NULL,
	"tech_service_base_usd" double precision NOT NULL,
	"tech_service_iva_usd" double precision NOT NULL,
	"tech_service_islr_retained_usd" double precision NOT NULL,
	"tech_service_total_usd" double precision NOT NULL,
	"factoring_total_usd" double precision NOT NULL,
	"total_commissions_usd" double precision NOT NULL,
	"expected_net_usd" double precision NOT NULL,
	"manual_adjustment_usd" double precision DEFAULT 0 NOT NULL,
	"adjustment_notes" varchar(1000),
	"received_amount_ves" double precision,
	"settlement_exchange_rate" double precision,
	"actual_received_usd" double precision NOT NULL,
	"rounding_adjustment_usd" double precision NOT NULL,
	"is_historical_backfill" boolean DEFAULT false NOT NULL,
	"notes" varchar(1000),
	"settled_by_id" uuid NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by_id" uuid,
	"void_reason" varchar(500),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cashea_tranches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cashea_order_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"tranche_number" integer NOT NULL,
	"installments_covered" integer DEFAULT 3 NOT NULL,
	"cycle_offset_weeks" integer NOT NULL,
	"cycle_start_date" date NOT NULL,
	"cycle_end_date" date NOT NULL,
	"expected_payout_date" date NOT NULL,
	"snapshot_factoring_rate_pct" double precision NOT NULL,
	"snapshot_iva_rate_pct" double precision NOT NULL,
	"snapshot_islr_retention_rate_pct" double precision NOT NULL,
	"gross_amount_usd" double precision NOT NULL,
	"tech_service_base_usd" double precision NOT NULL,
	"tech_service_iva_usd" double precision NOT NULL,
	"tech_service_islr_retained_usd" double precision NOT NULL,
	"tech_service_total_usd" double precision NOT NULL,
	"factoring_fee_usd" double precision NOT NULL,
	"expected_net_usd" double precision NOT NULL,
	"status" "cashea_tranche_status" DEFAULT 'PENDING' NOT NULL,
	"settlement_id" uuid,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cashea_tranches_number_positive" CHECK ("cashea_tranches"."tranche_number" >= 1 AND "cashea_tranches"."gross_amount_usd" > 0)
);
--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "cashea_financed_amount_usd" double precision DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "cashea_orders" ADD CONSTRAINT "cashea_orders_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cashea_orders" ADD CONSTRAINT "cashea_orders_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "public"."cashea_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cashea_orders" ADD CONSTRAINT "cashea_orders_cancelled_by_id_fkey" FOREIGN KEY ("cancelled_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cashea_settlements" ADD CONSTRAINT "cashea_settlements_settled_by_id_fkey" FOREIGN KEY ("settled_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cashea_settlements" ADD CONSTRAINT "cashea_settlements_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cashea_tranches" ADD CONSTRAINT "cashea_tranches_cashea_order_id_fkey" FOREIGN KEY ("cashea_order_id") REFERENCES "public"."cashea_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cashea_tranches" ADD CONSTRAINT "cashea_tranches_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cashea_tranches" ADD CONSTRAINT "cashea_tranches_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "public"."cashea_settlements"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cashea_orders_sale_id" ON "cashea_orders" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "ix_cashea_orders_plan_id" ON "cashea_orders" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "ix_cashea_orders_order_date" ON "cashea_orders" USING btree ("order_date");--> statement-breakpoint
CREATE INDEX "ix_cashea_orders_status" ON "cashea_orders" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cashea_plans_code" ON "cashea_plans" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cashea_plans_single_active_default" ON "cashea_plans" USING btree ("is_default") WHERE "cashea_plans"."is_default" = true AND "cashea_plans"."is_active" = true;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cashea_settlements_number" ON "cashea_settlements" USING btree ("settlement_number");--> statement-breakpoint
CREATE INDEX "ix_cashea_settlements_cycle_start" ON "cashea_settlements" USING btree ("cycle_start_date");--> statement-breakpoint
CREATE INDEX "ix_cashea_settlements_paid_at" ON "cashea_settlements" USING btree ("paid_at");--> statement-breakpoint
CREATE INDEX "ix_cashea_settlements_active_paid_at" ON "cashea_settlements" USING btree ("paid_at") WHERE "cashea_settlements"."voided_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_cashea_tranches_order_number" ON "cashea_tranches" USING btree ("cashea_order_id","tranche_number");--> statement-breakpoint
CREATE INDEX "ix_cashea_tranches_cycle_status" ON "cashea_tranches" USING btree ("cycle_start_date","status");--> statement-breakpoint
CREATE INDEX "ix_cashea_tranches_sale_id" ON "cashea_tranches" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "ix_cashea_tranches_settlement_id" ON "cashea_tranches" USING btree ("settlement_id");--> statement-breakpoint
ALTER SEQUENCE "public"."cashea_settlements_number_seq" OWNED BY "public"."cashea_settlements"."settlement_number";--> statement-breakpoint
INSERT INTO "cashea_plans" (
	"code",
	"name",
	"description",
	"tech_service_rate_pct",
	"factoring_rate_pct",
	"iva_rate_pct",
	"islr_retention_rate_pct",
	"allowed_installments",
	"default_installments",
	"default_initial_pct",
	"is_default",
	"is_active",
	"sort_order"
) VALUES
	('STANDARD_5_4', 'Estándar (5% + 4%)', 'Plan estándar presencial en tienda (5% Serv. Tec. + 4% Factoring)', 5, 4, 16, 2, ARRAY[3, 6], 3, 40, true, true, 10),
	('NIVEL_6', 'Nivel 6 / Sin Inicial (5% + 4%)', 'Clientes Nivel 6 o promoción 0% inicial (5% Serv. Tec. + 4% Factoring)', 5, 4, 16, 2, ARRAY[3, 6], 3, 0, false, true, 20),
	('PRIMEROS_6', 'Los Primeros 6 (5% + 4%)', 'Beneficio hasta 6 cuotas con inicial variable según nivel (5% Serv. Tec. + 4% Factoring)', 5, 4, 16, 2, ARRAY[3, 6], 6, NULL, false, true, 30),
	('REMOTE_4_4', 'Remote / Link de Pago (4% + 4%)', 'Venta remota o link de pago QR (4% Serv. Tec. + 4% Factoring)', 4, 4, 16, 2, ARRAY[3, 6], 3, 40, false, true, 40),
	('CLUB_6_SEP_4_4', 'Club de los 6 / Promo Sep (4% + 4%)', 'Campaña presencial histórica septiembre 2026 (4% Serv. Tec. + 4% Factoring)', 4, 4, 16, 2, ARRAY[3, 6], 6, NULL, false, false, 85),
	('VENEZUELA_CREO_EN_TI_4_24', 'Venezuela Creo en Ti (4% + 2.4%)', 'Campaña histórica agosto-septiembre 2026 (4% Serv. Tec. + 2.4% Factoring)', 4, 2.4, 16, 2, ARRAY[3, 6], 6, NULL, false, false, 90)
ON CONFLICT ("code") DO NOTHING;
