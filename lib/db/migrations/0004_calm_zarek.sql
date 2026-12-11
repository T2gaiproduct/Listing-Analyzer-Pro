CREATE TABLE "business_advisor_chunks" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"message_id" integer NOT NULL,
	"chunk_text" text NOT NULL,
	"embedding" vector(1536),
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_advisor_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"document_id" integer,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "business_advisor_chunks_workspace_idx" ON "business_advisor_chunks" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "business_advisor_chunks_message_idx" ON "business_advisor_chunks" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "business_advisor_messages_ws_created_idx" ON "business_advisor_messages" USING btree ("workspace_id","created_at");