import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSearch } from "wouter";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Package, Search, Image, Users, RotateCcw, Trash2, AlertCircle, Video, Megaphone, Building2 } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useActionDialog } from "@/components/ui/action-dialog";
import { fetchJson } from "@/lib/api-fetch";
import { WORKSPACES_HUB_LABEL } from "@/lib/workspaces-hub";
import { useWorkspace } from "@/hooks/use-workspace";
import { isAgencyAccountOverviewDashboard } from "@/lib/agency-dashboard-scope";

interface ArchivedItem {
  id: number;
  type: "audit" | "project" | "video" | "ad" | "competitor" | "teamMember" | "workspace";
  userId?: string;
  productName?: string;
  name?: string;
  invitedName?: string;
  invitedEmail?: string;
  asin?: string;
  category?: string;
  overallScore?: number;
  status?: string;
  role?: string;
  clientLabel?: string | null;
  isDefault?: boolean;
  deletedAt?: string | null;
  updatedAt?: string | null;
  createdAt: string;
}

interface ArchiveResponse {
  retentionDays?: number;
  policySummary?: string;
  audits: ArchivedItem[];
  projects: ArchivedItem[];
  videos: ArchivedItem[];
  ads: ArchivedItem[];
  competitors: ArchivedItem[];
  teamMembers: ArchivedItem[];
  workspaces: ArchivedItem[];
}

interface ArchivedItemWithRetention extends ArchivedItem {
  purgeAt?: string | null;
  daysUntilPurge?: number | null;
  retentionDays?: number;
}

const basePath = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";

function fetchArchive(accountOverview: boolean): Promise<ArchiveResponse> {
  const url = accountOverview
    ? `${basePath}/api/archive?scope=account`
    : `${basePath}/api/archive`;
  return fetchJson<ArchiveResponse>(url, accountOverview ? { skipWorkspaceHeader: true } : undefined);
}

function useArchive() {
  const { isBillingAccountOwner, isAgencyAccountOverview, canAccountAdminView } = useWorkspace();
  const accountOverview = isAgencyAccountOverviewDashboard(
    isBillingAccountOwner,
    isAgencyAccountOverview,
    canAccountAdminView,
  );
  return useQuery({
    queryKey: ["archive", accountOverview ? "account" : "workspace"],
    queryFn: () => fetchArchive(accountOverview),
    staleTime: 0,
    refetchOnMount: "always",
  });
}

function archivedAgo(item: ArchivedItem): string {
  const ts = item.deletedAt ?? item.updatedAt;
  if (!ts) return "";
  try { return formatDistanceToNow(new Date(ts), { addSuffix: true }); }
  catch { return ""; }
}

function purgeCountdown(item: ArchivedItemWithRetention): string {
  const days = item.daysUntilPurge;
  if (days == null) return "";
  if (days <= 0) return "Scheduled for permanent deletion";
  if (days === 1) return "Permanently deletes in 1 day";
  return `Permanently deletes in ${days} days`;
}

function RecoverButton({ type, id }: { type: string; id: number }) {
  const qc = useQueryClient();
  const { trigger, dialog } = useActionDialog();
  const recover = useMutation({
    mutationFn: () =>
      fetch(`${basePath}/api/archive/${type}/${id}/recover`, { method: "POST", credentials: "include" }).then((r) => r.json()),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["archive"] });
      void qc.invalidateQueries({ queryKey: ["/api/recents"] });
      void qc.invalidateQueries({ queryKey: ["workspaces"] });
      void qc.invalidateQueries({ queryKey: ["workspaces-overview"] });
    },
  });

  function handleClick() {
    const isWorkspace = type === "workspace";
    trigger(
      async () => { await recover.mutateAsync(); },
      {
        title: isWorkspace ? "Restore this workspace?" : "Restore this item?",
        description: isWorkspace
          ? `It will reappear on ${WORKSPACES_HUB_LABEL}.`
          : "It will reappear in your Recent Projects feed.",
        confirmLabel: "Restore",
        successTitle: "Restored!",
        successDescription: isWorkspace
          ? "The workspace is back on your dashboard."
          : "The item is back in your projects.",
      }
    );
  }

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="gap-1 text-green-600 border-green-200 hover:bg-green-50 hover:text-green-700"
        onClick={handleClick}
      >
        <RotateCcw className="w-3.5 h-3.5" />
        Restore
      </Button>
      {dialog}
    </>
  );
}

function DeleteButton({ type, id }: { type: string; id: number }) {
  const qc = useQueryClient();
  const { trigger, dialog } = useActionDialog();
  const del = useMutation({
    mutationFn: () =>
      fetch(`${basePath}/api/archive/${type}/${id}`, { method: "DELETE", credentials: "include" }).then((r) => r.ok),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["archive"] });
      void qc.invalidateQueries({ queryKey: ["workspaces"] });
      void qc.invalidateQueries({ queryKey: ["workspaces-overview"] });
    },
  });

  function handleClick() {
    trigger(
      async () => { await del.mutateAsync(); },
      {
        title: "Delete permanently?",
        description: "This item will be removed forever and cannot be recovered.",
        confirmLabel: "Delete forever",
        confirmVariant: "destructive",
        successTitle: "Deleted",
        successDescription: "The item has been permanently removed.",
      }
    );
  }

  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="text-red-500 hover:text-red-600 hover:bg-red-50"
        onClick={handleClick}
      >
        <Trash2 className="w-3.5 h-3.5" />
      </Button>
      {dialog}
    </>
  );
}

