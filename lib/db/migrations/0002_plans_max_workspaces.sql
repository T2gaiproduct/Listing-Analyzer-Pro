ALTER TABLE "plans" ADD COLUMN IF NOT EXISTS "max_workspaces" integer DEFAULT 1 NOT NULL;
