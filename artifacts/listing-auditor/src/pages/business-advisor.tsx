import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChart3,
  FileSpreadsheet,
  Loader2,
  Plus,
  Target,
  Upload,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useWorkspace } from "@/hooks/use-workspace";
import { ApiFetchError } from "@/lib/api-fetch";
import {
  BUSINESS_GOAL_TYPES,
  confirmBusinessDocumentType,
  createBusinessGoal,
  fetchBusinessDocuments,
  fetchBusinessGoals,
  fetchBusinessMetrics,
  fetchBusinessProfile,
  goalTypeLabel,
  processBusinessDocument,
  saveBusinessProfile,
  uploadBusinessDocument,
  type BusinessGoalType,
} from "@/lib/business-advisor-api";

function statusBadgeVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "completed") return "default";
  if (status === "failed") return "destructive";
  if (status === "needs_confirmation") return "outline";
  return "secondary";
}

export default function BusinessAdvisorPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { activeWorkspaceId, isLoading: workspacesLoading } = useWorkspace();
  const workspaceId = activeWorkspaceId ?? 0;
  const fileRef = useRef<HTMLInputElement>(null);

  const [brandName, setBrandName] = useState("");
  const [marketplace, setMarketplace] = useState("amazon");
  const [region, setRegion] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [asinText, setAsinText] = useState("");
  const [goalType, setGoalType] = useState<BusinessGoalType>("increase_revenue");
  const [goalTarget, setGoalTarget] = useState("");
  const [goalPeriod, setGoalPeriod] = useState("");
  const [goalNotes, setGoalNotes] = useState("");
  const profileQuery = useQuery({
    queryKey: ["business-profile", workspaceId],
    enabled: workspaceId > 0,
    queryFn: async () => {
      const data = await fetchBusinessProfile(workspaceId);
      return data.profile;
    },
  });

  useEffect(() => {
    setBrandName("");
    setMarketplace("amazon");
    setRegion("");
    setCurrency("USD");
    setAsinText("");
  }, [workspaceId]);

  useEffect(() => {
    if (!profileQuery.isSuccess) return;
    const profile = profileQuery.data;
    if (!profile) return;
    setBrandName(profile.brandName ?? "");
    setMarketplace(profile.marketplace || "amazon");
    setRegion(profile.region ?? "");
    setCurrency(profile.reportingCurrency || "USD");
    setAsinText((profile.asinSkuScope?.asins ?? []).join(", "));
  }, [profileQuery.isSuccess, profileQuery.dataUpdatedAt, profileQuery.data]);

  const goalsQuery = useQuery({
    queryKey: ["business-goals", workspaceId],
    enabled: workspaceId > 0,
    queryFn: async () => (await fetchBusinessGoals(workspaceId)).goals,
  });

  const documentsQuery = useQuery({
    queryKey: ["business-documents", workspaceId],
    enabled: workspaceId > 0,
    queryFn: async () => (await fetchBusinessDocuments(workspaceId)).documents,
    refetchInterval: (query) => {
      const docs = query.state.data ?? [];
      return docs.some((d) => d.status === "pending" || d.status === "processing") ? 2000 : false;
    },
  });

  const metricsQuery = useQuery({
    queryKey: ["business-metrics", workspaceId],
    enabled: workspaceId > 0,
    queryFn: async () => fetchBusinessMetrics(workspaceId),
  });

  const saveProfileMutation = useMutation({
    mutationFn: () =>
      saveBusinessProfile(workspaceId, {
        brandName,
        marketplace,
        region,
        reportingCurrency: currency,
        asinSkuScope: {
          asins: asinText
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        },
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["business-profile", workspaceId] });
      toast({ title: "Business profile saved" });
    },
    onError: (err) => {
      toast({
        title: "Could not save profile",
        description: err instanceof ApiFetchError ? err.message : "Try again",
        variant: "destructive",
      });
    },
  });

  const createGoalMutation = useMutation({
    mutationFn: () =>
      createBusinessGoal(workspaceId, {
        goalType,
        targetValue: goalTarget ? Number(goalTarget) : null,
        targetPeriod: goalPeriod || null,
        notes: goalNotes,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["business-goals", workspaceId] });
      setGoalTarget("");
      setGoalPeriod("");
      setGoalNotes("");
      toast({ title: "Goal added" });
    },
    onError: (err) => {
      toast({
        title: "Could not add goal",
        description: err instanceof ApiFetchError ? err.message : "Try again",
        variant: "destructive",
      });
    },
  });

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      const uploaded = await uploadBusinessDocument(workspaceId, file);
      if (!uploaded.deduplicated) {
        await processBusinessDocument(uploaded.document.id);
      }
      return uploaded;
    },
    onSuccess: (uploaded) => {
      queryClient.invalidateQueries({ queryKey: ["business-documents", workspaceId] });
      queryClient.invalidateQueries({ queryKey: ["business-metrics", workspaceId] });
      toast({
        title: uploaded.deduplicated ? "Duplicate report reused" : "Report uploaded",
        description: uploaded.deduplicated
          ? "A completed upload with the same checksum already existed."
          : "Processing started.",
      });
    },
    onError: (err) => {
      toast({
        title: "Upload failed",
        description: err instanceof ApiFetchError ? err.message : "Try again",
        variant: "destructive",
      });
    },
  });

  const confirmMutation = useMutation({
    mutationFn: ({
      documentId,
      reportType,
    }: {
      documentId: number;
      reportType: "amazon_advertising" | "amazon_business_sales";
    }) => confirmBusinessDocumentType(documentId, reportType),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["business-documents", workspaceId] });
      queryClient.invalidateQueries({ queryKey: ["business-metrics", workspaceId] });
      toast({ title: "Report type confirmed" });
    },
    onError: (err) => {
      toast({
        title: "Confirm failed",
        description: err instanceof ApiFetchError ? err.message : "Try again",
        variant: "destructive",
      });
    },
  });

  const metricPreview = useMemo(() => {
    const facts = metricsQuery.data?.facts ?? [];
    return facts.slice(0, 50);
  }, [metricsQuery.data]);

  if (workspacesLoading || !workspaceId) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground p-6">
        <Loader2 className="w-4 h-4 animate-spin" />
        Loading workspace…
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 max-w-5xl space-y-6 p-1">
      <div>
        <h1 className="text-2xl font-bold flex items-center gap-2">
          <BarChart3 className="w-6 h-6 text-orange-500" />
          Business Advisor
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Capture business context, upload Amazon ads or sales reports, and review normalized KPI facts.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Business profile</CardTitle>
          <CardDescription>Workspace-scoped brand, marketplace, and reporting defaults.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="ba-brand">Brand name</Label>
              <Input id="ba-brand" value={brandName} onChange={(e) => setBrandName(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ba-marketplace">Marketplace</Label>
              <Input id="ba-marketplace" value={marketplace} onChange={(e) => setMarketplace(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ba-region">Region</Label>
              <Input id="ba-region" value={region} onChange={(e) => setRegion(e.target.value)} placeholder="US, AE, UK…" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ba-currency">Reporting currency</Label>
              <Input id="ba-currency" value={currency} onChange={(e) => setCurrency(e.target.value)} />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="ba-asins">ASIN scope (comma-separated)</Label>
            <Textarea
              id="ba-asins"
              value={asinText}
              onChange={(e) => setAsinText(e.target.value)}
              rows={2}
              placeholder="B0XXXX, B0YYYY"
            />
          </div>
          <Button
            onClick={() => saveProfileMutation.mutate()}
            disabled={saveProfileMutation.isPending || !brandName.trim()}
          >
            {saveProfileMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : null}
            Save profile
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <Target className="w-4 h-4" />
            Goals
          </CardTitle>
          <CardDescription>Structured goals analytics and recommendations can reference later.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label>Goal type</Label>
              <Select value={goalType} onValueChange={(v) => setGoalType(v as BusinessGoalType)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BUSINESS_GOAL_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>{goalTypeLabel(t)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="ba-goal-target">Target value</Label>
              <Input
                id="ba-goal-target"
                value={goalTarget}
                onChange={(e) => setGoalTarget(e.target.value)}
                placeholder="e.g. 20"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ba-goal-period">Target period</Label>
              <Input
                id="ba-goal-period"
                value={goalPeriod}
                onChange={(e) => setGoalPeriod(e.target.value)}
                placeholder="Q2 2026 / 30 days"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ba-goal-notes">Notes</Label>
              <Input id="ba-goal-notes" value={goalNotes} onChange={(e) => setGoalNotes(e.target.value)} />
            </div>
          </div>
          <Button onClick={() => createGoalMutation.mutate()} disabled={createGoalMutation.isPending}>
            {createGoalMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Plus className="w-4 h-4 mr-2" />}
            Add goal
          </Button>
          <div className="space-y-2">
            {(goalsQuery.data ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No goals yet.</p>
            ) : (
              (goalsQuery.data ?? []).map((goal) => (
                <div key={goal.id} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm">
                  <Badge variant="secondary">{goalTypeLabel(goal.goalType)}</Badge>
                  {goal.targetValue != null ? <span>Target {goal.targetValue}</span> : null}
                  {goal.targetPeriod ? <span className="text-muted-foreground">{goal.targetPeriod}</span> : null}
                  <Badge variant="outline">{goal.status}</Badge>
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <FileSpreadsheet className="w-4 h-4" />
            Business reports
          </CardTitle>
          <CardDescription>
            Upload Amazon advertising or business/sales CSV/XLSX. Low-confidence classification asks you to confirm the type.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.xlsx,.xls,.pdf"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) uploadMutation.mutate(file);
            }}
          />
          <Button
            variant="outline"
            onClick={() => fileRef.current?.click()}
            disabled={uploadMutation.isPending}
          >
            {uploadMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Upload className="w-4 h-4 mr-2" />}
            Upload report
          </Button>

          <div className="space-y-3">
            {(documentsQuery.data ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No reports uploaded yet.</p>
            ) : (
              (documentsQuery.data ?? []).map((doc) => (
                <div key={doc.id} className="rounded-md border p-3 space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-medium">{doc.fileName}</span>
                    <Badge variant={statusBadgeVariant(doc.status)}>{doc.status}</Badge>
                    <span className="text-muted-foreground">{doc.reportType}</span>
                    {doc.classificationConfidence != null ? (
                      <span className="text-muted-foreground">
                        {(doc.classificationConfidence * 100).toFixed(0)}% conf.
                      </span>
                    ) : null}
                  </div>
                  {doc.errorMessage ? (
                    <p className="text-xs text-muted-foreground">{doc.errorMessage}</p>
                  ) : null}
                  {doc.status === "needs_confirmation" ? (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={confirmMutation.isPending}
                        onClick={() =>
                          confirmMutation.mutate({
                            documentId: doc.id,
                            reportType: "amazon_advertising",
                          })
                        }
                      >
                        Confirm as Advertising
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={confirmMutation.isPending}
                        onClick={() =>
                          confirmMutation.mutate({
                            documentId: doc.id,
                            reportType: "amazon_business_sales",
                          })
                        }
                      >
                        Confirm as Business/Sales
                      </Button>
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Normalized metrics preview</CardTitle>
          <CardDescription>
            {metricsQuery.data
              ? `${metricsQuery.data.summary.factCount} facts extracted (showing up to 50).`
              : "Facts appear after a report completes processing."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {metricsQuery.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="w-4 h-4 animate-spin" />
              Loading metrics…
            </div>
          ) : metricPreview.length === 0 ? (
            <p className="text-sm text-muted-foreground">No metric facts yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Metric</th>
                    <th className="py-2 pr-3 font-medium">Value</th>
                    <th className="py-2 pr-3 font-medium">ASIN</th>
                    <th className="py-2 pr-3 font-medium">Date</th>
                    <th className="py-2 font-medium">Row</th>
                  </tr>
                </thead>
                <tbody>
                  {metricPreview.map((fact) => (
                    <tr key={fact.id} className="border-b border-border/60">
                      <td className="py-2 pr-3">{fact.metricName}</td>
                      <td className="py-2 pr-3">{fact.metricValue}</td>
                      <td className="py-2 pr-3">{fact.asin || "—"}</td>
                      <td className="py-2 pr-3">
                        {fact.metricDate ? new Date(fact.metricDate).toLocaleDateString() : "—"}
                      </td>
                      <td className="py-2">{fact.sourceRow ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {(metricsQuery.data?.qualityIssues.length ?? 0) > 0 ? (
            <div className="mt-4 space-y-1">
              <p className="text-sm font-medium">Data quality issues</p>
              {metricsQuery.data!.qualityIssues.slice(0, 10).map((issue) => (
                <p key={issue.id} className="text-xs text-muted-foreground">
                  [{issue.issueType}] {issue.details}
                  {issue.rowNumber != null ? ` (row ${issue.rowNumber})` : ""}
                </p>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
