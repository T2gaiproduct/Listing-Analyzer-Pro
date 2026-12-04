/**
 * Integration: createNotification respects Projects/Team/Billing/Audits toggles.
 * Run: DATABASE_URL=... pnpm --filter @workspace/api-server exec tsx src/lib/notification-delivery.integration.ts
 */
import assert from "node:assert/strict";
import { and, eq, sql } from "drizzle-orm";
import { db, notificationsTable, userProfilesTable } from "@workspace/db";
import {
  getUserNotificationPreferences,
  updateUserNotificationPreferences,
} from "./notification-preferences.js";
import { createNotification } from "./notifications.js";

const TEST_USER = "notif-prefs-integration-user";

async function countNotifs(type: string): Promise<number> {
  const rows = await db
    .select({ id: notificationsTable.id })
    .from(notificationsTable)
    .where(and(
      eq(notificationsTable.userId, TEST_USER),
      eq(notificationsTable.type, type),
      sql`${notificationsTable.title} like 'Prefs test%'`,
    ));
  return rows.length;
}

async function main(): Promise<void> {
  await db.delete(notificationsTable).where(and(
    eq(notificationsTable.userId, TEST_USER),
    sql`${notificationsTable.title} like 'Prefs test%'`,
  ));

  const [existing] = await db
    .select({ id: userProfilesTable.id })
    .from(userProfilesTable)
    .where(eq(userProfilesTable.userId, TEST_USER))
    .limit(1);
  if (!existing) {
    await db.insert(userProfilesTable).values({ userId: TEST_USER });
  }

  // Both off → no in-app row
  await updateUserNotificationPreferences(TEST_USER, {
    projects: false,
    email: { projects: false },
  });
  let r = await createNotification({
    userId: TEST_USER,
    type: "project_pinned",
    title: "Prefs test both off",
    message: "should skip",
    skipEmail: true,
  });
  assert.equal(r.deliveredInApp, false);
  assert.equal(r.deliveredEmail, false);
  assert.equal(await countNotifs("project_pinned"), 0);

  // In-app on, email off → row created
  await updateUserNotificationPreferences(TEST_USER, {
    projects: true,
    email: { projects: false },
  });
  r = await createNotification({
    userId: TEST_USER,
    type: "project_renamed",
    title: "Prefs test in-app on",
    message: "should store",
    skipEmail: true,
  });
  assert.equal(r.deliveredInApp, true);
  assert.equal(r.deliveredEmail, false);
  assert.equal(await countNotifs("project_renamed"), 1);

  // In-app off, email on → no row, but email channel flagged (skipEmail forces deliveredEmail false)
  await updateUserNotificationPreferences(TEST_USER, {
    billing: false,
    email: { billing: true },
  });
  r = await createNotification({
    userId: TEST_USER,
    type: "credit_low",
    title: "Prefs test email only",
    message: "email channel only",
    skipEmail: true,
  });
  assert.equal(r.deliveredInApp, false);
  assert.equal(r.deliveredEmail, false); // skipped intentionally
  assert.equal(await countNotifs("credit_low"), 0);

  // Email channel without skipEmail should mark deliveredEmail (SMTP may no-op in local)
  r = await createNotification({
    userId: TEST_USER,
    type: "credit_depleted",
    title: "Prefs test email only send",
    message: "email channel flagged",
  });
  assert.equal(r.deliveredInApp, false);
  assert.equal(r.deliveredEmail, true);
  assert.equal(await countNotifs("credit_depleted"), 0);

  // Audits both on → in-app row
  await updateUserNotificationPreferences(TEST_USER, {
    audits: true,
    email: { audits: true },
  });
  r = await createNotification({
    userId: TEST_USER,
    type: "audit_completed",
    title: "Prefs test audits on",
    message: "should store",
    skipEmail: true,
  });
  assert.equal(r.deliveredInApp, true);
  assert.ok((await getUserNotificationPreferences(TEST_USER)).audits);

  // Team both off
  await updateUserNotificationPreferences(TEST_USER, {
    team: false,
    email: { team: false },
  });
  r = await createNotification({
    userId: TEST_USER,
    type: "team_invite",
    title: "Prefs test team off",
    message: "should skip",
  });
  assert.equal(r.deliveredInApp, false);
  assert.equal(r.deliveredEmail, false);

  console.log("notification-delivery.integration: checks ok");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
