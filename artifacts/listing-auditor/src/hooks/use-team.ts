import { useUser } from "@clerk/react";
import { useQuery } from "@tanstack/react-query";

import { fetchJson, fetchJsonArray } from "@/lib/api-fetch";
import { useWorkspace } from "@/hooks/use-workspace";
import type { WorkspaceFeature } from "@workspace/workspace-permissions";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

export interface TeamMembership {
  id: number;
  ownerUserId: string;
  role: "admin" | "editor" | "viewer";
  status: string;
  invitedName: string;
  acceptedAt: string | null;
  workspaceName?: string;
}

export interface MemberCredits {
  aiCredits: number;
  imageCredits: number;
  auditCredits: number;
}

export interface TeamContext {
  membership: TeamMembership | null;
  role: "admin" | "editor" | "viewer" | "owner";
  isTeamMember: boolean;
  isOwner: boolean;
  /** Edit/create on audits or build-brand flows. */
  canEditAudits: boolean;
  /** Edit/create on graphics projects. */
  canEditGraphics: boolean;
  /** Legacy aggregate — true when either audit or graphics edit is allowed. */
  canEdit: boolean;
  canDeleteAudits: boolean;
  canDeleteGraphics: boolean;
  canManage: boolean;
  isLoading: boolean;
  memberCredits: MemberCredits | null;
  memberCreditsLoading: boolean;
  canEditFeature: (feature: WorkspaceFeature) => boolean;
  canDeleteFeature: (feature: WorkspaceFeature) => boolean;
}

export function useTeam(): TeamContext {
  const { user, isLoaded } = useUser();
  const {
    canEdit: wsCanEdit,
    canDelete: wsCanDelete,
    isWorkspaceAccountOwner,
    isLoading: wsLoading,
    workspaces,
    isTeamMemberAccount,
    featureWorkspaceId,
    featureWorkspace,
    canAccountAdminEdit,
  } = useWorkspace();

  const { data, isLoading } = useQuery<TeamMembership[]>({
    queryKey: ["team-membership"],
    queryFn: () => fetchJsonArray<TeamMembership>(`${basePath}/api/team/membership`),
    enabled: isLoaded && !!user,
    staleTime: 60_000,
    retry: 3,
  });

  const membership = data && data.length > 0 ? data[0] : null;
  const role = membership?.role ?? "owner";
  const isLegacyTeamMember = !!membership;
  const isSharedWorkspaceActive = featureWorkspace != null && !featureWorkspace.isAccountOwner;
  const isWorkspaceOnlyMember =
    (isTeamMemberAccount || isSharedWorkspaceActive) && !isWorkspaceAccountOwner && !isLegacyTeamMember;
  const isTeamMember = isLegacyTeamMember || isWorkspaceOnlyMember;
  const usesMemberCredits = (isLegacyTeamMember || isSharedWorkspaceActive) && !isWorkspaceAccountOwner;

  const creditsQueryKey = ["workspace-member-credits", featureWorkspaceId ?? "none"];
  const { data: creditsData, isLoading: creditsLoading } = useQuery<{ credits: MemberCredits }>({
    queryKey: creditsQueryKey,
    queryFn: () =>
      fetchJson<{ credits: MemberCredits }>(
        `${basePath}/api/workspaces/${featureWorkspaceId}/members/me/credits`,
      ),
    staleTime: 60_000,
    retry: 3,
    enabled: usesMemberCredits && featureWorkspaceId != null,
  });

  const isOwner = !isTeamMember || isWorkspaceAccountOwner;
  const hasWorkspaces = workspaces.length > 0;

  const canEditAudits =
    isWorkspaceAccountOwner ||
    wsCanEdit("audits") ||
    wsCanEdit("build_brand") ||
    (!hasWorkspaces && (role === "admin" || role === "editor" || isOwner));
  const canEditGraphics =
    isWorkspaceAccountOwner ||
    wsCanEdit("graphics") ||
    wsCanEdit("build_brand") ||
    (!hasWorkspaces && (role === "admin" || role === "editor" || isOwner));
  const canEdit = canEditAudits || canEditGraphics;
  const canDeleteAudits = isWorkspaceAccountOwner || wsCanDelete("audits");
  const canDeleteGraphics = isWorkspaceAccountOwner || wsCanDelete("graphics");
  const canManage = isWorkspaceAccountOwner || isOwner || canAccountAdminEdit;

  const canEditFeature = (feature: WorkspaceFeature) => {
    if (isWorkspaceAccountOwner) return true;
    if (feature === "build_brand" || feature === "audits") return canEditAudits;
    if (feature === "graphics") return canEditGraphics;
    return wsCanEdit(feature);
  };

  const canDeleteFeature = (feature: WorkspaceFeature) => {
    if (isWorkspaceAccountOwner) return true;
    if (feature === "build_brand" || feature === "audits") return canDeleteAudits;
    if (feature === "graphics") return canDeleteGraphics;
    return wsCanDelete(feature);
  };

  return {
    membership,
    role,
    isTeamMember,
    isOwner,
    canEditAudits,
    canEditGraphics,
    canEdit,
    canDeleteAudits,
    canDeleteGraphics,
    canManage,
    isLoading: isLoading || wsLoading,
    memberCredits: creditsData?.credits ?? null,
    memberCreditsLoading: creditsLoading,
    canEditFeature,
    canDeleteFeature,
  };
}
