import { sql } from "drizzle-orm";
import { pgTable, text, timestamp, varchar, integer, index, unique } from "drizzle-orm/pg-core";

// Index / constraint names below match what ensure-native-auth-schema.ts creates at boot,
// so Drizzle migrations and the runtime DDL agree on the same objects.

/** Local credentials keyed by existing Clerk-style user_id (preserved on import). */
export const authCredentialsTable = pgTable("auth_credentials", {
  userId: text("user_id").primaryKey(),
  email: varchar("email", { length: 255 }).notNull(),
  emailVerified: integer("email_verified").notNull().default(0),
  passwordHash: text("password_hash"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => [index("auth_credentials_email_idx").on(sql`lower(${t.email})`)]);

export const authOauthIdentitiesTable = pgTable("auth_oauth_identities", {
  id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
  userId: text("user_id").notNull(),
  provider: varchar("provider", { length: 32 }).notNull(),
  providerAccountId: text("provider_account_id").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  unique("auth_oauth_identities_provider_provider_account_id_key").on(t.provider, t.providerAccountId),
  index("auth_oauth_identities_user_id_idx").on(t.userId),
]);

export const authSessionsTable = pgTable("auth_sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [
  index("auth_sessions_user_id_idx").on(t.userId),
  index("auth_sessions_expires_at_idx").on(t.expiresAt),
]);

export const authPasswordResetTokensTable = pgTable("auth_password_reset_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: text("user_id").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/** Short-lived 6-digit password reset codes (one row per user). */
export const authPasswordResetCodesTable = pgTable("auth_password_reset_codes", {
  userId: text("user_id").primaryKey(),
  email: varchar("email", { length: 255 }).notNull(),
  codeHash: text("code_hash").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("auth_password_reset_codes_email_idx").on(sql`lower(${t.email})`)]);

/** Short-lived 6-digit email verification codes (sign-up / unverified sign-in). */
export const authEmailVerificationCodesTable = pgTable("auth_email_verification_codes", {
  userId: text("user_id").primaryKey(),
  email: varchar("email", { length: 255 }).notNull(),
  codeHash: text("code_hash").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => [index("auth_email_verification_codes_email_idx").on(sql`lower(${t.email})`)]);

export type AuthCredential = typeof authCredentialsTable.$inferSelect;
export type AuthSession = typeof authSessionsTable.$inferSelect;