function ArchiveList({
  items,
  emptyLabel,
  icon: Icon,
}: {
  items: ArchivedItem[];
  emptyLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-muted-foreground">
        <AlertCircle className="w-8 h-8 mb-3 opacity-40" />
        <p className="text-sm">No archived {emptyLabel} found</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {items.map((item) => (
        <Card key={item.id} className="overflow-hidden">
          <CardContent className="p-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-start gap-3 flex-1 min-w-0">
                <div className="w-9 h-9 rounded-lg bg-orange-100 flex items-center justify-center flex-shrink-0">
                  <Icon className="w-4 h-4 text-orange-600" />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-semibold truncate">
                      {item.productName || item.name || item.invitedName || `Item #${item.id}`}
                    </p>
                    {item.overallScore !== undefined && (
                      <Badge variant="outline" className="text-xs">Score: {item.overallScore}</Badge>
                    )}
                    {item.role && (
                      <Badge variant="outline" className="text-xs capitalize">{item.role}</Badge>
                    )}
                    {item.isDefault && (
                      <Badge variant="outline" className="text-xs">Default</Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-xs text-muted-foreground">
                    {item.asin && <span>ASIN: {item.asin}</span>}
                    {item.clientLabel && <span>Client: {item.clientLabel}</span>}
                    {item.invitedEmail && <span>{item.invitedEmail}</span>}
                    {(() => { const ago = archivedAgo(item); return ago ? <span>Archived {ago}</span> : null; })()}
                    {(() => {
                      const countdown = purgeCountdown(item as ArchivedItemWithRetention);
                      return countdown ? <span className="text-amber-700">{countdown}</span> : null;
                    })()}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                <RecoverButton type={item.type} id={item.id} />
                <DeleteButton type={item.type} id={item.id} />
              </div>
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

export default function ArchivePage() {
  const search = useSearch();
  const tabParam = new URLSearchParams(search).get("tab");
  const validTabs = new Set(["audits", "projects", "videos", "ads", "competitors", "team", "workspaces"]);
  const requestedTab = tabParam && validTabs.has(tabParam) ? tabParam : null;
  const { data, isLoading, isError } = useArchive();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-orange-500" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-muted-foreground">
        <AlertCircle className="w-8 h-8 mb-3 opacity-40" />
        <p className="text-sm">Could not load archive. Try refreshing the page.</p>
      </div>
    );
  }

  const audits = data?.audits ?? [];
  const projects = data?.projects ?? [];
  const videos = data?.videos ?? [];
  const ads = data?.ads ?? [];
  const competitors = data?.competitors ?? [];
  const teamMembers = data?.teamMembers ?? [];
  const workspaces = data?.workspaces ?? [];
  const total = audits.length + projects.length + videos.length + ads.length + competitors.length + teamMembers.length + workspaces.length;
  const onlyWorkspacesArchived = workspaces.length > 0
    && audits.length + projects.length + videos.length + ads.length + competitors.length + teamMembers.length === 0;
  const activeTab = requestedTab ?? (onlyWorkspacesArchived ? "workspaces" : "audits");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Archive</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {total} archived item{total !== 1 ? "s" : ""}
          {data?.policySummary ? ` · ${data.policySummary}` : " · Items are permanently deleted after 30 days if not restored."}
        </p>
      </div>

      <Tabs defaultValue={activeTab} key={activeTab} className="w-full">
        <TabsList className="flex flex-wrap gap-1 h-auto w-full max-w-2xl">
          <TabsTrigger value="audits" className="gap-1">
            <Search className="w-3.5 h-3.5" />
            Audits {audits.length > 0 && `(${audits.length})`}
          </TabsTrigger>
          <TabsTrigger value="projects" className="gap-1">
            <Image className="w-3.5 h-3.5" />
            Graphics {projects.length > 0 && `(${projects.length})`}
          </TabsTrigger>
          <TabsTrigger value="videos" className="gap-1">
            <Video className="w-3.5 h-3.5" />
            Videos {videos.length > 0 && `(${videos.length})`}
          </TabsTrigger>
          <TabsTrigger value="ads" className="gap-1">
            <Megaphone className="w-3.5 h-3.5" />
            Ads {ads.length > 0 && `(${ads.length})`}
          </TabsTrigger>
          <TabsTrigger value="competitors" className="gap-1">
            <Package className="w-3.5 h-3.5" />
            Competitors {competitors.length > 0 && `(${competitors.length})`}
          </TabsTrigger>
          <TabsTrigger value="team" className="gap-1">
            <Users className="w-3.5 h-3.5" />
            Team {teamMembers.length > 0 && `(${teamMembers.length})`}
          </TabsTrigger>
          <TabsTrigger value="workspaces" className="gap-1">
            <Building2 className="w-3.5 h-3.5" />
            Workspaces{workspaces.length > 0 ? ` (${workspaces.length})` : ""}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="audits" className="mt-4">
          <ArchiveList items={audits} emptyLabel="audits" icon={Search} />
        </TabsContent>
        <TabsContent value="projects" className="mt-4">
          <ArchiveList items={projects} emptyLabel="graphics projects" icon={Image} />
        </TabsContent>
        <TabsContent value="videos" className="mt-4">
          <ArchiveList items={videos} emptyLabel="video projects" icon={Video} />
        </TabsContent>
        <TabsContent value="ads" className="mt-4">
          <ArchiveList items={ads} emptyLabel="ad projects" icon={Megaphone} />
        </TabsContent>
        <TabsContent value="competitors" className="mt-4">
          <ArchiveList items={competitors} emptyLabel="competitors" icon={Package} />
        </TabsContent>
        <TabsContent value="team" className="mt-4">
          <ArchiveList items={teamMembers} emptyLabel="team members" icon={Users} />
        </TabsContent>
        <TabsContent value="workspaces" className="mt-4">
          <ArchiveList items={workspaces} emptyLabel="workspaces" icon={Building2} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
