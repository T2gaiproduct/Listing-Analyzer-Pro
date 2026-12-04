import { db, notificationsTable } from "@workspace/db";
import type { Notification } from "@workspace/db";
import { fetchClerkUserEmailAndName } from "./clerk-user.js";
import { notificationEmailTemplate } from "./email-templates.js";
import { isEmailNotificationsEnabled, sendEmail } from "./email.js";
import {
  getNotificationDeliveryChannels,
  getUserNotificationPreferences,
  resolveNotificationDeliveryChannels,
} from "./notification-preferences.js";
import { wsSend } from "./ws";

export type NotificationType =
  | "project_renamed"
  | "project_archived"
  | "project_deleted"
  | "project_restored"
  | "project_pinned"
  | "project_unpinned"
  | "audit_completed"
  | "competitor_added"
  | "credits_low"
  | "credit_low"
  | "credit_depleted"
  | "credit_used"
  | "credits_assigned"
  | "subscription_expired"
  | "subscription_renewed"
  | "payment_received"
  | "team_invite"
  | "team_invite_accepted"
  | "workspace_created"
  | "support_ticket_new"
  | "support_ticket_reply"
  | "admin_role_invite"
  | "admin_role_assigned"
  | "admin_role_updated"
  | "form_submission_new"
  | "openai_credits_low"
  | "openai_credits_depleted"
  | "system"
  | "welcome";

function getAppBaseUrl(): string {
  return (process.env.APP_URL ?? process.env.PUBLIC_APP_URL ?? "https://sellerlens.io").replace(/\/$/, "");
}

async function sendNotificationEmail(params: {
  userId: string;
  title: string;
  message: string;
  link?: string;
}): Promise<void> {
  if (!(await isEmailNotificationsEnabled())) return;

  const profile = await fetchClerkUserEmailAndName(params.userId);
  if (!profile?.email) return;

  const base = getAppBaseUrl();
  const actionUrl = params.link
    ? (params.link.startsWith("http") ? params.link : `${base}${params.link.startsWith("/") ? params.link : `/${params.link}`}`)
    : `${base}/notifications`;

  const html = await notificationEmailTemplate({
    recipientName: profile.name,
    title: params.title,
    message: params.message,
    actionUrl,
  });

  await sendEmail({
    to: profile.email,
    subject: params.title,
    html,
  });
}

export type CreateNotificationResult = {
  /** In-app DB row when the in-app channel is enabled; null when only email (or nothing) was delivered. */
  notification: Notification | null;
  deliveredInApp: boolean;
  deliveredEmail: boolean;
};

export function notificationWasDelivered(result: CreateNotificationResult): boolean {
  return result.deliveredInApp || result.deliveredEmail;
}

export async function createNotification(params: {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  link?: string;
  skipEmail?: boolean;
}): Promise<CreateNotificationResult> {
  const { inApp: inAppEnabled, email: emailEnabled } = await getNotificationDeliveryChannels(
    params.userId,
    params.type,
  );
  if (!inAppEnabled && !emailEnabled) {
    return { notification: null, deliveredInApp: false, deliveredEmail: false };
  }

  let row: Notification | null = null;
  if (inAppEnabled) {
    const [inserted] = await db
      .insert(notificationsTable)
      .values({
        userId: params.userId,
        type: params.type,
        title: params.title,
        message: params.message,
        link: params.link ?? null,
        read: false,
        sentAt: new Date(),
      })
      .returning();
    row = inserted;

    wsSend(params.userId, "notification", {
      id: row.id,
      type: row.type,
      title: row.title,
      message: row.message,
      sentAt: row.sentAt,
    });
  }

  // Email is evaluated separately from in-app; both can be true at once.
  const shouldEmail = !params.skipEmail && emailEnabled;
  if (shouldEmail) {
    void sendNotificationEmail({
      userId: params.userId,
      title: params.title,
      message: params.message,
      link: params.link,
    });
  }

  return {
    notification: row,
    deliveredInApp: Boolean(row),
    deliveredEmail: shouldEmail,
  };
}

export async function createBulkNotifications(
  userId: string,
  notifications: Array<{
    type: NotificationType;
    title: string;
    message: string;
    link?: string;
  }>,
  options?: { skipEmail?: boolean },
): Promise<Notification[]> {
  if (notifications.length === 0) return [];

  const preferences = await getUserNotificationPreferences(userId);
  const enabled = notifications.map((n) => {
    const channels = resolveNotificationDeliveryChannels(preferences, n.type);
    return {
      notification: n,
      inApp: channels.inApp,
      email: channels.email,
    };
  });
  const toDeliver = enabled.filter((e) => e.inApp || e.email).map((e) => ({
    ...e.notification,
    inApp: e.inApp,
    email: e.email,
  }));
  if (toDeliver.length === 0) return [];

  const inAppRows = toDeliver.filter((n) => n.inApp);
  const rows = inAppRows.length > 0
    ? await db
      .insert(notificationsTable)
      .values(
        inAppRows.map((n) => ({
          userId,
          type: n.type,
          title: n.title,
          message: n.message,
          link: n.link ?? null,
          read: false,
          sentAt: new Date(),
        })),
      )
      .returning()
    : [];

  if (!options?.skipEmail) {
    for (const n of toDeliver.filter((item) => item.email)) {
      void sendNotificationEmail({
        userId,
        title: n.title,
        message: n.message,
        link: n.link,
      });
    }
  }

  return rows;
}
