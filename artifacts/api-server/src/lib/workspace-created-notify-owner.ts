import { and, desc, eq } from "drizzle-orm";
import {
  authCredentialsTable,
  db,
  teamMembersTable,
  userProfilesTable,
  workspaceMembersTable,
} from "@workspace/db";
import { createNotification } from "./notifications.js";
import { fetchClerkUserEmailAndName } from "./clerk-user.js";

export function formatWorkspaceCreatedOwnerNotification(opts: {
  creatorLabel: string;
  workspaceName: string;
}): { title: string; message: string } {
  const creatorLabel = opts.creatorLabel.trim() || "A team member";
  return {
    title: `${creatorLabel} created a workspace`,
    message:
      `${creatorLabel} created workspace "${opts.workspaceName}". Fund the workspace credit pool in Workspaces so members can work in this client space.`,
  };
}

/** Prefer profile / invite name, then email, then Clerk — avoid anonymous "A team member" when possible. */
export async function resolveWorkspaceCreatorLabel(opts: {
  accountOwnerId: string;
  createdByUserId: string;
}): Promise<string> {
  const userId = opts.createdByUserId.trim();
  if (!userId) return "A team member";

  const [profile] = await db
    .select({
      fullName: userProfilesTable.fullName,
      loginEmail: userProfilesTable.loginEmail,
    })
    .from(userProfilesTable)
    .where(eq(userProfilesTable.userId, userId))
    .limit(1);

  const profileName = profile?.fullName?.trim();
  if (profileName) return profileName;

  const [teamMember] = await db
    .select({ invitedName: teamMembersTable.invitedName, invitedEmail: teamMembersTable.invitedEmail })
    .from(teamMembersTable)
    .where(
      and(
        eq(teamMembersTable.ownerUserId, opts.accountOwnerId),
        eq(teamMembersTable.memberUserId, userId),
        eq(teamMembersTable.isDeleted, 0),
      ),
    )
    .orderBy(desc(teamMembersTable.acceptedAt), desc(teamMembersTable.invitedAt))
    .limit(1);

  const teamName = teamMember?.invitedName?.trim();
  if (teamName) return teamName;

  const [workspaceMember] = await db
    .select({
      invitedName: workspaceMembersTable.invitedName,
      invitedEmail: workspaceMembersTable.invitedEmail,
    })
    .from(workspaceMembersTable)
    .where(
      and(
        eq(workspaceMembersTable.userId, userId),
        eq(workspaceMembersTable.isDeleted, 0),
      ),
    )
    .orderBy(desc(workspaceMembersTable.acceptedAt), desc(workspaceMembersTable.invitedAt))
    .limit(1);

  const workspaceName = workspaceMember?.invitedName?.trim();
  if (workspaceName) return workspaceName;

  const [cred] = await db
    .select({ email: authCredentialsTable.email })
    .from(authCredentialsTable)
    .where(eq(authCredentialsTable.userId, userId))
    .limit(1);

  const email =
    cred?.email?.trim()
    || profile?.loginEmail?.trim()
    || teamMember?.invitedEmail?.trim()
    || workspaceMember?.invitedEmail?.trim()
    || "";
  if (email) return email;

  const clerk = await fetchClerkUserEmailAndName(userId);
  const clerkLabel = clerk?.name?.trim() || clerk?.email?.trim();
  if (clerkLabel) return clerkLabel;

  return "A team member";
}

/** In-app + email (per user notification preferences) when a team member creates a workspace. */
export async function notifyMemberCreatedWorkspace(opts: {
  accountOwnerId: string;
  createdByUserId: string;
  workspaceId: number;
  workspaceName: string;
}): Promise<void> {
  if (opts.accountOwnerId === opts.createdByUserId) return;

  const creatorLabel = await resolveWorkspaceCreatorLabel({
    accountOwnerId: opts.accountOwnerId,
    createdByUserId: opts.createdByUserId,
  });
  const workspaceLink = `/workspaces/${opts.workspaceId}`;
  const ownerCopy = formatWorkspaceCreatedOwnerNotification({
    creatorLabel,
    workspaceName: opts.workspaceName,
  });

  void createNotification({
    userId: opts.accountOwnerId,
    type: "workspace_created",
    title: ownerCopy.title,
    message: ownerCopy.message,
    link: workspaceLink,
  });

  const memberTitle = "Workspace created — credits needed";
  const memberMessage =
    `You created workspace "${opts.workspaceName}". Your account owner must assign workspace pool credits before you can run audits and projects there.`;

  void createNotification({
    userId: opts.createdByUserId,
    type: "workspace_created",
    title: memberTitle,
    message: memberMessage,
    link: workspaceLink,
  });
}
