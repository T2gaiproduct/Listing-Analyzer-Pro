CREATE TABLE "amazon_browse_categories" (
	"id" serial PRIMARY KEY NOT NULL,
	"browse_node_id" text NOT NULL,
	"browse_path" text NOT NULL,
	"label" text NOT NULL,
	"source_filename" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "amazon_browse_categories_browse_node_id_uidx" ON "amazon_browse_categories" USING btree ("browse_node_id");--> statement-breakpoint
CREATE UNIQUE INDEX "amazon_browse_categories_browse_path_uidx" ON "amazon_browse_categories" USING btree ("browse_path");