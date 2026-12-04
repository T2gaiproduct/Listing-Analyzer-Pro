import assert from "node:assert/strict";
import {
  filterNotificationsByPreferences,
  isNotificationEmailTypeEnabled,
  isNotificationTypeEnabled,
  mergeNotificationPreferences,
  resolveNotificationDeliveryChannels,
  type NotificationPreferences,
} from "./notification-preferences.js";

function prefs(partial: Partial<NotificationPreferences>): NotificationPreferences {
  return mergeNotificationPreferences(partial);
}

function testIndependentChannelsPerCategory(): void {
  const categories = [
    { key: "projects" as const, type: "project_pinned" },
    { key: "team" as const, type: "team_invite" },
    { key: "billing" as const, type: "credit_low" },
    { key: "audits" as const, type: "audit_completed" },
  ];

  for (const { key, type } of categories) {
    const bothOn = prefs({ [key]: true, email: { [key]: true } });
    assert.deepEqual(resolveNotificationDeliveryChannels(bothOn, type), { inApp: true, email: true });

    const inAppOnly = prefs({ [key]: true, email: { [key]: false } });
    assert.deepEqual(resolveNotificationDeliveryChannels(inAppOnly, type), { inApp: true, email: false });

    const emailOnly = prefs({ [key]: false, email: { [key]: true } });
    assert.deepEqual(resolveNotificationDeliveryChannels(emailOnly, type), { inApp: false, email: true });

    const bothOff = prefs({ [key]: false, email: { [key]: false } });
    assert.deepEqual(resolveNotificationDeliveryChannels(bothOff, type), { inApp: false, email: false });
  }
}

function testFilterHidesInAppWhenCategoryOff(): void {
  const notifications = [
    { id: 1, type: "project_renamed" },
    { id: 2, type: "credit_depleted" },
    { id: 3, type: "audit_completed" },
    { id: 4, type: "team_invite" },
    { id: 5, type: "welcome" },
  ];
  const filtered = filterNotificationsByPreferences(
    notifications,
    prefs({
      projects: false,
      billing: true,
      audits: false,
      team: true,
    }),
  );
  assert.deepEqual(
    filtered.map((n) => n.type),
    ["credit_depleted", "team_invite", "welcome"],
  );
}

function testSystemAlwaysOn(): void {
  const allOff = prefs({
    projects: false,
    team: false,
    billing: false,
    audits: false,
    admin: false,
    email: {
      projects: false,
      team: false,
      billing: false,
      audits: false,
      admin: false,
    },
  });
  assert.equal(isNotificationTypeEnabled(allOff, "system"), true);
  assert.equal(isNotificationTypeEnabled(allOff, "welcome"), true);
  assert.equal(isNotificationEmailTypeEnabled(allOff, "system"), true);
  assert.equal(isNotificationTypeEnabled(allOff, "project_pinned"), false);
}

testIndependentChannelsPerCategory();
testFilterHidesInAppWhenCategoryOff();
testSystemAlwaysOn();
console.log("notification-preferences: checks ok");
