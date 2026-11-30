import { eq, or, inArray } from "drizzle-orm";
import {
  db,
  authCredentialsTable,
  authOauthIdentitiesTable,
  authSessionsTable,
  authPasswordResetTokensTable,
  authPasswordResetCodesTable,
  authEmailVerificationCodesTable,
  userProfilesTable,
  auditsTable,
  competitorsTable,
  creditsTable,
  creditTransactionsTable,
  subscriptionsTable,
  paymentsTable,
  invoicesTable,
  refundsTable,
  teamMembersTable,
  notificationsTable,
  pinnedProjectsTable,
  graphicsProjectsTable,
  videosProjectsTable,
  adsProjectsTable,
  workspacesTable,
  workspaceMembersTable,
  amazonSellerConnectionsTable,
  amazonPublishJobsTable,
  adminUsersTable,
  adminInvitesTable,
  downloadsTable,
  auditContentVariantsTable,
  productMarketplaceListingsTable,
  productOrdersTable,
  productProfilesTable,
} from "@workspace/db";

/**
 * Remove a customer from Postgres.
 * Auth/billing rows are hard-deleted. Activity (audits, graphics, videos, ads,
 * downloads, product data) is hard-deleted so it disappears from admin analytics/logs.
 */
export async function deleteCustomerUserFromDatabase(userId: string): Promise<void> {
  const now = new Date();

  const [profile] = await db
    .select({ loginEmail: userProfilesTable.loginEmail })
    .from(userProfilesTable)
    .where(eq(userProfilesTable.userId, userId))
    .limit(1);
  const [cred] = await db
    .select({ email: authCredentialsTable.email })
    .from(authCredentialsTable)
    .where(eq(authCredentialsTable.userId, userId))
    .limit(1);
  const loginEmail = (cred?.email ?? profile?.loginEmail ?? "").trim().toLowerCase();

  await db.transaction(async (tx) => {
    await tx.delete(adminUsersTable).where(eq(adminUsersTable.userId, userId));
    await tx.delete(adminInvitesTable).where(eq(adminInvitesTable.acceptedUserId, userId));
    if (loginEmail) {
      await tx.delete(adminInvitesTable).where(eq(adminInvitesTable.email, loginEmail));
    }
    await tx.delete(authSessionsTable).where(eq(authSessionsTable.userId, userId));
    await tx.delete(authEmailVerificationCodesTable).where(eq(authEmailVerificationCodesTable.userId, userId));
    await tx.delete(authPasswordResetCodesTable).where(eq(authPasswordResetCodesTable.userId, userId));
    await tx.delete(authPasswordResetTokensTable).where(eq(authPasswordResetTokensTable.userId, userId));
    await tx.delete(authOauthIdentitiesTable).where(eq(authOauthIdentitiesTable.userId, userId));
    await tx.delete(authCredentialsTable).where(eq(authCredentialsTable.userId, userId));

    await tx.delete(notificationsTable).where(eq(notificationsTable.userId, userId));
    await tx.delete(pinnedProjectsTable).where(eq(pinnedProjectsTable.userId, userId));
    await tx.delete(downloadsTable).where(eq(downloadsTable.userId, userId));

    const ownedAudits = await tx
      .select({ id: auditsTable.id })
      .from(auditsTable)
      .where(eq(auditsTable.userId, userId));
    const auditIds = ownedAudits.map((a) => a.id);

    if (auditIds.length > 0) {
      await tx.delete(competitorsTable).where(inArray(competitorsTable.auditId, auditIds));
      await tx.delete(auditContentVariantsTable).where(inArray(auditContentVariantsTable.auditId, auditIds));
      await tx.delete(productMarketplaceListingsTable).where(inArray(productMarketplaceListingsTable.auditId, auditIds));
      await tx.delete(productOrdersTable).where(inArray(productOrdersTable.auditId, auditIds));
      await tx.delete(productProfilesTable).where(inArray(productProfilesTable.auditId, auditIds));
      await tx.delete(amazonPublishJobsTable).where(inArray(amazonPublishJobsTable.auditId, auditIds));
      await tx.delete(graphicsProjectsTable).where(inArray(graphicsProjectsTable.auditId, auditIds));
      await tx.delete(videosProjectsTable).where(inArray(videosProjectsTable.auditId, auditIds));
      await tx.delete(adsProjectsTable).where(inArray(adsProjectsTable.auditId, auditIds));
      await tx.delete(auditsTable).where(inArray(auditsTable.id, auditIds));
    }

    // Projects owned by user but not linked via audit id (scratch / standalone).
    await tx.delete(graphicsProjectsTable).where(eq(graphicsProjectsTable.userId, userId));
    await tx.delete(videosProjectsTable).where(eq(videosProjectsTable.userId, userId));
    await tx.delete(adsProjectsTable).where(eq(adsProjectsTable.userId, userId));

    await tx.delete(creditTransactionsTable).where(eq(creditTransactionsTable.userId, userId));
    await tx.delete(creditsTable).where(eq(creditsTable.userId, userId));
    await tx.delete(subscriptionsTable).where(eq(subscriptionsTable.userId, userId));
    await tx.delete(paymentsTable).where(eq(paymentsTable.userId, userId));
    await tx.delete(invoicesTable).where(eq(invoicesTable.userId, userId));
    await tx.delete(refundsTable).where(eq(refundsTable.userId, userId));

    await tx
      .delete(teamMembersTable)
      .where(or(eq(teamMembersTable.ownerUserId, userId), eq(teamMembersTable.memberUserId, userId)));
    await tx.delete(amazonSellerConnectionsTable).where(eq(amazonSellerConnectionsTable.userId, userId));

    await tx
      .update(workspacesTable)
      .set({ isDeleted: 1, deletedAt: now })
      .where(eq(workspacesTable.accountOwnerId, userId));

    await tx.delete(workspaceMembersTable).where(eq(workspaceMembersTable.userId, userId));

    await tx.delete(userProfilesTable).where(eq(userProfilesTable.userId, userId));
  });
}
