-- Reconcile the two existing databases (live ecomm-guru + staging) with the schema code.
-- Before migrations existed, live and staging drifted in a few index/constraint NAMES and
-- in indexes created at boot by artifacts/api-server/src/lib/ensure-native-auth-schema.ts.
-- Every statement is idempotent so this is safe on: a fresh DB, live, and staging.
-- Hand-edited from `drizzle-kit generate` output (snapshot 0001 is the generated one).

-- 1) Native-auth indexes (already exist on live + staging via boot DDL; new on fresh DBs).
CREATE INDEX IF NOT EXISTS "auth_credentials_email_idx" ON "auth_credentials" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_email_verification_codes_email_idx" ON "auth_email_verification_codes" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_oauth_identities_user_id_idx" ON "auth_oauth_identities" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_password_reset_codes_email_idx" ON "auth_password_reset_codes" USING btree (lower("email"));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_sessions_user_id_idx" ON "auth_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "auth_sessions_expires_at_idx" ON "auth_sessions" USING btree ("expires_at");--> statement-breakpoint

-- 2) One OAuth identity per (provider, account). Exists on live; missing on staging.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'auth_oauth_identities_provider_provider_account_id_key') THEN
    ALTER TABLE "auth_oauth_identities" ADD CONSTRAINT "auth_oauth_identities_provider_provider_account_id_key" UNIQUE ("provider", "provider_account_id");
  END IF;
END $$;--> statement-breakpoint

-- 3) Live uses Postgres default names (*_key); schema code / staging use Drizzle names (*_unique).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'content_marketplaces_slug_key')
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'content_marketplaces_slug_unique') THEN
    ALTER TABLE "content_marketplaces" RENAME CONSTRAINT "content_marketplaces_slug_key" TO "content_marketplaces_slug_unique";
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'graphics_product_categories_name_key')
     AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'graphics_product_categories_name_unique') THEN
    ALTER TABLE "graphics_product_categories" RENAME CONSTRAINT "graphics_product_categories_name_key" TO "graphics_product_categories_name_unique";
  END IF;
END $$;--> statement-breakpoint

-- 4) Live has a duplicate UNIQUE (slug, category) next to image_prompt_templates_slug_category_uidx
--    (same columns). Drop only the duplicate; the uidx index keeps uniqueness enforced.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'image_prompt_templates_slug_category_key')
     AND EXISTS (SELECT 1 FROM pg_class WHERE relname = 'image_prompt_templates_slug_category_uidx' AND relkind = 'i') THEN
    ALTER TABLE "image_prompt_templates" DROP CONSTRAINT "image_prompt_templates_slug_category_key";
  END IF;
END $$;
