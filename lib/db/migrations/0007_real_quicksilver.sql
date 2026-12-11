ALTER TABLE "business_advisor_chunks" ALTER COLUMN "message_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "business_advisor_chunks" ADD COLUMN "document_id" integer;--> statement-breakpoint
ALTER TABLE "business_advisor_chunks" ADD COLUMN "source_type" text DEFAULT 'message' NOT NULL;--> statement-breakpoint
CREATE INDEX "business_advisor_chunks_document_idx" ON "business_advisor_chunks" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "business_advisor_chunks_source_idx" ON "business_advisor_chunks" USING btree ("workspace_id","source_type");