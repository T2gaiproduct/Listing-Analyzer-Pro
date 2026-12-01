import { defineConfig } from "drizzle-kit";
import path from "path";

// `drizzle-kit generate` / `check` work offline (no DB needed).
// `migrate` / `push` need DATABASE_URL.
const needsDb = !/\b(generate|check)\b/.test(process.argv.join(" "));
if (needsDb && !process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL, ensure the database is provisioned");
}

export default defineConfig({
  schema: path.join(__dirname, "./src/schema/index.ts"),
  // Versioned SQL migrations — committed to git, applied by `pnpm db:migrate`.
  // DRIZZLE_MIGRATIONS_OUT is only used by scripts/check-migrations.mjs (temp copy).
  out: process.env.DRIZZLE_MIGRATIONS_OUT ?? "./migrations", // relative to lib/db
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "",
  },
  migrations: {
    table: "__drizzle_migrations",
    schema: "drizzle",
  },
  strict: true,
  verbose: true,
});
