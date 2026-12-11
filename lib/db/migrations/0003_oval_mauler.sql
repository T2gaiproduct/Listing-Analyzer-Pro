CREATE TABLE "business_data_quality_issues" (
	"id" serial PRIMARY KEY NOT NULL,
	"document_id" integer NOT NULL,
	"workspace_id" integer NOT NULL,
	"sheet_name" text,
	"row_number" integer,
	"field_name" text,
	"issue_type" text NOT NULL,
	"details" text DEFAULT '' NOT NULL,
	"resolution_status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_documents" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"uploaded_by" text NOT NULL,
	"file_name" text NOT NULL,
	"mime_type" text DEFAULT 'application/octet-stream' NOT NULL,
	"file_size" integer DEFAULT 0 NOT NULL,
	"checksum" text NOT NULL,
	"storage_key" text NOT NULL,
	"file_type" text DEFAULT '' NOT NULL,
	"report_type" text DEFAULT 'unknown' NOT NULL,
	"classification_confidence" real,
	"period_start" timestamp,
	"period_end" timestamp,
	"status" text DEFAULT 'pending' NOT NULL,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_goals" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"goal_type" text NOT NULL,
	"target_value" real,
	"target_period" text,
	"priority" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_metric_facts" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"document_id" integer NOT NULL,
	"marketplace" text,
	"asin" text,
	"sku" text,
	"metric_name" text NOT NULL,
	"metric_value" real NOT NULL,
	"currency" text,
	"metric_date" timestamp,
	"source_row" integer,
	"source_sheet" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_processing_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"document_id" integer NOT NULL,
	"workspace_id" integer NOT NULL,
	"job_type" text DEFAULT 'validate_classify_extract' NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"error_code" text,
	"error_message" text,
	"started_at" timestamp,
	"completed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "business_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"brand_name" text DEFAULT '' NOT NULL,
	"marketplace" text DEFAULT 'amazon' NOT NULL,
	"region" text DEFAULT '' NOT NULL,
	"store_identifier" text,
	"business_model" text,
	"reporting_currency" text DEFAULT 'USD' NOT NULL,
	"reporting_period_start" timestamp,
	"reporting_period_end" timestamp,
	"asin_sku_scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "business_data_quality_issues_document_idx" ON "business_data_quality_issues" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "business_data_quality_issues_workspace_idx" ON "business_data_quality_issues" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "business_documents_workspace_idx" ON "business_documents" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "business_documents_workspace_checksum_idx" ON "business_documents" USING btree ("workspace_id","checksum");--> statement-breakpoint
CREATE INDEX "business_goals_workspace_idx" ON "business_goals" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "business_metric_facts_ws_metric_date_idx" ON "business_metric_facts" USING btree ("workspace_id","metric_name","metric_date");--> statement-breakpoint
CREATE INDEX "business_metric_facts_document_idx" ON "business_metric_facts" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "business_processing_jobs_document_idx" ON "business_processing_jobs" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "business_processing_jobs_workspace_idx" ON "business_processing_jobs" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "business_profiles_workspace_uniq" ON "business_profiles" USING btree ("workspace_id");