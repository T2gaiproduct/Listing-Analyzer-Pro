CREATE TABLE "audits" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text DEFAULT '' NOT NULL,
	"created_by_user_id" text,
	"workspace_id" integer,
	"project_name" text,
	"product_name" text NOT NULL,
	"product_description" text,
	"asin" text,
	"brand_name" text,
	"category" text,
	"title" text NOT NULL,
	"bullet_points" jsonb NOT NULL,
	"image_urls" jsonb NOT NULL,
	"target_keywords" jsonb NOT NULL,
	"store_description_html" text,
	"overall_score" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"result" jsonb,
	"generated_content" jsonb,
	"source_listing_content" jsonb,
	"generated_images" jsonb,
	"image_records" jsonb,
	"current_step" integer DEFAULT 1,
	"reference_research" jsonb,
	"content_marketplace_id" integer,
	"project_origin" text,
	"import_marketplace" text,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "competitors" (
	"id" serial PRIMARY KEY NOT NULL,
	"audit_id" integer NOT NULL,
	"product_name" text NOT NULL,
	"asin" text,
	"title" text NOT NULL,
	"bullet_points" jsonb NOT NULL,
	"image_count" integer DEFAULT 0 NOT NULL,
	"target_keywords" jsonb NOT NULL,
	"overall_score" integer DEFAULT 0 NOT NULL,
	"strengths" jsonb NOT NULL,
	"weaknesses" jsonb,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"price_monthly" integer DEFAULT 0 NOT NULL,
	"price_yearly" integer DEFAULT 0 NOT NULL,
	"ai_credits" integer DEFAULT 0 NOT NULL,
	"image_credits" integer DEFAULT 0 NOT NULL,
	"audit_credits" integer DEFAULT 0 NOT NULL,
	"team_members" integer DEFAULT 1 NOT NULL,
	"credit_allocations" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"features" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"excluded_features" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"enabled_features" jsonb,
	"is_active" boolean DEFAULT true NOT NULL,
	"is_trial" boolean DEFAULT false NOT NULL,
	"trial_days" integer DEFAULT 0 NOT NULL,
	"tag" varchar(50),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_highlighted" boolean DEFAULT false NOT NULL,
	"cta_text" varchar(100),
	"stripe_price_id_monthly" text,
	"stripe_price_id_yearly" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_packs" (
	"id" serial PRIMARY KEY NOT NULL,
	"credit_type" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"price_cents" integer DEFAULT 0 NOT NULL,
	"label" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"activity_name" text NOT NULL,
	"feature_type" text NOT NULL,
	"credit_type" text DEFAULT 'audit' NOT NULL,
	"credits_required" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "credit_rules_feature_type_unique" UNIQUE("feature_type")
);
--> statement-breakpoint
CREATE TABLE "credit_transactions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"credit_type" text NOT NULL,
	"amount" integer NOT NULL,
	"reason" text,
	"feature_type" text,
	"metadata" jsonb,
	"workspace_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credits" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"ai_credits" integer DEFAULT 0 NOT NULL,
	"image_credits" integer DEFAULT 0 NOT NULL,
	"audit_credits" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "credits_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "member_credits" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"workspace_member_id" integer NOT NULL,
	"member_id" integer,
	"ai_credits" integer DEFAULT 0 NOT NULL,
	"image_credits" integer DEFAULT 0 NOT NULL,
	"audit_credits" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "member_credits_workspace_member_uniq" UNIQUE("workspace_member_id")
);
--> statement-breakpoint
CREATE TABLE "workspace_credits" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"ai_credits" integer DEFAULT 0 NOT NULL,
	"image_credits" integer DEFAULT 0 NOT NULL,
	"audit_credits" integer DEFAULT 0 NOT NULL,
	"pool_is_net" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_credits_workspace_id_unique" UNIQUE("workspace_id")
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"description" text,
	"discount_percent" integer,
	"discount_amount" real,
	"max_uses" integer DEFAULT 1 NOT NULL,
	"used_count" integer DEFAULT 0 NOT NULL,
	"expiry_date" timestamp,
	"is_active" boolean DEFAULT true NOT NULL,
	"applies_to" jsonb DEFAULT '[]'::jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"amount" real NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"status" text DEFAULT 'unpaid' NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"coupon_code" text,
	"discount_amount" real,
	"due_date" timestamp,
	"paid_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"plan_id" integer,
	"amount" real NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"gateway" text NOT NULL,
	"gateway_payment_id" text,
	"invoice_id" integer,
	"coupon_code" text,
	"discount_amount" real,
	"metadata" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" serial PRIMARY KEY NOT NULL,
	"payment_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"amount" real NOT NULL,
	"reason" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"processed_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "admin_invites" (
	"id" serial PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"role_id" integer NOT NULL,
	"invite_token" text,
	"invited_by_user_id" text,
	"accepted_at" timestamp,
	"accepted_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "admin_invites_email_unique" UNIQUE("email"),
	CONSTRAINT "admin_invites_invite_token_unique" UNIQUE("invite_token")
);
--> statement-breakpoint
CREATE TABLE "admin_roles" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "admin_roles_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "admin_users" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"role_id" integer NOT NULL,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "admin_users_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"admin_user_id" text NOT NULL,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text,
	"metadata" jsonb,
	"ip_address" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "downloads" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"audit_id" integer,
	"type" text NOT NULL,
	"filename" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"message" text NOT NULL,
	"link" text,
	"read" boolean DEFAULT false NOT NULL,
	"sent_at" timestamp DEFAULT now() NOT NULL,
	"read_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"value" text NOT NULL,
	"category" text DEFAULT 'general' NOT NULL,
	"is_secret" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "settings_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "blog_posts" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar(255) NOT NULL,
	"slug" varchar(255) NOT NULL,
	"excerpt" text,
	"content" text,
	"featured_image" varchar(500),
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"published_at" timestamp,
	"scheduled_at" timestamp,
	"seo_title" varchar(255),
	"seo_description" text,
	"tags" text[] DEFAULT '{}',
	"category" varchar(100),
	"author" varchar(100),
	"read_minutes" integer DEFAULT 5,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "blog_posts_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "cms_content" (
	"id" serial PRIMARY KEY NOT NULL,
	"page_slug" varchar(100) NOT NULL,
	"section_key" varchar(100) NOT NULL,
	"field_key" varchar(100) NOT NULL,
	"value" text,
	"updated_at" timestamp DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE "cms_pages" (
	"id" serial PRIMARY KEY NOT NULL,
	"title" varchar(255) NOT NULL,
	"slug" varchar(255) NOT NULL,
	"description" text,
	"status" varchar(20) DEFAULT 'draft' NOT NULL,
	"published_at" timestamp,
	"scheduled_at" timestamp,
	"seo_title" varchar(255),
	"seo_description" text,
	"is_system" boolean DEFAULT false,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "cms_pages_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "faqs" (
	"id" serial PRIMARY KEY NOT NULL,
	"question" text NOT NULL,
	"answer" text NOT NULL,
	"category" varchar(100),
	"is_published" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "form_submissions" (
	"id" serial PRIMARY KEY NOT NULL,
	"form_type" varchar(50) NOT NULL,
	"email" varchar(255),
	"name" varchar(100),
	"data" jsonb,
	"is_read" boolean DEFAULT false,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_files" (
	"id" serial PRIMARY KEY NOT NULL,
	"filename" varchar(255) NOT NULL,
	"url" varchar(1000) NOT NULL,
	"mime_type" varchar(100),
	"size" integer,
	"folder" varchar(100) DEFAULT 'general',
	"alt" varchar(255),
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "nav_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"label" varchar(100) NOT NULL,
	"href" varchar(500) NOT NULL,
	"location" varchar(20) DEFAULT 'header' NOT NULL,
	"sort_order" integer DEFAULT 0,
	"is_active" boolean DEFAULT true,
	"is_cta" boolean DEFAULT false,
	"opens_new_tab" boolean DEFAULT false,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "seo_settings" (
	"id" serial PRIMARY KEY NOT NULL,
	"page_slug" varchar(100) NOT NULL,
	"meta_title" varchar(255),
	"meta_description" text,
	"keywords" text,
	"og_title" varchar(255),
	"og_description" text,
	"og_image" varchar(500),
	"schema_markup" text,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "seo_settings_page_slug_unique" UNIQUE("page_slug")
);
--> statement-breakpoint
CREATE TABLE "testimonials" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(100) NOT NULL,
	"role" varchar(100),
	"company" varchar(100),
	"avatar" varchar(500),
	"content" text NOT NULL,
	"rating" integer DEFAULT 5,
	"is_published" boolean DEFAULT true,
	"is_video" boolean DEFAULT false,
	"video_url" varchar(500),
	"sort_order" integer DEFAULT 0,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_profiles" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"full_name" varchar(200),
	"company_name" varchar(200),
	"phone" varchar(50),
	"country" varchar(100),
	"gst_number" varchar(50),
	"website_url" varchar(500),
	"team_size" integer,
	"onboarding_completed" boolean DEFAULT false NOT NULL,
	"stripe_customer_id" text,
	"avatar_url" text,
	"login_email" varchar(255),
	"notification_preferences" jsonb,
	"account_banned" boolean DEFAULT false NOT NULL,
	"account_locked" boolean DEFAULT false NOT NULL,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "user_profiles_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"plan_id" integer,
	"billing_cycle" varchar(10) DEFAULT 'monthly' NOT NULL,
	"status" varchar(20) DEFAULT 'trial' NOT NULL,
	"trial_ends_at" timestamp,
	"current_period_start" timestamp,
	"current_period_end" timestamp,
	"card_last4" varchar(4),
	"card_brand" varchar(20),
	"auto_renew" boolean DEFAULT true NOT NULL,
	"coupon_code" varchar(50),
	"discount_amount" integer DEFAULT 0 NOT NULL,
	"stripe_subscription_id" text,
	"stripe_checkout_session_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "team_members" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"member_user_id" text,
	"invited_email" text NOT NULL,
	"invited_name" varchar(200) NOT NULL,
	"role" text DEFAULT 'editor' NOT NULL,
	"role_id" integer,
	"status" text DEFAULT 'pending' NOT NULL,
	"invite_token" text NOT NULL,
	"invited_at" timestamp DEFAULT now() NOT NULL,
	"accepted_at" timestamp,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	CONSTRAINT "team_members_invite_token_unique" UNIQUE("invite_token")
);
--> statement-breakpoint
CREATE TABLE "workspace_members" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer NOT NULL,
	"user_id" text,
	"invited_email" text NOT NULL,
	"invited_name" text DEFAULT '' NOT NULL,
	"role_id" integer,
	"legacy_role" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"invite_token" text NOT NULL,
	"invited_at" timestamp DEFAULT now() NOT NULL,
	"accepted_at" timestamp,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	CONSTRAINT "workspace_members_invite_token_unique" UNIQUE("invite_token"),
	CONSTRAINT "workspace_members_workspace_user_uniq" UNIQUE("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "workspace_roles" (
	"id" serial PRIMARY KEY NOT NULL,
	"account_owner_id" text,
	"workspace_id" integer,
	"name" text NOT NULL,
	"description" text,
	"permissions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"legacy_role_key" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_roles_account_name_uniq" UNIQUE("account_owner_id","name")
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" serial PRIMARY KEY NOT NULL,
	"account_owner_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"client_label" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"preserve_legacy_permissions" boolean DEFAULT true NOT NULL,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "graphics_projects" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"created_by_user_id" text,
	"workspace_id" integer,
	"team_id" text,
	"audit_id" integer,
	"name" text DEFAULT 'Untitled Project' NOT NULL,
	"product_name" text NOT NULL,
	"category" text,
	"source_image_urls" text[],
	"status" text DEFAULT 'draft' NOT NULL,
	"lifestyle_count" integer DEFAULT 0 NOT NULL,
	"feature_count" integer DEFAULT 0 NOT NULL,
	"image_records" jsonb,
	"generated_count" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "videos_projects" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" integer,
	"team_id" text,
	"audit_id" integer,
	"name" text DEFAULT 'Untitled Video' NOT NULL,
	"product_name" text NOT NULL,
	"category" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"video_url" text,
	"thumbnail_url" text,
	"duration" integer,
	"script" text,
	"style" text,
	"error_message" text,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_projects" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" integer,
	"team_id" text,
	"audit_id" integer,
	"name" text DEFAULT 'Untitled Campaign' NOT NULL,
	"product_name" text NOT NULL,
	"category" text,
	"asin" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"platform" text DEFAULT 'amazon' NOT NULL,
	"current_step" integer DEFAULT 1 NOT NULL,
	"amazon_profile_id" text,
	"amazon_campaign_id" text,
	"amazon_ad_group_id" text,
	"daily_budget_cents" integer,
	"budget" integer,
	"spend" integer DEFAULT 0 NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"conversions" integer DEFAULT 0 NOT NULL,
	"targeting" jsonb,
	"keyword_data" jsonb,
	"sources_snapshot" jsonb,
	"creative_urls" jsonb,
	"error_message" text,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pinned_projects" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" integer,
	"item_type" text NOT NULL,
	"item_id" integer NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "pinned_projects_user_type_item_uniq" UNIQUE("user_id","item_type","item_id")
);
--> statement-breakpoint
CREATE TABLE "amazon_publish_jobs" (
	"id" serial PRIMARY KEY NOT NULL,
	"audit_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"marketplace" text NOT NULL,
	"sku" text NOT NULL,
	"status" text NOT NULL,
	"response" jsonb,
	"error_message" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "amazon_seller_connections" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"seller_id" text NOT NULL,
	"refresh_token" text NOT NULL,
	"marketplace_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"connected_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "amazon_seller_connections_user_id_unique" UNIQUE("user_id")
);
--> statement-breakpoint
CREATE TABLE "product_orders" (
	"id" serial PRIMARY KEY NOT NULL,
	"audit_id" integer NOT NULL,
	"workspace_id" integer,
	"order_number" text NOT NULL,
	"marketplace" text NOT NULL,
	"customer_name" text NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"status" text NOT NULL,
	"payment_status" text DEFAULT 'pending' NOT NULL,
	"ordered_at" timestamp NOT NULL,
	"tracking_number" text,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_marketplace_listings" (
	"id" serial PRIMARY KEY NOT NULL,
	"audit_id" integer NOT NULL,
	"workspace_id" integer,
	"marketplace" text NOT NULL,
	"status" text NOT NULL,
	"sku" text,
	"price_cents" integer,
	"currency" text DEFAULT 'USD' NOT NULL,
	"inventory" integer,
	"published_at" timestamp,
	"listing_url" text,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_profiles" (
	"audit_id" integer PRIMARY KEY NOT NULL,
	"sku" text NOT NULL,
	"priority" text DEFAULT 'medium' NOT NULL,
	"assigned_manager" text,
	"reference_links" text,
	"drive_folder_url" text,
	"workflow_template" text NOT NULL,
	"target_marketplaces" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sellermate_agent_tools" (
	"id" serial PRIMARY KEY NOT NULL,
	"agent_id" integer NOT NULL,
	"workspace_id" integer NOT NULL,
	"tool_name" text NOT NULL,
	"enabled" integer DEFAULT 1 NOT NULL,
	"requires_approval" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sellermate_agents" (
	"id" serial PRIMARY KEY NOT NULL,
	"workspace_id" integer,
	"user_id" text,
	"slug" text,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"system_prompt" text NOT NULL,
	"icon" text DEFAULT 'sparkles' NOT NULL,
	"model" text DEFAULT 'gpt-5.4' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"execution_provider" text DEFAULT 'native' NOT NULL,
	"make_agent_id" text,
	"is_default" integer DEFAULT 0 NOT NULL,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sellermate_memory" (
	"id" serial PRIMARY KEY NOT NULL,
	"agent_id" integer NOT NULL,
	"workspace_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"memory_key" text,
	"memory_type" text DEFAULT 'file' NOT NULL,
	"content" text NOT NULL,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sellermate_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"thread_id" integer NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"metadata" text,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sellermate_threads" (
	"id" serial PRIMARY KEY NOT NULL,
	"agent_id" integer NOT NULL,
	"workspace_id" integer NOT NULL,
	"user_id" text NOT NULL,
	"title" text DEFAULT 'New chat' NOT NULL,
	"external_conversation_id" text,
	"is_deleted" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp,
	"last_message_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_marketplaces" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"enabled" integer DEFAULT 1 NOT NULL,
	"is_default" integer DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"ai_instructions" text NOT NULL,
	"rules" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "content_marketplaces_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "audit_content_variants" (
	"id" serial PRIMARY KEY NOT NULL,
	"audit_id" integer NOT NULL,
	"content_marketplace_id" integer NOT NULL,
	"generated_content" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "image_prompt_templates" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"category" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"enabled" integer DEFAULT 1 NOT NULL,
	"is_system" integer DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"prompt_template" text NOT NULL,
	"headline_template" text,
	"body_template" text,
	"metadata" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "graphics_module_examples" (
	"id" serial PRIMARY KEY NOT NULL,
	"product_category_name" text NOT NULL,
	"template_category" text DEFAULT 'graphics' NOT NULL,
	"template_slug" text NOT NULL,
	"example_image_url" text NOT NULL,
	"display_order" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "graphics_product_categories" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"is_system" integer DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "graphics_product_categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "auth_credentials" (
	"user_id" text PRIMARY KEY NOT NULL,
	"email" varchar(255) NOT NULL,
	"email_verified" integer DEFAULT 0 NOT NULL,
	"password_hash" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_email_verification_codes" (
	"user_id" text PRIMARY KEY NOT NULL,
	"email" varchar(255) NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_oauth_identities" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "auth_oauth_identities_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"user_id" text NOT NULL,
	"provider" varchar(32) NOT NULL,
	"provider_account_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_password_reset_codes" (
	"user_id" text PRIMARY KEY NOT NULL,
	"email" varchar(255) NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_password_reset_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "auth_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_skills" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"skill_type" text DEFAULT 'product_content' NOT NULL,
	"category" text DEFAULT '' NOT NULL,
	"marketplace_slug" text DEFAULT 'amazon' NOT NULL,
	"ai_model" text DEFAULT '' NOT NULL,
	"instructions_text" text DEFAULT '' NOT NULL,
	"content_marketplace_id" integer,
	"image_prompt_template_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ai_skills_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "ai_skill_types" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"label" text NOT NULL,
	"catalog_group" text DEFAULT 'other' NOT NULL,
	"editor_mode" text DEFAULT 'generic' NOT NULL,
	"handler_key" text,
	"description" text,
	"enabled" integer DEFAULT 1 NOT NULL,
	"is_builtin" integer DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "ai_skill_types_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "competitors" ADD CONSTRAINT "competitors_audit_id_audits_id_fk" FOREIGN KEY ("audit_id") REFERENCES "public"."audits"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sellermate_agent_tools" ADD CONSTRAINT "sellermate_agent_tools_agent_id_sellermate_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."sellermate_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sellermate_memory" ADD CONSTRAINT "sellermate_memory_agent_id_sellermate_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."sellermate_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sellermate_messages" ADD CONSTRAINT "sellermate_messages_thread_id_sellermate_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."sellermate_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sellermate_threads" ADD CONSTRAINT "sellermate_threads_agent_id_sellermate_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."sellermate_agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audit_content_variants_audit_marketplace_uidx" ON "audit_content_variants" USING btree ("audit_id","content_marketplace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "image_prompt_templates_slug_category_uidx" ON "image_prompt_templates" USING btree ("slug","category");