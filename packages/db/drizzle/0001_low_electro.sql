ALTER TABLE "carts" ADD COLUMN "active_constraints" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "order_confirmations" ADD COLUMN "round" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "order_confirmations" ADD COLUMN "parent_confirmation_id" uuid;--> statement-breakpoint
ALTER TABLE "order_confirmations" ADD CONSTRAINT "order_confirmations_parent_confirmation_id_order_confirmations_id_fk" FOREIGN KEY ("parent_confirmation_id") REFERENCES "public"."order_confirmations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_confirmations" ADD CONSTRAINT "order_confirmations_round_check" CHECK ("order_confirmations"."round" IN (1, 2));