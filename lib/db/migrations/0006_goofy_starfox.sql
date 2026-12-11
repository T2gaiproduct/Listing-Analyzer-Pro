ALTER TABLE "business_advisor_chats" ADD COLUMN "training_eligible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "business_documents" ADD COLUMN "training_eligible" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "business_advisor_chats_training_idx" ON "business_advisor_chats" USING btree ("training_eligible");--> statement-breakpoint
CREATE INDEX "business_documents_training_idx" ON "business_documents" USING btree ("training_eligible");