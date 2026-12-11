CREATE TABLE "business_advisor_chats" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"title" text DEFAULT 'New chat' NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "business_advisor_messages" ADD COLUMN "chat_id" integer;--> statement-breakpoint
CREATE INDEX "business_advisor_chats_ws_updated_idx" ON "business_advisor_chats" USING btree ("workspace_id","updated_at");--> statement-breakpoint
CREATE INDEX "business_advisor_chats_ws_pinned_idx" ON "business_advisor_chats" USING btree ("workspace_id","pinned");--> statement-breakpoint
CREATE INDEX "business_advisor_messages_chat_created_idx" ON "business_advisor_messages" USING btree ("chat_id","created_at");