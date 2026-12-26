CREATE TABLE "conversation_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"client_message_id" text,
	"metadata_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_messages_conv_seq_unique" UNIQUE("conversation_id","seq"),
	CONSTRAINT "conversation_messages_conv_client_msg_unique" UNIQUE("conversation_id","client_message_id"),
	CONSTRAINT "conversation_messages_seq_positive_check" CHECK ("conversation_messages"."seq" >= 1),
	CONSTRAINT "conversation_messages_role_check" CHECK ("conversation_messages"."role" IN ('user', 'assistant'))
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"title" text DEFAULT 'New conversation' NOT NULL,
	"approval_state" text DEFAULT 'IDLE' NOT NULL,
	"pending_approval_json" jsonb,
	"last_recommendations_json" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active_context_json" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_order_id" uuid,
	"turn_number" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"processing_lock_until" timestamp with time zone,
	"processing_token" uuid,
	"last_message_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversations_approval_state_check" CHECK ("conversations"."approval_state" IN ('IDLE', 'AWAITING_CLARIFICATION', 'AWAITING_ORDER_APPROVAL', 'AWAITING_ADDITIONAL_APPROVAL', 'ORDER_PLACED')),
	CONSTRAINT "conversations_turn_number_check" CHECK ("conversations"."turn_number" >= 0),
	CONSTRAINT "conversations_version_check" CHECK ("conversations"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "conversation_messages" ADD CONSTRAINT "conversation_messages_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_last_order_id_orders_id_fk" FOREIGN KEY ("last_order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "conversation_messages_conv_seq_idx" ON "conversation_messages" USING btree ("conversation_id","seq");--> statement-breakpoint
CREATE INDEX "conversations_user_last_msg_idx" ON "conversations" USING btree ("user_id","last_message_at");--> statement-breakpoint
CREATE INDEX "conversations_user_archived_idx" ON "conversations" USING btree ("user_id","archived_at");