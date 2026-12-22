import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { egPlaceholderCompanyWithPrefix } from "@/lib/ecommerce-guru-placeholders";
import {
  Upload,
  Monitor,
  Camera,
  Check,
  ArrowLeft,
  ArrowRight,
  Sparkles,
  Loader2,
  Wand2,
  FileText,
  Image as ImageIcon,
  Package,
  FileSearch,
  Trash2,
  X,
  Zap,
  Plus,
  Lightbulb,
  Code2,
  Eye,
  Save,
  Copy,
  Maximize2,
  Download,
} from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ReferenceImageUploadField } from "@/components/reference-image-upload-field";
import {
  BUILD_BRAND_WORKFLOW_STEPS,
  BuildBrandWorkflowStepper,
  apiStepToUiStep,
  nextBuildBrandUiStep,
  prevBuildBrandUiStep,
  resolveBuildBrandResumeUiStep,
  uiStepToApiStep,
  type BuildBrandWorkflowStepId,
} from "@/components/build-brand-workflow-stepper";
import { BuildBrandProductSearch, type BuildBrandProductPick } from "@/components/build-brand-product-search";
import {
  BuildBrandUploadAttributesSection,
  UPLOAD_TAB_FIELD_CLASS,
  type BuildBrandUploadAttributesHandle,
} from "@/components/build-brand-upload-attributes-section";
import type { BuildBrandStartEntry } from "@/components/build-brand-start-drawer";
import { BuildBrandExportStep } from "@/components/build-brand-export-step";
import { ProductListingPreview } from "@/components/product-listing-preview";
import { cn } from "@/lib/utils";
import { refreshCreditBalances } from "@/lib/credit-queries";
import { hasTeamAwareImageCredits, teamAwareImageCreditBalance } from "@/lib/team-aware-image-credits";
import { sanitizeHtmlDescription } from "@/lib/sanitize-html";
import {
  formatHtmlDescriptionForPreview,
  normalizeBulletPoints,
} from "@/lib/listing-content-format";
import { ApiFetchError, describeApiError, fetchJson } from "@/lib/api-fetch";
import { postAuditDraft } from "@/lib/create-audit-draft";
import {
  createWalmartGuestDraft,
  generateWalmartGuestContent,
  patchWalmartGuestResearch,
  pollWalmartGuestGraphics,
  readWalmartGuestSession,
  startWalmartGuestGraphics,
  writeWalmartGuestSession,
} from "@/lib/walmart-guest-api";
import { useApiAuthReady } from "@/components/api-token-bridge";
import type {
  ReferenceIntelligenceRow,
  ReferenceResearchData,
  SellerProductDetail,
} from "@/lib/reference-research";
import { getSafeReturnTo } from "@/lib/navigation-return";
import {
  auditListingDetailViewPath,
  AUDIT_LISTING_HISTORY_FROM,
} from "@/lib/audit-in-detail-nav";
import { isAuditListingExistingProductWorkflow } from "@/lib/audit-listing-workflow";
import { isCreateGraphicsExistingProductWorkflow } from "@/lib/create-graphics-workflow";
import { ensureGraphicsProjectForAudit } from "@/lib/ensure-graphics-project-for-audit";
import { resolveGraphicsPromptReferenceImageUrls } from "@/lib/graphics-prompt-references";
import { BrandLogoUpload } from "@/components/brand-logo-upload";
import { ListingVariationsSection } from "@/components/listing-variations-section";
import {
  emptyListingVariations,
  listingVariationsApplyError,
  normalizeListingVariations,
  type ListingVariationsData,
} from "@/lib/listing-variations";
import {
  graphicsInDetailViewPath,
} from "@/lib/graphics-in-detail-nav";
import { PROJECT_ORIGIN_BUILD_BRAND_SCRATCH } from "@/lib/audit-project-origin";
import { useUser } from "@clerk/react";
import { useTeam } from "@/hooks/use-team";
import { AplusModuleGallery, type AplusModuleItem } from "@/components/aplus-module-gallery";
import { GraphicsWizard } from "@/components/graphics-wizard";
import { AplusContentWizard } from "@/components/aplus-content-wizard";
import { downloadAppImage } from "@/lib/download-app-image";
import { ContentMarketplaceSelect } from "@/components/content-marketplace-select";
import {
  pickDefaultMarketplaceId,
  useListingContentMarketplaces,
} from "@/lib/content-marketplaces";
import {
  DEFAULT_IMAGE_TYPE_PROMPT_CONFIG,
  type GraphicsAspectRatio,
  type GraphicsQuality,
  type ImageTypePromptConfig,
} from "@/components/custom-prompt-generation-panel";
import {
  ImageTypeCustomizeDialog,
  SelectedGraphicsTypesSummary,
} from "@/components/graphics-type-customize-ui";
import {
  useAplusModuleCards,
  useGraphicsImageTypesFromApi,
  type AplusContentTier,
} from "@/lib/image-prompt-templates";
import { AmazonBrowseCategorySelect } from "@/components/amazon-browse-category-select";
import { resolveGraphicsRecordLabel } from "@/lib/graphics-display-label";
import {
  usePatchAudit,
  useGetAudit,
  getGetAuditStatsQueryKey,
  getListAuditsQueryKey,
  getGetAuditQueryKey,
  getGetRecentsQueryKey,
  type GeneratedContent,
  type GetAuditQueryResult,
} from "@workspace/api-client-react";
import {
  ListingMarketplaceContentPanel,
  type ContentVariantRow,
} from "@/components/listing-marketplace-content-panel";
import type { ListingContentView } from "@/components/listing-content-card";
import {
  listingContentViewHasBaseline,
  resolveScratchBaselineListingContent,
} from "@/lib/listing-compare-eligibility";
import { listingViewToGenerated } from "@/components/listing-content-card";
import {
  buildListingPreviewFromLiveDraft,
  variantToPreviewGeneratedContent,
  type ContentVariantWithMeta,
  type ListingPreviewLiveDraft,
} from "@/lib/listing-content-field-merge";
import {
  auditContentVariantHasOptimizedListing,
  isSyntheticScratchGeneratedContent,
  resolveGraphicsScratchUploadListingBaseline,
} from "@/lib/graphics-scratch-listing-baseline";
import { workflowHasOptimizedScratchListing } from "@/lib/scratch-workflow-readiness";

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function formatWorkflowOptimizeError(err: unknown): string {
  if (err instanceof ApiFetchError) return err.message;
  return err instanceof Error ? err.message : "Content generation failed";
}

function workflowHasGeneratedListing(
  generatedContent: GeneratedContent | null,
  contentVariants: ContentVariantRow[],
  identity: { productName: string; brandName?: string | null; category?: string | null },
): boolean {
  if (
    generatedContent
    && !isSyntheticScratchGeneratedContent(generatedContent, identity)
    && (
      generatedContent.title?.trim()
      || generatedContent.bulletPoints?.some((b) => b.trim())
      || generatedContent.htmlDescription?.trim()
    )
  ) {
    return true;
  }
  return contentVariants.some((v) => auditContentVariantHasOptimizedListing(
    v.generatedContent as ContentVariantWithMeta,
    identity,
  ));
}

function parseWorkflowEntry(raw: string): BuildBrandStartEntry | null {
  const entry = new URLSearchParams(raw).get("entry");
  if (entry === "existing" || entry === "import-link" || entry === "scratch") return entry;
  return null;
}

type WorkflowGeneratedImage = {
  url: string;
  type: string;
  index: number;
  recordId?: string;
  imageType?: string;
};

function graphicsRecordToWorkflowImage(r: {
  id?: string;
  currentUrl?: string;
  type?: string;
  index?: number;
  imageType?: string;
}): WorkflowGeneratedImage | null {
  if (!r.currentUrl?.trim()) return null;
  return {
    url: r.currentUrl.trim(),
    type: r.type ?? "lifestyle",
    index: r.index ?? 0,
    recordId: r.id,
    imageType: r.imageType,
  };
}

/* ── Steps ─────────────────────────────────────────────────────────────── */
type StepId = BuildBrandWorkflowStepId;
const STEPS = BUILD_BRAND_WORKFLOW_STEPS;

interface AplusModule extends AplusModuleItem {}

interface AplusContent {
  heroHeadline: string;
  heroSubheadline: string;
  heroTagline: string;
  feature1Icon: string;
  feature1Title: string;
  feature1Body: string;
  feature2Icon: string;
  feature2Title: string;
  feature2Body: string;
  feature3Icon: string;
  feature3Title: string;
  feature3Body: string;
  storyHeadline: string;
  storyBody: string;
  gridTitle: string;
  grid1Title: string;
  grid1Desc: string;
  grid2Title: string;
  grid2Desc: string;
  grid3Title: string;
  grid3Desc: string;
  grid4Title: string;
  grid4Desc: string;
  closingHeadline: string;
  closingBody: string;
  closingCta: string;
}

function formatAplusApiError(status: number, apiError?: string): string {
  if (apiError) return apiError;
  if (status === 404) {
    return "A+ API endpoint not found. Rebuild and restart the API server on latest-code, then try again.";
  }
  if (status === 524 || status === 504 || status === 408) {
    return "Generation timed out at the network edge. If modules are still generating, wait for progress to update.";
  }
  return `Failed (${status})`;
}

function buildAuditDraftBody(
  projectName: string,
  productName: string,
  brandName: string,
  category: string,
  uploadedImages: string[],
  productDescription: string,
) {
  if (!productName.trim() || !category) return null;
  const name = productName.trim();
  const brand = brandName.trim();
  const title = brand ? `${brand} ${name}` : name;
  const desc = productDescription.trim();
  return {
    projectName: projectName.trim() || name,
    productName: name,
    brandName: brand || undefined,
    productDescription: desc || undefined,
    category,
    title,
    bulletPoints: [] as string[],
    targetKeywords: [] as string[],
    imageUrls: uploadedImages,
    projectOrigin: PROJECT_ORIGIN_BUILD_BRAND_SCRATCH,
  };
}

function readAplusFromAudit(generatedImages: unknown): {
  status: string;
  content: AplusContent | null;
  modules: AplusModule[];
  progress: { done: number; total: number };
  errorMessage?: string;
} {
  const aplus = (generatedImages as { aplus?: {
    status?: string;
    content?: AplusContent;
    modules?: AplusModule[];
    progress?: { done: number; total: number };
    errorMessage?: string;
  } } | null)?.aplus;

  if (!aplus) {
    return { status: "idle", content: null, modules: [], progress: { done: 0, total: 4 } };
  }

  if (aplus.status) {
    return {
      status: aplus.status,
      content: aplus.content ?? null,
      modules: aplus.modules ?? [],
      progress: aplus.progress ?? { done: aplus.modules?.length ?? 0, total: 4 },
      errorMessage: aplus.errorMessage,
    };
  }

  // Legacy shape: { content, modules } without status
  if (aplus.content && aplus.modules?.length) {
    return {
      status: "completed",
      content: aplus.content,
      modules: aplus.modules,
      progress: { done: aplus.modules.length, total: aplus.modules.length },
    };
  }

  return { status: "idle", content: null, modules: [], progress: { done: 0, total: 4 } };
}

/* ── localStorage helpers ───────────────────────────────────────────────── */
/* No client-side draft/recent storage — server-side recents via sidebar only */

/* ── Loading messages per step ──────────────────────────────────────────── */
const LOADING_MESSAGES: Record<StepId, string[]> = {
  1: [
    "Searching your workspace…",
    "Loading product details…",
    "Almost ready…",
  ],
  2: [
    "Reading your product images…",
    "Extracting product details…",
    "Optimizing image quality…",
    "Preparing for AI analysis…",
    "Almost ready…",
  ],
  3: [
    "Crafting your product title…",
    "Writing bullet points…",
    "Researching backend keywords…",
    "Building your HTML description…",
    "Polishing the listing copy…",
    "Finalizing your content…",
  ],
  4: [
    "Processing product images…",
    "Selecting best composition…",
    "Applying style presets…",
    "Generating AI graphics…",
    "Rendering final images…",
  ],
  5: [
    "Designing module layouts…",
    "Writing headline copy…",
    "Generating banner imagery…",
    "Assembling A+ modules…",
    "Applying brand guidelines…",
  ],
  6: [
    "Gathering listing images…",
    "Building Amazon-style preview…",
    "Almost ready…",
  ],
  7: [
    "Preparing export fields…",
    "Collecting image URLs…",
    "Almost ready…",
  ],
};

/* ═══════════════════════════════════════════════════════════════════════════
   Loading Panel Component
═══════════════════════════════════════════════════════════════════════════ */
type BuildBrandGraphicsStepPanel = "graphics" | "aplus";

function resolveBuildBrandEffectiveStep(
  activeStep: StepId,
  mergeGraphicsAplusSteps: boolean,
  graphicsStepPanel: BuildBrandGraphicsStepPanel,
): StepId {
  if (mergeGraphicsAplusSteps && activeStep === 4 && graphicsStepPanel === "aplus") return 5;
  return activeStep;
}

function BuildBrandGraphicsAplusSubTabs({
  active,
  onChange,
}: {
  active: BuildBrandGraphicsStepPanel;
  onChange: (panel: BuildBrandGraphicsStepPanel) => void;
}) {
  const tabs: { id: BuildBrandGraphicsStepPanel; label: string }[] = [
    { id: "graphics", label: "Product graphics" },
    { id: "aplus", label: "A+ Content" },
  ];
  return (
    <div className="flex gap-0 border-b border-border overflow-x-auto [-webkit-overflow-scrolling:touch]">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onChange(tab.id)}
          className={cn(
            "px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 transition-colors -mb-px shrink-0 whitespace-nowrap",
            active === tab.id
              ? "border-orange-500 text-orange-600"
              : "border-transparent text-muted-foreground hover:text-foreground hover:border-border",
          )}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

function CreatingPanel({
  stepId,
  onCancel,
  walmartChannel = false,
}: {
  stepId: StepId;
  onCancel: () => void;
  walmartChannel?: boolean;
}) {
  const messages =
    walmartChannel && stepId === 6
      ? ["Gathering listing images…", "Building Walmart-style preview…", "Almost ready…"]
      : LOADING_MESSAGES[stepId];
  const [msgIdx, setMsgIdx]     = useState(0);
  const [visible, setVisible]   = useState(true);   // for fade animation
  const [progress, setProgress] = useState(0);
  const stepLabel = STEPS.find((s) => s.id === stepId)?.label ?? "";

  /* Cycle messages with fade */
  useEffect(() => {
    const interval = setInterval(() => {
      setVisible(false);
      setTimeout(() => {
        setMsgIdx((i) => (i + 1) % messages.length);
        setVisible(true);
      }, 300);
    }, 2200);
    return () => clearInterval(interval);
  }, [messages.length]);

  /* Advance progress bar — fast at start, slows near 90% */
  useEffect(() => {
    let current = 0;
    const tick = setInterval(() => {
      current += current < 60 ? 3 : current < 80 ? 1.2 : current < 90 ? 0.4 : 0.05;
      setProgress(Math.min(current, 92));
    }, 300);
    return () => clearInterval(tick);
  }, []);

  return (
    <>
      {/* Dim overlay over the rest of the content */}
      <div
        className="absolute inset-0 bg-black/10 dark:bg-black/30 z-10"
        onClick={onCancel}
      />

      {/* Sliding panel */}
      <div
        className="absolute left-0 top-0 bottom-0 w-80 bg-card border-r border-border shadow-2xl z-20 flex flex-col"
        style={{ animation: "slideInLeft 0.28s cubic-bezier(0.25,0.46,0.45,0.94) both" }}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-orange-100 flex items-center justify-center">
              <Zap className="w-3.5 h-3.5 text-orange-500" />
            </div>
            <span className="text-xs font-semibold text-foreground">Creating {stepLabel}</span>
          </div>
          <button
            onClick={onCancel}
            className="w-7 h-7 rounded-lg flex items-center justify-center text-muted-foreground hover:text-muted-foreground hover:bg-muted transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Animated icon */}
        <div className="flex flex-col items-center justify-center flex-1 px-6 gap-6">
          {/* Pulsing rings */}
          <div className="relative flex items-center justify-center">
            <div
              className="absolute w-20 h-20 rounded-full bg-orange-100 opacity-60"
              style={{ animation: "pulseRing 2s ease-out infinite" }}
            />
            <div
              className="absolute w-14 h-14 rounded-full bg-orange-200 opacity-50"
              style={{ animation: "pulseRing 2s ease-out infinite 0.4s" }}
            />
            <div className="relative w-12 h-12 rounded-2xl bg-gradient-to-br from-orange-400 to-amber-500 flex items-center justify-center shadow-lg shadow-orange-200">
              <Sparkles
                className="w-6 h-6 text-white"
                style={{ animation: "spinSlow 3s linear infinite" }}
              />
            </div>
          </div>

          {/* Status message */}
          <div className="text-center min-h-[3rem] flex items-center justify-center">
            <p
              className="text-xs font-medium text-foreground transition-opacity duration-300 text-center leading-relaxed"
              style={{ opacity: visible ? 1 : 0 }}
            >
              {messages[msgIdx]}
            </p>
          </div>

          {/* Progress bar */}
          <div className="w-full space-y-2">
            <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-orange-400 to-amber-500 rounded-full transition-all duration-500 ease-out"
                style={{ width: `${progress}%` }}
              />
            </div>
            <p className="text-center text-xs text-muted-foreground">{Math.round(progress)}%</p>
          </div>

          {/* Step dots */}
          <div className="flex items-center gap-1.5">
            {LOADING_MESSAGES[stepId].map((_, i) => (
              <div
                key={i}
                className={cn(
                  "rounded-full transition-all duration-300",
                  i === msgIdx
                    ? "w-4 h-1.5 bg-orange-500"
                    : "w-1.5 h-1.5 bg-muted"
                )}
              />
            ))}
          </div>

          <p className="text-xs text-muted-foreground text-center">
            This may take a few moments.<br />You can cancel at any time.
          </p>
        </div>

        {/* Cancel button */}
        <div className="px-5 py-4 border-t border-border">
          <Button
            variant="outline"
            className="w-full rounded-xl border-border text-muted-foreground hover:text-foreground text-sm"
            onClick={onCancel}
          >
            Cancel
          </Button>
        </div>
      </div>

      {/* Keyframe styles */}
      <style>{`
        @keyframes slideInLeft {
          from { transform: translateX(-100%); opacity: 0; }
          to   { transform: translateX(0);    opacity: 1; }
        }
        @keyframes pulseRing {
          0%   { transform: scale(0.85); opacity: 0.6; }
          50%  { transform: scale(1.1);  opacity: 0.3; }
          100% { transform: scale(0.85); opacity: 0.6; }
        }
        @keyframes spinSlow {
          from { transform: rotate(0deg); }
          to   { transform: rotate(360deg); }
        }
      `}</style>
    </>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   Main Page
═══════════════════════════════════════════════════════════════════════════ */
export default function AuditWorkflow() {
  const { imageTypes: IMAGE_TYPES } = useGraphicsImageTypesFromApi();
  const { modules: APLUS_MODULE_CARDS } = useAplusModuleCards();
  const [aplusTierTab, setAplusTierTab] = useState<AplusContentTier>("standard");
  const visibleAplusModuleCards = useMemo(
    () => APLUS_MODULE_CARDS.filter((m) => m.aplusTier === aplusTierTab),
    [APLUS_MODULE_CARDS, aplusTierTab],
  );
  const allAplusModuleIds = useMemo(
    () => visibleAplusModuleCards.map((m) => m.id),
    [visibleAplusModuleCards],
  );
  const [location, nav] = useLocation();
  const search          = useSearch();
  const isWalmartWorkflow = location === "/walmart";
  const { user, isSignedIn } = useUser();
  /**
   * Public /walmart without an API session: keep the whole Create Listing flow
   * auth-free (local state only). AI generate still prompts to sign in.
   */
  const isWalmartGuest = isWalmartWorkflow && !isSignedIn;
  const [guestProductDetails, setGuestProductDetails] = useState<SellerProductDetail[] | null>(null);
  const [walmartGuestToken, setWalmartGuestToken] = useState<string | null>(() =>
    readWalmartGuestSession()?.guestToken ?? null,
  );
  const [guestContentPending, setGuestContentPending] = useState(false);
  const { toast }       = useToast();
  const queryClient     = useQueryClient();
  const { isTeamMember, memberCredits, canEditGraphics } = useTeam();
  const apiAuthReady = useApiAuthReady();
  const { data: userCredits } = useQuery({
    queryKey: ["user-credits"],
    queryFn: () => fetch(`${basePath}/api/credits`, { credentials: "include" }).then((r) => r.json()),
    staleTime: 30_000,
    enabled: apiAuthReady,
  });
  const accountImageCredits = userCredits?.credits?.imageCredits ?? 0;
  const { data: creditRules = [] } = useQuery<{ featureType: string; creditsRequired: number }[]>({
    queryKey: ["credit-rules"],
    queryFn: () => fetch(`${basePath}/api/credit-rules`).then((r) => r.json()),
    staleTime: 60_000,
  });
  const aplusImageCostPerModule = creditRules.find((r) => r.featureType === "graphics")?.creditsRequired ?? 8;
  const graphicsEditCreditCost = creditRules.find((r) => r.featureType === "graphics_edit")?.creditsRequired ?? 1;
  const referenceCreditLabel = useMemo(() => {
    const rule = creditRules.find((r) => r.featureType === "reference_research");
    const n = rule?.creditsRequired ?? 1;
    return `${n} AI credit${n === 1 ? "" : "s"}`;
  }, [creditRules]);

  const [workflowEntry] = useState(() => {
    // /walmart is always the scratch Create Listing flow.
    if (typeof window !== "undefined") {
      const path = window.location.pathname.replace(/\/$/, "");
      if (path.endsWith("/walmart")) return "scratch" as const;
    }
    return parseWorkflowEntry(search);
  });
  const mergeGraphicsAplusSteps = workflowEntry === "scratch";
  const [graphicsStepPanel, setGraphicsStepPanel] = useState<BuildBrandGraphicsStepPanel>("graphics");

  useEffect(() => {
    if (workflowEntry === "import-link") {
      nav("/audits/import-from-link");
    }
  }, [workflowEntry, nav]);

  const [resumeAuditId] = useState(() => {
    const params = new URLSearchParams(search);
    const resume = params.get("resume");
    return resume ? parseInt(resume, 10) : null;
  });

  const workflowFromAuditListings = useMemo(
    () => isAuditListingExistingProductWorkflow(search),
    [search],
  );

  const workflowFromCreateGraphics = useMemo(
    () => isCreateGraphicsExistingProductWorkflow(search),
    [search],
  );

  const returnTo = useMemo(() => {
    if (workflowFromAuditListings) return "/audit-listings";
    if (workflowFromCreateGraphics) return "/projects";
    if (isWalmartWorkflow) {
      return getSafeReturnTo(search, resumeAuditId ? "/dashboard" : "/walmart");
    }
    return getSafeReturnTo(search, resumeAuditId ? "/dashboard" : "/audits/new");
  }, [search, resumeAuditId, workflowFromAuditListings, workflowFromCreateGraphics, isWalmartWorkflow]);

  const [activeStep, setActiveStep] = useState<StepId>(() => {
    if (resumeAuditId && !isNaN(resumeAuditId)) return 2;
    if (workflowEntry === "scratch") return 2;
    return 1;
  });

  useEffect(() => {
    if (!mergeGraphicsAplusSteps) return;
    if (activeStep === 5) {
      setGraphicsStepPanel("aplus");
      setActiveStep(4);
    }
  }, [activeStep, mergeGraphicsAplusSteps]);

  const [projectId] = useState(() => `proj_${Date.now()}_${Math.random().toString(36).slice(2)}`);
  const [selectedProduct, setSelectedProduct] = useState<BuildBrandProductPick | null>(null);

  /* ── Creating panel state ── */
  const [isCreating, setIsCreating]         = useState(false);
  const [creatingStep, setCreatingStep]     = useState<StepId>(1);

  /* ── Guard: only restore from the newest data (stale → fresh still restores) ── */
  const lastRestoredAtRef = useRef<string | null>(null);
  const stepRestoredForAuditIdRef = useRef<number | null>(null);
  const forceUploadStepRef = useRef(false);
  const uploadAttributesRef = useRef<BuildBrandUploadAttributesHandle | null>(null);

  /* ── Upload step state ── */
  const fileRef    = useRef<HTMLInputElement>(null);
  const cameraRef  = useRef<HTMLInputElement>(null);
  const [projectName, setProjectName]   = useState("");
  const [brandName, setBrandName]       = useState("");
  const [productName, setProductName]   = useState("");
  const [productDescription, setProductDescription] = useState("");
  const [category, setCategory]         = useState("");
  const [uploadedImages, setUploadedImages] = useState<string[]>([]);
  const [brandLogoUrl, setBrandLogoUrl] = useState<string | null>(null);
  const [listingVariations, setListingVariations] = useState<ListingVariationsData>(() => emptyListingVariations());
  const [applyingVariations, setApplyingVariations] = useState(false);
  const [isUploading, setIsUploading]       = useState(false);

  /* ── Listing step state ── */
  const [currentAuditId, setCurrentAuditId] = useState<number | null>(null);
  const [generatedContent, setGeneratedContent] = useState<null | { title: string; bulletPoints: string[]; keywords: string[]; htmlDescription: string }>(null);
  const [descViewMode, setDescViewMode] = useState<"preview" | "code">("preview");
  const previewBullets = useMemo(
    () => (generatedContent ? normalizeBulletPoints(generatedContent.bulletPoints) : []),
    [generatedContent],
  );
  const descriptionPreviewHtml = useMemo(
    () => (generatedContent
      ? sanitizeHtmlDescription(formatHtmlDescriptionForPreview(generatedContent.htmlDescription))
      : ""),
    [generatedContent],
  );
  const [isDirty, setIsDirty] = useState(false);
  const patchAudit   = usePatchAudit();
  const persistWorkflowStep = useCallback((step: StepId) => {
    if (!currentAuditId || step === 1) return;
    patchAudit.mutate(
      { id: currentAuditId, data: { currentStep: uiStepToApiStep(step) } },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(currentAuditId) });
        },
      },
    );
  }, [currentAuditId, patchAudit, queryClient]);
  const { data: listingContentMarketplaceData, isLoading: marketplacesLoading } = useListingContentMarketplaces();
  const contentMarketplaces = listingContentMarketplaceData?.marketplaces ?? [];
  /** /walmart channel: Optimize Listing shows Walmart only. */
  const workflowMarketplaces = useMemo(() => {
    if (!isWalmartWorkflow) return contentMarketplaces;
    return contentMarketplaces.filter(
      (m) => /walmart/i.test(m.slug) || /walmart/i.test(m.name),
    );
  }, [contentMarketplaces, isWalmartWorkflow]);
  const [contentMarketplaceId, setContentMarketplaceId] = useState<number | undefined>(undefined);
  const [listingPreviewMarketplaceId, setListingPreviewMarketplaceId] = useState<number | undefined>(undefined);
  const [livePreviewDrafts, setLivePreviewDrafts] = useState<
    Record<number, ListingPreviewLiveDraft>
  >({});

  const handleLivePreviewChange = useCallback((marketplaceId: number, draft: ListingPreviewLiveDraft | null) => {
    setLivePreviewDrafts((prev) => {
      if (!draft) {
        const { [marketplaceId]: _drop, ...rest } = prev;
        return rest;
      }
      return { ...prev, [marketplaceId]: draft };
    });
    setListingPreviewMarketplaceId(marketplaceId);
  }, []);

  const handleContentMarketplaceChange = useCallback((marketplaceId: number) => {
    setContentMarketplaceId(marketplaceId);
    setListingPreviewMarketplaceId(marketplaceId);
  }, []);

  useEffect(() => {
    if (!workflowMarketplaces.length) return;
    setContentMarketplaceId((prev) => {
      if (prev != null && workflowMarketplaces.some((m) => m.id === prev)) return prev;
      return pickDefaultMarketplaceId(workflowMarketplaces, prev) ?? workflowMarketplaces[0]?.id;
    });
  }, [workflowMarketplaces]);

  useEffect(() => {
    if (isWalmartWorkflow && graphicsStepPanel === "aplus") {
      setGraphicsStepPanel("graphics");
    }
  }, [isWalmartWorkflow, graphicsStepPanel]);

  const selectedMarketplace = workflowMarketplaces.find((m) => m.id === contentMarketplaceId);

  const ensureAuditDraft = useCallback(async (preflight?: {
    graphicsImageCount?: number;
    aplusModuleCount?: number;
  }): Promise<number | null> => {
    if (!apiAuthReady) {
      if (!isWalmartWorkflow) {
        toast({
          title: "Session loading",
          description: "Wait a moment for sign-in to finish, then try again.",
          variant: "destructive",
        });
        return null;
      }
      // Public /walmart guest: create/reuse server draft under guest token (no Clerk session).
      const existingSession = readWalmartGuestSession();
      if (currentAuditId && walmartGuestToken) {
        writeWalmartGuestSession({ auditId: currentAuditId, guestToken: walmartGuestToken });
        return currentAuditId;
      }
      if (existingSession?.auditId && existingSession.guestToken) {
        setCurrentAuditId(existingSession.auditId);
        setWalmartGuestToken(existingSession.guestToken);
        return existingSession.auditId;
      }
      const data = buildAuditDraftBody(projectName, productName, brandName, category, uploadedImages, productDescription);
      if (!data) {
        toast({
          title: "Upload step incomplete",
          description: "Enter a product name and category on the Upload step before continuing.",
          variant: "destructive",
        });
        return null;
      }
      try {
        const audit = await createWalmartGuestDraft(data);
        setCurrentAuditId(audit.id);
        setWalmartGuestToken(audit.guestToken);
        const details = uploadAttributesRef.current?.getProductDetails() ?? guestProductDetails;
        if (details?.length) {
          setGuestProductDetails(details);
          await patchWalmartGuestResearch(audit.id, audit.guestToken, {
            slots: Array.from({ length: 6 }, () => ({ url: "", notes: "" })),
            productDetails: details
              .map((row) => ({ attribute: row.attribute.trim(), value: row.value.trim() }))
              .filter((row) => row.attribute && row.value),
          }).catch(() => undefined);
        }
        return audit.id;
      } catch (err) {
        toast({
          title: "Failed to save project",
          description: await describeApiError(err),
          variant: "destructive",
        });
        return null;
      }
    }
    if (currentAuditId) return currentAuditId;
    const data = buildAuditDraftBody(projectName, productName, brandName, category, uploadedImages, productDescription);
    if (!data) {
      toast({
        title: "Upload step incomplete",
        description: "Enter a product name and category on the Upload step before generating graphics or A+ content.",
        variant: "destructive",
      });
      return null;
    }
    const draftPayload = {
      ...data,
      ...(preflight?.graphicsImageCount && preflight.graphicsImageCount > 0
        ? { graphicsImageCount: preflight.graphicsImageCount }
        : {}),
      ...(preflight?.aplusModuleCount && preflight.aplusModuleCount > 0
        ? { aplusModuleCount: preflight.aplusModuleCount }
        : {}),
    };
    try {
      const audit = await postAuditDraft(draftPayload);
      setCurrentAuditId(audit.id);
      void queryClient.invalidateQueries({ queryKey: getListAuditsQueryKey() });
      void queryClient.invalidateQueries({ queryKey: getGetRecentsQueryKey() });
      void queryClient.invalidateQueries({ queryKey: ["products"] });
      void queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(audit.id) });
      return audit.id;
    } catch (err) {
      toast({
        title: "Failed to save project",
        description: await describeApiError(err),
        variant: "destructive",
      });
      return null;
    }
  }, [
    apiAuthReady,
    isWalmartWorkflow,
    currentAuditId,
    walmartGuestToken,
    guestProductDetails,
    projectName,
    productName,
    brandName,
    category,
    uploadedImages,
    productDescription,
    queryClient,
    toast,
  ]);

  const { data: signedInAuditData } = useGetAudit(currentAuditId ?? 0, {
    query: {
      enabled: currentAuditId !== null && apiAuthReady,
      queryKey: getGetAuditQueryKey(currentAuditId ?? 0),
    },
  });

  const { data: guestAuditData } = useQuery({
    queryKey: ["walmart-guest-audit", currentAuditId, walmartGuestToken],
    enabled: Boolean(isWalmartGuest && currentAuditId && walmartGuestToken),
    queryFn: async () => {
      const res = await fetch(
        `${basePath}/api/public/walmart/${currentAuditId}?guestToken=${encodeURIComponent(walmartGuestToken!)}`,
      );
      if (!res.ok) throw new Error("Could not load guest listing");
      return res.json();
    },
    staleTime: 5_000,
  });

  const auditData = (isWalmartGuest ? guestAuditData : signedInAuditData) as typeof signedInAuditData;

  useEffect(() => {
    if (resumeAuditId && !isNaN(resumeAuditId)) {
      setCurrentAuditId(resumeAuditId);
    }
  }, [resumeAuditId]);

  useEffect(() => {
    if (!isWalmartGuest || currentAuditId) return;
    const session = readWalmartGuestSession();
    if (!session) return;
    setCurrentAuditId(session.auditId);
    setWalmartGuestToken(session.guestToken);
  }, [isWalmartGuest, currentAuditId]);

  useEffect(() => {
    if (!currentAuditId) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("resume") === String(currentAuditId)) return;
    params.set("resume", String(currentAuditId));
    const query = params.toString();
    const next = `${window.location.pathname}${query ? `?${query}` : ""}`;
    window.history.replaceState({}, "", next);
  }, [currentAuditId]);

  useEffect(() => {
    stepRestoredForAuditIdRef.current = null;
    lastRestoredAtRef.current = null;
  }, [currentAuditId]);

  /* ── Restore full state when audit data loads (resume from sidebar) ── */
  useEffect(() => {
    if (!auditData || !currentAuditId) return;
    const updatedAt = (auditData as any).updatedAt as string | undefined;
    if (updatedAt && lastRestoredAtRef.current === updatedAt) return; // already restored this version
    if (updatedAt) lastRestoredAtRef.current = updatedAt;
    setProjectName((auditData.projectName as string) || auditData.productName || "");
    setBrandName((auditData.brandName as string) || "");
    setProductName((auditData.productName as string | null) ?? "");
    setProductDescription((auditData as { productDescription?: string | null }).productDescription?.trim() ?? "");
    setCategory((auditData.category as string) || "");
    setUploadedImages((auditData.imageUrls as string[]) || []);
    const refResearch = (auditData as { referenceResearch?: ReferenceResearchData | null }).referenceResearch;
    setBrandLogoUrl(refResearch?.brandLogoUrl?.trim() || null);
    setListingVariations(normalizeListingVariations((auditData as { variations?: unknown }).variations));
    const identity = {
      productName: (auditData.productName as string | null) ?? productName,
      brandName: (auditData.brandName as string | null) ?? brandName,
      category: (auditData.category as string | null) ?? category,
    };
    const storedGc = auditData.generatedContent as GeneratedContent | null | undefined;
    if (storedGc && !isSyntheticScratchGeneratedContent(storedGc, identity)) {
      setGeneratedContent({
        title: storedGc.title ?? "",
        bulletPoints: storedGc.bulletPoints ?? [],
        keywords: storedGc.keywords ?? [],
        htmlDescription: storedGc.htmlDescription ?? "",
      });
    } else if (storedGc && isSyntheticScratchGeneratedContent(storedGc, identity)) {
      setGeneratedContent(null);
    }
    const savedMarketplaceId = (auditData as { contentMarketplaceId?: number | null }).contentMarketplaceId;
    if (savedMarketplaceId != null) {
      setContentMarketplaceId(savedMarketplaceId);
    }
    // Restore graphics selections from saved payload only
    if ((auditData as any).selectedImageTypes && Array.isArray((auditData as any).selectedImageTypes)) {
      setSelectedImageTypes((auditData as any).selectedImageTypes as string[]);
    }
    // Restore generated images from imageRecords
    if (auditData.imageRecords && (auditData.imageRecords as any[]).length > 0) {
      const records = auditData.imageRecords as any[];
      setGeneratedImages(
        records
          .map((r) => graphicsRecordToWorkflowImage({
            id: r.id ?? `${r.type || "lifestyle"}_${r.index ?? 0}`,
            currentUrl: r.currentUrl,
            type: r.type,
            index: r.index,
          }))
          .filter((img): img is WorkflowGeneratedImage => img != null),
      );
    }
    const savedAplus = readAplusFromAudit(auditData.generatedImages);
    if (savedAplus.content) setAplusContent(savedAplus.content);
    if (savedAplus.modules.length) setAplusModules(savedAplus.modules);
    if (savedAplus.status === "generating") {
      setAplusStatus("generating");
      setAplusProgress(savedAplus.progress);
      setIsCreating(true);
      setCreatingStep(5);
      setGraphicsStepPanel("aplus");
      setActiveStep(mergeGraphicsAplusSteps ? 4 : 5);
    } else {
      setAplusStatus(savedAplus.status === "failed" ? "failed" : savedAplus.modules.length ? "completed" : "idle");
      setAplusProgress(savedAplus.progress);
      if (stepRestoredForAuditIdRef.current !== currentAuditId) {
        if (forceUploadStepRef.current) {
          setActiveStep(2);
          forceUploadStepRef.current = false;
        } else {
          const resumeStep = resolveBuildBrandResumeUiStep(
            {
              currentStep: auditData.currentStep,
              imageUrls: auditData.imageUrls as string[] | undefined,
              generatedContent: auditData.generatedContent as { title?: string | null } | null,
              imageRecords: auditData.imageRecords as Array<{ currentUrl?: string | null }> | undefined,
              generatedImages: auditData.generatedImages,
            },
            { mergeGraphicsAplusSteps },
          );
          setActiveStep(resumeStep);
          if (mergeGraphicsAplusSteps) {
            const raw = apiStepToUiStep(auditData.currentStep);
            if (raw === 5) setGraphicsStepPanel("aplus");
            else if (raw >= 4) setGraphicsStepPanel("graphics");
          }
        }
        stepRestoredForAuditIdRef.current = currentAuditId;
      }
    }
    setIsDirty(false);
  }, [auditData, currentAuditId, mergeGraphicsAplusSteps]);

  /* ── Graphics step state ── */
  const [selectedImageTypes, setSelectedImageTypes] = useState<string[]>([]);
  const [imageTypePromptConfigs, setImageTypePromptConfigs] = useState<Record<string, ImageTypePromptConfig>>({});
  const [graphicsCustomizeTypeId, setGraphicsCustomizeTypeId] = useState<string | null>(null);

  const getImageTypeConfig = useCallback((typeId: string): ImageTypePromptConfig => ({
    ...DEFAULT_IMAGE_TYPE_PROMPT_CONFIG,
    ...imageTypePromptConfigs[typeId],
  }), [imageTypePromptConfigs]);

  const updateImageTypeConfig = useCallback((typeId: string, patch: Partial<ImageTypePromptConfig>) => {
    setImageTypePromptConfigs((prev) => ({
      ...prev,
      [typeId]: { ...DEFAULT_IMAGE_TYPE_PROMPT_CONFIG, ...prev[typeId], ...patch },
    }));
    setIsDirty(true);
  }, []);

  /* ── Graphics generation state (inline in workflow) ── */
  const [graphicsProjectId, setGraphicsProjectId] = useState<number | null>(null);
  const [graphicsStatus, setGraphicsStatus] = useState<string>("idle");
  const [generatedImages, setGeneratedImages] = useState<WorkflowGeneratedImage[]>([]);
  const [graphicsProgress, setGraphicsProgress] = useState({ generated: 0, total: 0 });
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  const [graphicsEditTarget, setGraphicsEditTarget] = useState<WorkflowGeneratedImage | null>(null);
  const [graphicsEditPrompt, setGraphicsEditPrompt] = useState("");
  const [graphicsEditReferenceImages, setGraphicsEditReferenceImages] = useState<string[]>([]);
  const [graphicsEditingIds, setGraphicsEditingIds] = useState<Set<string>>(new Set());
  const completionToastShownRef = useRef(false);
  const hasSeenGeneratingRef = useRef(false);

  /* ── A+ Content step state ── */
  const [selectedAplusModules, setSelectedAplusModules] = useState<string[]>([]);
  const [aplusModulePromptConfigs, setAplusModulePromptConfigs] = useState<Record<string, ImageTypePromptConfig>>({});
  const [aplusContent, setAplusContent] = useState<AplusContent | null>(null);
  const [aplusModules, setAplusModules] = useState<AplusModule[]>([]);
  const [aplusStatus, setAplusStatus] = useState<"idle" | "generating" | "completed" | "failed">("idle");
  const [aplusProgress, setAplusProgress] = useState({ done: 0, total: 4 });
  const [aplusCustomizeModuleId, setAplusCustomizeModuleId] = useState<string | null>(null);
  const aplusCompletionToastShownRef = useRef(false);

  const generateAplus = useMutation({
    mutationFn: async ({
      auditId,
      moduleIds,
      moduleConfigs,
      imageUrls,
    }: {
      auditId: number;
      moduleIds: string[];
      moduleConfigs: Record<string, {
        imageCustomPrompt?: string;
        promptReferenceImageUrls?: string[];
        quality?: GraphicsQuality;
      }>;
      imageUrls?: string[];
    }) => {
      const res = await fetch(`${basePath}/api/audits/${auditId}/generate-aplus`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          moduleIds,
          moduleConfigs,
          imageUrls: imageUrls?.length ? imageUrls : undefined,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(formatAplusApiError(res.status, (err as { error?: string }).error));
      }
      if (res.status === 202) {
        return { started: true as const };
      }
      return res.json() as Promise<{ content: AplusContent; modules: AplusModule[] }>;
    },
    onSuccess: (data) => {
      if ("started" in data && data.started) {
        setAplusStatus("generating");
        setAplusProgress({ done: 0, total: 4 });
        aplusCompletionToastShownRef.current = false;
        refreshCreditBalances(queryClient);
        if (currentAuditId) {
          queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(currentAuditId) });
        }
        return;
      }
      if ("content" in data) {
        setAplusContent(data.content);
        setAplusModules(data.modules);
        setAplusStatus("completed");
        setIsCreating(false);
        refreshCreditBalances(queryClient);
        toast({ title: "A+ content generated!", description: "Copy and module images are ready." });
        if (currentAuditId) {
          queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(currentAuditId) });
        }
      }
    },
    onError: (err) => {
      const message = err instanceof Error ? err.message : "Please try again";
      if (/already in progress/i.test(message)) {
        setIsCreating(true);
        setAplusStatus("generating");
        toast({
          title: "Generation in progress",
          description: "Your A+ modules are still generating. Showing progress…",
        });
        if (currentAuditId) {
          void queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(currentAuditId) });
        }
        return;
      }
      setIsCreating(false);
      setAplusStatus("failed");
      toast({
        title: "A+ generation failed",
        description: message,
        variant: "destructive",
      });
    },
  });

  /* ── Poll A+ generation status via audit record ── */
  useEffect(() => {
    if (!currentAuditId || aplusStatus !== "generating" || !apiAuthReady) return;

    const poll = async () => {
      try {
        const audit = await fetchJson<{ generatedImages?: unknown }>(
          `${basePath}/api/audits/${currentAuditId}`,
        );
        const aplus = readAplusFromAudit(audit.generatedImages);

        if (aplus.content) setAplusContent(aplus.content);
        if (aplus.modules.length) setAplusModules(aplus.modules);
        setAplusProgress(aplus.progress);

        if (aplus.status === "generating") return;

        setAplusStatus(aplus.status === "failed" ? "failed" : "completed");
        setIsCreating(false);

        if (aplus.status === "completed" && !aplusCompletionToastShownRef.current) {
          aplusCompletionToastShownRef.current = true;
          refreshCreditBalances(queryClient);
          toast({ title: "A+ content generated!", description: `${aplus.modules.length} module images are ready.` });
        } else if (aplus.status === "failed") {
          toast({
            title: "A+ generation failed",
            description: aplus.errorMessage ?? "Please try again",
            variant: "destructive",
          });
        }
      } catch {
        // keep polling
      }
    };

    void poll();
    const interval = setInterval(() => void poll(), 1500);
    return () => clearInterval(interval);
  }, [currentAuditId, aplusStatus, apiAuthReady, queryClient, toast]);

  const fetchGraphicsProjectForAudit = useCallback(async (auditId: number) => {
    const data = await fetchJson<{ projects?: Array<{ id: number; createdByUserId?: string | null }> }>(
      `${basePath}/api/graphics/projects?auditId=${auditId}`,
    );
    const projects = data.projects ?? [];
    const myId = user?.id;
    if (myId) {
      const owned = projects.find((p) => p.createdByUserId === myId);
      if (owned) return owned;
    }
    return projects[0] ?? null;
  }, [user?.id]);

  /* ── Fetch existing graphics project for this audit ── */
  const { data: existingGraphicsProject } = useQuery({
    queryKey: ["graphics-project-for-audit", currentAuditId],
    queryFn: async () => {
      if (!currentAuditId) return null;
      const summary = await fetchGraphicsProjectForAudit(currentAuditId);
      if (!summary?.id) return null;
      return fetchJson<{
        id: number;
        status?: string;
        imageRecords?: Array<{ id?: string; currentUrl?: string; type?: string; index?: number }>;
      }>(`${basePath}/api/graphics/projects/${summary.id}`);
    },
    enabled: !!currentAuditId && apiAuthReady && aplusStatus !== "generating",
    staleTime: 5 * 60 * 1000,
  });

  const activeGraphicsProjectId = graphicsProjectId ?? (existingGraphicsProject as { id?: number } | null)?.id ?? null;

  const persistUploadTabToAudit = useCallback(async (auditId: number): Promise<void> => {
    const safeProductName = (productName ?? "").trim();
    const safeProjectName = (projectName ?? "").trim();
    const safeBrandName = (brandName ?? "").trim();
    const safeProductDescription = (productDescription ?? "").trim();
    const draftBody = buildAuditDraftBody(
      safeProjectName,
      safeProductName,
      safeBrandName,
      category,
      uploadedImages,
      safeProductDescription,
    );
    const persistedOverviewUrls: string[] = [];
    const pushOverviewUrl = (raw?: string | null) => {
      const trimmed = raw?.trim();
      if (trimmed && !persistedOverviewUrls.includes(trimmed)) persistedOverviewUrls.push(trimmed);
    };
    for (const url of (auditData as { imageUrls?: string[] } | undefined)?.imageUrls ?? []) {
      pushOverviewUrl(url);
    }
    for (const rec of auditData?.imageRecords ?? []) {
      pushOverviewUrl((rec as { currentUrl?: string }).currentUrl);
    }
    for (const url of uploadedImages) pushOverviewUrl(url);
    await fetchJson(`${basePath}/api/audits/${auditId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectName: (draftBody?.projectName ?? safeProjectName) || safeProductName,
        productName: safeProductName,
        brandName: safeBrandName || undefined,
        productDescription: safeProductDescription || undefined,
        category: category || undefined,
        variations: listingVariations,
        ...(persistedOverviewUrls.length > 0 ? { imageUrls: persistedOverviewUrls } : {}),
        ...(draftBody
          ? {
              title: draftBody.title,
              bulletPoints: draftBody.bulletPoints,
              targetKeywords: draftBody.targetKeywords,
            }
          : {}),
      }),
    });
    const cached = queryClient.getQueryData(getGetAuditQueryKey(auditId)) as {
      referenceResearch?: ReferenceResearchData | null;
    } | undefined;
    const existingRef = cached?.referenceResearch
      ?? (auditData as { referenceResearch?: ReferenceResearchData | null } | undefined)?.referenceResearch;
    const logoTrimmed = brandLogoUrl?.trim() ?? "";
    const hadLogo = Boolean(existingRef?.brandLogoUrl?.trim());
    if (logoTrimmed || hadLogo) {
      const slots =
        existingRef?.slots
        ?? Array.from({ length: 6 }, () => ({ url: "", notes: "" }));
      await fetchJson(`${basePath}/api/audits/${auditId}/reference-research`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slots,
          intelligence: existingRef?.intelligence,
          productDetails: existingRef?.productDetails,
          analyzedAt: existingRef?.analyzedAt,
          fetchErrors: existingRef?.fetchErrors,
          brandLogoUrl: logoTrimmed || undefined,
        } satisfies ReferenceResearchData),
      });
    }
    void queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(auditId) });
  }, [
    projectName,
    productName,
    brandName,
    category,
    uploadedImages,
    productDescription,
    brandLogoUrl,
    listingVariations,
    auditData,
    queryClient,
  ]);

  const applyListingVariations = useCallback(async () => {
    const validationError = listingVariationsApplyError(listingVariations);
    if (validationError) {
      toast({ title: "Variations incomplete", description: validationError, variant: "destructive" });
      return;
    }
    setApplyingVariations(true);
    try {
      const auditId = await ensureAuditDraft();
      if (!auditId) return;
      const payload: ListingVariationsData = {
        ...listingVariations,
        appliedAt: new Date().toISOString(),
      };
      const updated = await fetchJson<{ variations?: unknown }>(`${basePath}/api/audits/${auditId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ variations: payload }),
      });
      setListingVariations(normalizeListingVariations(updated.variations ?? payload));
      setIsDirty(false);
      void queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(auditId) });
      toast({ title: "Variations saved", description: "Variation details were applied to this listing." });
    } catch (err) {
      toast({
        title: "Could not save variations",
        description: await describeApiError(err),
        variant: "destructive",
      });
    } finally {
      setApplyingVariations(false);
    }
  }, [ensureAuditDraft, listingVariations, queryClient, toast]);

  const generateListingFromUploadContext = useCallback(async () => {
    const auditId = await ensureAuditDraft();
    if (!auditId) {
      throw new Error("Could not save project — check product name and category on Upload.");
    }
    await persistUploadTabToAudit(auditId);
    const data = await fetchJson<{
      title: string;
      bulletPoints: string[];
      keywords: string[];
      htmlDescription: string;
    }>(`${basePath}/api/audits/${auditId}/generate-content`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contentMarketplaceId }),
    });
    if (currentAuditId !== auditId) {
      setCurrentAuditId(auditId);
    }
    void queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(auditId) });
    return data;
  }, [
    ensureAuditDraft,
    persistUploadTabToAudit,
    contentMarketplaceId,
    currentAuditId,
    queryClient,
  ]);

  const contentVariants = useMemo((): ContentVariantRow[] => {
    const raw = (auditData as { contentVariants?: ContentVariantRow[] } | undefined)?.contentVariants;
    return raw ?? [];
  }, [auditData]);

  const auditSavedContentMarketplaceId = (auditData as { contentMarketplaceId?: number | null } | undefined)
    ?.contentMarketplaceId;

  const scratchListingIdentity = useMemo(
    () => ({
      productName: auditData?.productName?.trim() || productName.trim(),
      brandName: auditData?.brandName?.trim() || brandName.trim() || null,
      category: auditData?.category?.trim() || category.trim() || null,
    }),
    [auditData?.productName, auditData?.brandName, auditData?.category, productName, brandName, category],
  );

  const scratchUploadProductDetails = useMemo((): SellerProductDetail[] | null => {
    const rows = (auditData as { referenceResearch?: ReferenceResearchData | null } | undefined)
      ?.referenceResearch?.productDetails;
    if (rows?.length) return rows;
    return guestProductDetails?.length ? guestProductDetails : null;
  }, [auditData, guestProductDetails]);

  const scratchExistingListingContent = useMemo((): ListingContentView | null => {
    if (!mergeGraphicsAplusSteps) return null;
    const auditRecord = auditData as {
      sourceListingContent?: GeneratedContent | null;
      title?: string | null;
      productName?: string | null;
      brandName?: string | null;
      category?: string | null;
      bulletPoints?: string[] | null;
      targetKeywords?: string[] | null;
      productDescription?: string | null;
    } | undefined;
    return resolveScratchBaselineListingContent({
      sourceListingContent: auditRecord?.sourceListingContent,
      title: auditRecord?.title ?? undefined,
      productName: auditRecord?.productName ?? productName,
      brandName: auditRecord?.brandName ?? brandName,
      category: auditRecord?.category ?? category,
      bulletPoints: auditRecord?.bulletPoints ?? undefined,
      targetKeywords: auditRecord?.targetKeywords ?? undefined,
      productDescription: auditRecord?.productDescription ?? productDescription,
      productDetails: scratchUploadProductDetails,
    });
  }, [
    mergeGraphicsAplusSteps,
    auditData,
    productName,
    brandName,
    category,
    productDescription,
    scratchUploadProductDetails,
  ]);

  const listingPreviewMergeBaselineFor = useCallback(
    (_marketplaceId: number): GeneratedContent => {
      const auditRecord = auditData as {
        sourceListingContent?: GeneratedContent | null;
        title?: string | null;
        productName?: string | null;
        brandName?: string | null;
        category?: string | null;
        bulletPoints?: string[] | null;
        targetKeywords?: string[] | null;
        productDescription?: string | null;
      } | undefined;
      const snap = auditRecord?.sourceListingContent;
      if (snap && !isSyntheticScratchGeneratedContent(snap, scratchListingIdentity)) {
        return {
          title: snap.title ?? "",
          bulletPoints: snap.bulletPoints ?? [],
          keywords: snap.keywords ?? [],
          htmlDescription: snap.htmlDescription ?? "",
          attributes: snap.attributes,
        };
      }
      const view = resolveGraphicsScratchUploadListingBaseline({
        title: auditRecord?.title,
        productName: auditRecord?.productName ?? productName,
        brandName: auditRecord?.brandName ?? brandName,
        category: auditRecord?.category ?? category,
        bulletPoints: auditRecord?.bulletPoints,
        targetKeywords: auditRecord?.targetKeywords,
        productDescription: auditRecord?.productDescription ?? productDescription,
        productDetails: scratchUploadProductDetails,
      });
      return listingViewToGenerated(view);
    },
    [auditData, scratchListingIdentity, productName, brandName, category, productDescription, scratchUploadProductDetails],
  );

  const listingPreviewMarketplaces = useMemo(() => {
    if (!mergeGraphicsAplusSteps) return [];
    const generatedIds = new Set<number>();
    for (const row of contentVariants) {
      const preview = variantToPreviewGeneratedContent(
        row.generatedContent as ContentVariantWithMeta,
        listingPreviewMergeBaselineFor(row.contentMarketplaceId),
      );
      if (preview && !isSyntheticScratchGeneratedContent(preview, scratchListingIdentity)) {
        generatedIds.add(row.contentMarketplaceId);
      }
    }
    const legacyId = auditSavedContentMarketplaceId;
    if (
      legacyId != null
      && generatedContent
      && !isSyntheticScratchGeneratedContent(generatedContent, scratchListingIdentity)
    ) {
      generatedIds.add(legacyId);
    }
    const ordered = workflowMarketplaces.filter((m) => generatedIds.has(m.id));
    if (ordered.length > 0) return ordered;
    if (legacyId != null && generatedContent?.title?.trim()
      && !isSyntheticScratchGeneratedContent(generatedContent, scratchListingIdentity)) {
      const legacyMeta = workflowMarketplaces.find((m) => m.id === legacyId);
      if (legacyMeta) return [legacyMeta];
    }
    return [];
  }, [
    mergeGraphicsAplusSteps,
    contentVariants,
    workflowMarketplaces,
    listingPreviewMergeBaselineFor,
    scratchListingIdentity,
    generatedContent,
    auditSavedContentMarketplaceId,
  ]);

  useEffect(() => {
    if (listingPreviewMarketplaces.length === 0) {
      setListingPreviewMarketplaceId(undefined);
      return;
    }
    setListingPreviewMarketplaceId((prev) => (
      prev != null && listingPreviewMarketplaces.some((m) => m.id === prev)
        ? prev
        : listingPreviewMarketplaces[0]?.id
    ));
  }, [listingPreviewMarketplaces]);

  const listingPreviewGeneratedContent = useMemo((): GeneratedContent | null => {
    if (!mergeGraphicsAplusSteps) {
      if (generatedContent && !isSyntheticScratchGeneratedContent(generatedContent, scratchListingIdentity)) {
        return generatedContent;
      }
      return null;
    }
    if (listingPreviewMarketplaceId != null) {
      const liveDraft = livePreviewDrafts[listingPreviewMarketplaceId];
      if (liveDraft) {
        const fromDraft = buildListingPreviewFromLiveDraft(
          listingPreviewMergeBaselineFor(listingPreviewMarketplaceId),
          liveDraft,
        );
        if (fromDraft && !isSyntheticScratchGeneratedContent(fromDraft, scratchListingIdentity)) {
          return fromDraft;
        }
      }
      const fromTab = contentVariants.find((v) => v.contentMarketplaceId === listingPreviewMarketplaceId)
        ?.generatedContent as ContentVariantWithMeta | undefined;
      const tabContent = variantToPreviewGeneratedContent(
        fromTab,
        listingPreviewMergeBaselineFor(listingPreviewMarketplaceId),
      );
      if (tabContent && !isSyntheticScratchGeneratedContent(tabContent, scratchListingIdentity)) {
        return tabContent;
      }
    }
    const legacyId = auditSavedContentMarketplaceId;
    if (legacyId != null && listingPreviewMarketplaceId === legacyId && generatedContent
      && !isSyntheticScratchGeneratedContent(generatedContent, scratchListingIdentity)) {
      return generatedContent;
    }
    return null;
  }, [
    mergeGraphicsAplusSteps,
    listingPreviewMarketplaceId,
    contentVariants,
    listingPreviewMergeBaselineFor,
    scratchListingIdentity,
    generatedContent,
    auditSavedContentMarketplaceId,
    livePreviewDrafts,
  ]);

  const scratchListingSuggestions = useMemo(
    () => [
      "Pick a marketplace tab, then generate optimized title, bullets, keywords, and description.",
      "Listing Preview updates as you edit. Save each marketplace tab to persist your choices.",
    ],
    [],
  );

  const scratchWorkflowImageUrls = useMemo(() => {
    const urls: string[] = [];
    const add = (raw: string | null | undefined) => {
      const trimmed = raw?.trim();
      if (trimmed && !urls.includes(trimmed)) urls.push(trimmed);
    };
    for (const rec of auditData?.imageRecords ?? []) {
      add((rec as { currentUrl?: string }).currentUrl);
    }
    for (const url of uploadedImages) add(url);
    return urls;
  }, [auditData?.imageRecords, uploadedImages]);

  const generateListingContent = useMutation({
    mutationFn: async ({
      auditId,
      contentMarketplaceIds,
    }: {
      auditId: number;
      contentMarketplaceIds: number[];
    }) => {
      await persistUploadTabToAudit(auditId);
      return fetchJson<
        GeneratedContent & {
          contentMarketplaceId?: number;
          contentVariants?: ContentVariantRow[];
          batchResults?: Array<{ contentMarketplaceId: number; ok: boolean; error?: string }>;
        }
      >(`${basePath}/api/audits/${auditId}/generate-content`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contentMarketplaceIds }),
      });
    },
  });

  const handleWorkflowOptimizeContent = useCallback((marketplaceIds: number[]) => {
    if (!productName.trim() || !category) {
      toast({
        title: "Upload step incomplete",
        description: "Enter a product name and category on Upload before generating content.",
        variant: "destructive",
      });
      return;
    }
    void (async () => {
      const auditId = await ensureAuditDraft();
      if (!auditId) return;
      const ids = marketplaceIds.length > 0
        ? marketplaceIds
        : (contentMarketplaceId != null ? [contentMarketplaceId] : []);
      if (ids.length === 0) {
        toast({
          title: "Select a marketplace",
          description: "Choose a marketplace tab first.",
          variant: "destructive",
        });
        return;
      }

      const applyGenerated = (payload: {
        title: string;
        bulletPoints: string[];
        keywords: string[];
        htmlDescription: string;
        contentMarketplaceId?: number;
        contentVariants?: ContentVariantRow[];
        batchResults?: Array<{ contentMarketplaceId: number; ok: boolean; error?: string }>;
      }) => {
        const generated: GeneratedContent = {
          title: payload.title,
          bulletPoints: payload.bulletPoints,
          keywords: payload.keywords,
          htmlDescription: payload.htmlDescription,
        };
        setGeneratedContent(generated);
        if (currentAuditId !== auditId) setCurrentAuditId(auditId);
        queryClient.setQueryData<GetAuditQueryResult | undefined>(
          getGetAuditQueryKey(auditId),
          (current) => (current
            ? {
                ...current,
                generatedContent: generated,
                contentMarketplaceId: payload.contentMarketplaceId ?? current.contentMarketplaceId,
                contentVariants: payload.contentVariants ?? current.contentVariants,
              }
            : current),
        );
        setContentMarketplaceId((prev) => {
          if (prev != null && ids.includes(prev)) return prev;
          return payload.contentMarketplaceId ?? prev;
        });
        persistWorkflowStep(3);
        if (!isWalmartGuest) refreshCreditBalances(queryClient);
        void queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(auditId) });
        void queryClient.invalidateQueries({ queryKey: ["walmart-guest-audit", auditId] });
        const okCount = payload.batchResults?.filter((r) => r.ok).length ?? ids.length;
        const failCount = payload.batchResults?.filter((r) => !r.ok).length ?? 0;
        toast({
          title: failCount > 0 ? "Partially generated" : "Optimized content ready",
          description: failCount > 0
            ? `${okCount} marketplace(s) succeeded, ${failCount} failed.`
            : `${okCount} marketplace(s) updated.`,
        });
      };

      if (isWalmartGuest) {
        const token = walmartGuestToken ?? readWalmartGuestSession()?.guestToken;
        if (!token) {
          toast({
            title: "Could not start generate",
            description: "Refresh the page and try Save & Continue again.",
            variant: "destructive",
          });
          return;
        }
        setGuestContentPending(true);
        try {
          const payload = await generateWalmartGuestContent(auditId, token, ids);
          applyGenerated(payload as Parameters<typeof applyGenerated>[0]);
        } catch (err) {
          toast({
            title: "Optimize failed",
            description: formatWorkflowOptimizeError(err),
            variant: "destructive",
          });
        } finally {
          setGuestContentPending(false);
        }
        return;
      }

      generateListingContent.mutate(
        { auditId, contentMarketplaceIds: ids },
        {
          onSuccess: applyGenerated,
          onError: (err) => {
            toast({
              title: "Optimize failed",
              description: formatWorkflowOptimizeError(err),
              variant: "destructive",
            });
          },
        },
      );
    })();
  }, [
    productName,
    category,
    isWalmartGuest,
    walmartGuestToken,
    ensureAuditDraft,
    contentMarketplaceId,
    generateListingContent,
    currentAuditId,
    queryClient,
    persistWorkflowStep,
    toast,
  ]);

  const persistAuditImageRecordsFromGraphics = useCallback((records: Array<{
    id: string;
    type: string;
    index: number;
    currentUrl: string;
  }>) => {
    if (!currentAuditId || records.length === 0) return;
    const imageRecords = records.map((r) => ({
      id: r.id,
      type: (r.type === "feature" ? "infographic" : r.type === "lifestyle" ? "lifestyle" : "main") as "main" | "infographic" | "lifestyle",
      index: r.index,
      style: "modern",
      aspectRatio: "1:1",
      currentUrl: r.currentUrl,
      versions: [],
    }));
    patchAudit.mutate(
      { id: currentAuditId, data: { imageRecords } },
      { onSuccess: () => queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(currentAuditId) }) },
    );
  }, [currentAuditId, patchAudit, queryClient]);

  const getAplusModuleConfig = useCallback((moduleId: string): ImageTypePromptConfig => ({
    ...DEFAULT_IMAGE_TYPE_PROMPT_CONFIG,
    ...aplusModulePromptConfigs[moduleId],
  }), [aplusModulePromptConfigs]);

  const updateAplusModuleConfig = useCallback((moduleId: string, patch: Partial<ImageTypePromptConfig>) => {
    setAplusModulePromptConfigs((prev) => ({
      ...prev,
      [moduleId]: { ...DEFAULT_IMAGE_TYPE_PROMPT_CONFIG, ...prev[moduleId], ...patch },
    }));
    setIsDirty(true);
  }, []);

  const aplusModuleConfigsPayload = useMemo(() => {
    const configs: Record<string, {
      imageCustomPrompt?: string;
      promptReferenceImageUrls?: string[];
      quality: GraphicsQuality;
    }> = {};
    for (const moduleId of selectedAplusModules) {
      const config = { ...DEFAULT_IMAGE_TYPE_PROMPT_CONFIG, ...aplusModulePromptConfigs[moduleId] };
      configs[moduleId] = {
        imageCustomPrompt: (config.customPrompt ?? "").trim() || undefined,
        promptReferenceImageUrls: resolveGraphicsPromptReferenceImageUrls(
          config.referenceImages,
          uploadedImages,
          brandLogoUrl,
        ),
        quality: config.quality,
      };
    }
    return configs;
  }, [selectedAplusModules, aplusModulePromptConfigs, uploadedImages, brandLogoUrl]);

  const aplusGenerateOptions = useMemo(() => ({
    moduleConfigs: aplusModuleConfigsPayload,
  }), [aplusModuleConfigsPayload]);

  const graphicsTypeConfigsPayload = useMemo(() => {
    const configs: Record<string, {
      customPrompt?: string;
      aspectRatio: GraphicsAspectRatio;
      quality: GraphicsQuality;
      promptReferenceImageUrls?: string[];
    }> = {};
    for (const typeId of selectedImageTypes) {
      const config = { ...DEFAULT_IMAGE_TYPE_PROMPT_CONFIG, ...imageTypePromptConfigs[typeId] };
      configs[typeId] = {
        customPrompt: config.customPrompt.trim() || undefined,
        aspectRatio: config.aspectRatio,
        quality: config.quality,
        promptReferenceImageUrls: resolveGraphicsPromptReferenceImageUrls(
          config.referenceImages,
          uploadedImages,
          brandLogoUrl,
        ),
      };
    }
    return configs;
  }, [selectedImageTypes, imageTypePromptConfigs, uploadedImages, brandLogoUrl]);

  type GraphicsTypeConfigs = Record<string, {
    customPrompt?: string;
    aspectRatio?: GraphicsAspectRatio;
    quality?: GraphicsQuality;
    promptReferenceImageUrls?: string[];
  }>;

  const startGraphicsGeneration = useCallback(async ({
    auditId,
    createBody,
    imageTypes,
    typeConfigs,
    existingProjectId,
    sourceImageUrls,
  }: {
    auditId: number;
    createBody: object;
    imageTypes: string[];
    typeConfigs: GraphicsTypeConfigs;
    existingProjectId?: number | null;
    sourceImageUrls?: string[];
  }) => {
    await persistUploadTabToAudit(auditId);

    const runGenerate = async (projectId: number, sourceImageUrls?: string[]) => {
      await fetchJson(`${basePath}/api/graphics/projects/${projectId}/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageTypes,
          typeConfigs,
          ...(sourceImageUrls?.length ? { sourceImageUrls } : {}),
        }),
      });
      return projectId;
    };

    const syncGraphicsProjectSources = async (projectId: number) => {
      const body = createBody as {
        name?: string;
        productName?: string;
        category?: string;
        sourceImageUrls?: string[];
      };
      await fetchJson(`${basePath}/api/graphics/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: body.name,
          productName: body.productName,
          category: body.category,
          sourceImageUrls: body.sourceImageUrls,
        }),
      });
    };

    let projectId = existingProjectId ?? null;
    if (projectId != null) {
      await syncGraphicsProjectSources(projectId);
      try {
        await runGenerate(projectId, sourceImageUrls);
      } catch (err) {
        const notFound = err instanceof ApiFetchError && err.status === 404;
        if (!notFound) throw err;
        projectId = null;
        void queryClient.invalidateQueries({ queryKey: ["graphics-project-for-audit", auditId] });
      }
    }

    if (projectId == null) {
      const project = await fetchJson<{ id: number }>(`${basePath}/api/graphics/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(createBody),
      });
      projectId = project.id;
      try {
        await runGenerate(projectId, sourceImageUrls);
      } catch (genErr) {
        await fetch(`${basePath}/api/graphics/projects/${projectId}`, {
          method: "DELETE",
          credentials: "include",
        }).catch(() => undefined);
        throw genErr;
      }
      void queryClient.invalidateQueries({ queryKey: ["graphics-project-for-audit", auditId] });
    }

    refreshCreditBalances(queryClient);
    setGraphicsProjectId(projectId);
    setGraphicsStatus("generating");
    completionToastShownRef.current = false;
    hasSeenGeneratingRef.current = false;
    setGraphicsProgress({ generated: 0, total: imageTypes.length });
  }, [queryClient, persistUploadTabToAudit]);

  const requireGraphicsEditCredits = useCallback(() => {
    if (!isTeamMember) return true;
    const balance = memberCredits?.imageCredits ?? 0;
    if (balance < graphicsEditCreditCost) {
      toast({
        title: "Not enough image credits",
        description: `Each edit uses ${graphicsEditCreditCost} image credit${graphicsEditCreditCost === 1 ? "" : "s"}. You have ${balance}. Ask your workspace owner for more.`,
        variant: "destructive",
      });
      return false;
    }
    return true;
  }, [isTeamMember, memberCredits?.imageCredits, graphicsEditCreditCost, toast]);

  const handleDownloadGeneratedImage = useCallback(async (url: string, filename: string) => {
    try {
      await downloadAppImage(url, filename);
    } catch {
      toast({ title: "Download failed", variant: "destructive" });
    }
  }, [toast]);

  const openGraphicsEdit = useCallback((img: WorkflowGeneratedImage) => {
    if (!canEditGraphics) {
      toast({ title: "Editing not available", description: "You do not have permission to edit graphics in this workspace.", variant: "destructive" });
      return;
    }
    if (!img.recordId) {
      toast({ title: "Cannot edit", description: "Image metadata is missing. Try refreshing the page.", variant: "destructive" });
      return;
    }
    if (!requireGraphicsEditCredits()) return;
    setGraphicsEditTarget(img);
    setGraphicsEditPrompt("");
    setGraphicsEditReferenceImages([]);
  }, [canEditGraphics, requireGraphicsEditCredits, toast]);

  const submitGraphicsEdit = useCallback(async () => {
    const target = graphicsEditTarget;
    if (!target?.recordId || !graphicsEditPrompt.trim()) return;
    if (!activeGraphicsProjectId) {
      toast({ title: "Project not found", description: "Could not find the graphics project for this listing.", variant: "destructive" });
      return;
    }
    if (!requireGraphicsEditCredits()) return;

    const recordId = target.recordId;
    setGraphicsEditingIds((prev) => new Set(prev).add(recordId));
    try {
      const res = await fetch(
        `${basePath}/api/graphics/projects/${activeGraphicsProjectId}/images/${encodeURIComponent(recordId)}/edit`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            editPrompt: graphicsEditPrompt.trim(),
            referenceImageUrls: graphicsEditReferenceImages.length > 0 ? graphicsEditReferenceImages : undefined,
          }),
        },
      );
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error || "Edit failed");
      }
      const updated = await res.json() as { id: string; currentUrl: string; type?: string; index?: number };
      refreshCreditBalances(queryClient);
      setGeneratedImages((prev) => prev.map((img) => (
        img.recordId === recordId || (img.url === target.url && img.index === target.index)
          ? { ...img, url: updated.currentUrl, recordId: updated.id ?? recordId }
          : img
      )));
      void queryClient.invalidateQueries({ queryKey: ["graphics-project-for-audit", currentAuditId] });
      const projectRes = await fetch(`${basePath}/api/graphics/projects/${activeGraphicsProjectId}`, { credentials: "include" });
      if (projectRes.ok) {
        const project = await projectRes.json() as { imageRecords?: Array<{ id: string; type?: string; index?: number; currentUrl?: string }> };
        const rows = (project.imageRecords ?? [])
          .filter((r) => r.currentUrl && r.id)
          .map((r) => ({
            id: r.id!,
            type: r.type ?? "lifestyle",
            index: r.index ?? 0,
            currentUrl: r.currentUrl!,
          }));
        if (rows.length > 0) persistAuditImageRecordsFromGraphics(rows);
      }
      toast({ title: "Image updated", description: `${graphicsEditCreditCost} image credit used.` });
      setGraphicsEditTarget(null);
      setGraphicsEditPrompt("");
      setGraphicsEditReferenceImages([]);
    } catch (err) {
      toast({
        title: "Edit failed",
        description: err instanceof Error ? err.message : "Please try again",
        variant: "destructive",
      });
    } finally {
      setGraphicsEditingIds((prev) => {
        const next = new Set(prev);
        next.delete(recordId);
        return next;
      });
    }
  }, [
    graphicsEditTarget,
    graphicsEditPrompt,
    graphicsEditReferenceImages,
    activeGraphicsProjectId,
    requireGraphicsEditCredits,
    graphicsEditCreditCost,
    queryClient,
    currentAuditId,
    persistAuditImageRecordsFromGraphics,
    toast,
  ]);

  /* ── Poll graphics project status ── */
  useEffect(() => {
    const activeGraphicsProjectId = graphicsProjectId ?? existingGraphicsProject?.id ?? null;
    if (!activeGraphicsProjectId || graphicsStatus === "completed" || graphicsStatus === "failed") return;

    const poll = async () => {
      try {
        let project: {
          status: string;
          generatedCount: number;
          lifestyleCount: number;
          featureCount: number;
          imageRecords?: Array<{ id?: string; currentUrl?: string; type?: string; index?: number }>;
          errorMessage?: string | null;
        };
        if (isWalmartGuest) {
          const token = walmartGuestToken ?? readWalmartGuestSession()?.guestToken;
          if (!token) return;
          project = await pollWalmartGuestGraphics(activeGraphicsProjectId, token);
        } else {
          const res = await fetch(`${basePath}/api/graphics/projects/${activeGraphicsProjectId}`, { credentials: "include" });
          if (!res.ok) return;
          project = await res.json();
        }
        setGraphicsStatus(project.status);
        if (project.status === "generating") {
          hasSeenGeneratingRef.current = true;
        }
        const total = (project.lifestyleCount ?? 0) + (project.featureCount ?? 0);
        setGraphicsProgress({ generated: project.generatedCount ?? 0, total });
        if (project.imageRecords) {
          const imageRecords = project.imageRecords;
          setGeneratedImages((prev) => {
            const newImages = imageRecords
              .map((r) => graphicsRecordToWorkflowImage(r))
              .filter((img): img is WorkflowGeneratedImage => img != null);
            // Merge: keep existing, add new ones keyed by url+type+index
            const existingKeys = new Set(prev.map((i) => `${i.url}|${i.type}|${i.index}`));
            const merged = [...prev];
            for (const img of newImages) {
              const key = `${img.url}|${img.type}|${img.index}`;
              if (!existingKeys.has(key)) {
                merged.push(img);
                existingKeys.add(key);
              }
            }
            return merged;
          });
        }
        if (project.status === "completed") {
          setIsCreating(false);
          if (!isWalmartGuest) refreshCreditBalances(queryClient);
          if (hasSeenGeneratingRef.current && !completionToastShownRef.current) {
            completionToastShownRef.current = true;
            toast({ title: "Graphics ready!", description: `${total} images generated successfully.` });
          }
          // Persist completed graphics directly from poll data (avoids stale state)
          if (currentAuditId && project.imageRecords && !isWalmartGuest) {
            const imageRecords = project.imageRecords
              .filter((r) => r.currentUrl)
              .map((r) => ({
                id: r.id ?? `${r.type ?? "lifestyle"}_${r.index ?? 0}`,
                type: (r.type === "feature" ? "infographic" : "lifestyle") as "main" | "infographic" | "lifestyle",
                index: r.index ?? 0,
                style: "modern",
                aspectRatio: "1:1",
                currentUrl: r.currentUrl!,
                versions: [],
              }));
            patchAudit.mutate(
              { id: currentAuditId, data: { imageRecords } },
              { onSuccess: () => queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(currentAuditId) }) }
            );
          }
        }
        if (project.status === "failed") {
          setIsCreating(false);
          if (!isWalmartGuest) void queryClient.invalidateQueries({ queryKey: getGetRecentsQueryKey() });
          toast({ title: "Generation failed", description: project.errorMessage || "Something went wrong", variant: "destructive" });
        }
      } catch { /* ignore poll errors */ }
    };

    poll();
    const interval = setInterval(poll, 1500);
    return () => clearInterval(interval);
  }, [graphicsProjectId, existingGraphicsProject, graphicsStatus, toast, queryClient, currentAuditId, patchAudit, isWalmartGuest, walmartGuestToken]);

  /* ── Sync graphics status when resuming an existing project ── */
  useEffect(() => {
    if (!existingGraphicsProject) return;
    const project = existingGraphicsProject as {
      status?: string;
      imageRecords?: Array<{ id?: string; currentUrl?: string; type?: string; index?: number }>;
    };
    if (project.status === "completed" || project.status === "failed" || project.status === "generating") {
      setGraphicsStatus(project.status);
    }
    if (project.status === "generating") {
      hasSeenGeneratingRef.current = true;
    }
    if (project.imageRecords?.length) {
      setGeneratedImages((prev) => {
        const newImages = project.imageRecords!
          .map((r) => graphicsRecordToWorkflowImage(r))
          .filter((img): img is WorkflowGeneratedImage => img != null);
        if (newImages.length === 0) return prev;
        const existingKeys = new Set(prev.map((i) => i.recordId ?? `${i.url}|${i.type}|${i.index}`));
        const merged = [...prev];
        for (const img of newImages) {
          const key = img.recordId ?? `${img.url}|${img.type}|${img.index}`;
          const existingIdx = merged.findIndex((m) => (m.recordId && m.recordId === img.recordId) || (m.url === img.url && m.type === img.type && m.index === img.index));
          if (existingIdx >= 0) {
            merged[existingIdx] = img;
          } else if (!existingKeys.has(key)) {
            merged.push(img);
            existingKeys.add(key);
          }
        }
        return merged;
      });
    }
  }, [existingGraphicsProject]);

  /* ── File upload helpers ── */
  function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const rawFiles = Array.from(files).filter((f) => f.type.startsWith("image/"));
    if (rawFiles.length === 0) {
      toast({ title: "Invalid files", description: "Please upload image files only", variant: "destructive" });
      return;
    }
    setIsUploading(true);
    const results: string[] = [];
    let checked = 0;
    rawFiles.forEach((file) => {
      if (file.size > 20 * 1024 * 1024) {
        toast({ title: "Too large", description: `"${file.name}" exceeds 20 MB`, variant: "destructive" });
        checked++;
        if (checked === rawFiles.length) { setUploadedImages((p) => [...p, ...results]); setIsUploading(false); }
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        results.push(reader.result as string);
        checked++;
        if (checked === rawFiles.length) { setUploadedImages((p) => [...p, ...results]); setIsUploading(false); }
      };
      reader.onerror = () => {
        checked++;
        if (checked === rawFiles.length) { setUploadedImages((p) => [...p, ...results]); setIsUploading(false); }
      };
      reader.readAsDataURL(file);
    });
  }

  /* ── Execute create for current step ── */
  const handleCreate = useCallback(() => {
    const step = resolveBuildBrandEffectiveStep(activeStep, mergeGraphicsAplusSteps, graphicsStepPanel);
    setCreatingStep(step);
    setIsCreating(true);

    if (step === 2) {
      // Upload: create audit immediately with all available info
      if (!productName.trim()) {
        setIsCreating(false);
        toast({ title: "Product name required", description: "Please enter a product name.", variant: "destructive" });
        return;
      }
      if (!category) {
        setIsCreating(false);
        toast({ title: "Category required", description: "Please select a category.", variant: "destructive" });
        return;
      }
      const attrCheck = uploadAttributesRef.current?.validateMandatory();
      if (attrCheck && !attrCheck.ok) {
        setIsCreating(false);
        toast({
          title: "Attribute values invalid",
          description:
            attrCheck.errors[0]?.message
            ?? `Fix ${attrCheck.errors.length} attribute field(s) before continuing.`,
          variant: "destructive",
        });
        return;
      }
      const draftBody = buildAuditDraftBody(projectName, productName, brandName, category, uploadedImages, productDescription);
      if (!draftBody) {
        setIsCreating(false);
        return;
      }
      if (!apiAuthReady) {
        if (isWalmartWorkflow) {
          void (async () => {
            try {
              const details = uploadAttributesRef.current?.getProductDetails();
              if (details?.length) setGuestProductDetails(details);
              const auditId = await ensureAuditDraft();
              setIsCreating(false);
              if (!auditId) return;
              setActiveStep(3);
              toast({
                title: "Saved",
                description: "Your product details are ready. Continue optimizing your Walmart listing.",
              });
            } catch (err) {
              setIsCreating(false);
              toast({
                title: "Failed to save",
                description: await describeApiError(err),
                variant: "destructive",
              });
            }
          })();
          return;
        }
        setIsCreating(false);
        toast({
          title: "Session loading",
          description: "Wait a moment for sign-in to finish, then try again.",
          variant: "destructive",
        });
        return;
      }
      void postAuditDraft(draftBody)
        .then(async (audit) => {
          setIsCreating(false);
          setCurrentAuditId(audit.id);
          try {
            await persistUploadTabToAudit(audit.id);
          } catch {
            /* logo persistence is best-effort; core draft already saved */
          }
          try {
            const details = uploadAttributesRef.current?.getProductDetails();
            if (details?.length) {
              const existingRef =
                (queryClient.getQueryData(getGetAuditQueryKey(audit.id)) as {
                  referenceResearch?: ReferenceResearchData | null;
                } | undefined)?.referenceResearch;
              await fetchJson(`${basePath}/api/audits/${audit.id}/reference-research`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  slots:
                    existingRef?.slots
                    ?? Array.from({ length: 6 }, () => ({ url: "", notes: "" })),
                  intelligence: existingRef?.intelligence,
                  productDetails: details
                    .map((row) => ({
                      attribute: row.attribute.trim(),
                      value: row.value.trim(),
                    }))
                    .filter((row) => row.attribute && row.value),
                  analyzedAt: existingRef?.analyzedAt,
                  fetchErrors: existingRef?.fetchErrors,
                  brandLogoUrl: existingRef?.brandLogoUrl,
                  enforceMandatoryAttributes: true,
                }),
              });
              void queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(audit.id) });
            }
          } catch {
            /* attributes already partially saved via blur persist when audit existed */
          }
          toast({ title: "Project created!", description: `Saved as "${audit.projectName || audit.productName}"` });
          setActiveStep(3);
          queryClient.invalidateQueries({ queryKey: getListAuditsQueryKey() });
          void queryClient.invalidateQueries({ queryKey: getGetRecentsQueryKey() });
          void queryClient.invalidateQueries({ queryKey: ["products"] });
        })
        .catch(async (err) => {
          setIsCreating(false);
          toast({
            title: "Failed to create project",
            description: await describeApiError(err),
            variant: "destructive",
          });
        });

    } else if (step === 3) {
      if (mergeGraphicsAplusSteps) {
        setIsCreating(false);
        handleWorkflowOptimizeContent(contentMarketplaceId != null ? [contentMarketplaceId] : []);
        return;
      }
      // Listing: generate content directly (no audit)
      if (!productName.trim()) {
        setIsCreating(false);
        toast({ title: "Product name required", description: "Please enter a product name in the Upload step first.", variant: "destructive" });
        return;
      }
      if (!category) {
        setIsCreating(false);
        toast({ title: "Category required", description: "Please select a category in the Upload step first.", variant: "destructive" });
        return;
      }
      void generateListingFromUploadContext()
        .then((data) => {
          setIsCreating(false);
          setGeneratedContent(data);
          persistWorkflowStep(3);
          toast({ title: "Listing content ready!", description: "Your optimized content is ready." });
          refreshCreditBalances(queryClient);
        })
        .catch((err) => {
          setIsCreating(false);
          toast({
            title: "Failed",
            description: err instanceof Error ? err.message : "Content generation failed",
            variant: "destructive",
          });
        });

    } else if (step === 4) {
      // Graphics
      if (selectedImageTypes.length === 0) {
        setIsCreating(false);
        toast({ title: "Select image types", description: "Please select at least one image type.", variant: "destructive" });
        return;
      }
      if (isWalmartGuest || (isWalmartWorkflow && !apiAuthReady)) {
        void (async () => {
          try {
            const auditId = await ensureAuditDraft({ graphicsImageCount: selectedImageTypes.length });
            const token = walmartGuestToken ?? readWalmartGuestSession()?.guestToken;
            if (!auditId || !token) {
              setIsCreating(false);
              toast({
                title: "Could not start graphics",
                description: "Save your product details first, then try again.",
                variant: "destructive",
              });
              return;
            }
            if (uploadedImages.length === 0 && scratchWorkflowImageUrls.length === 0) {
              setIsCreating(false);
              toast({
                title: "Product images required",
                description: "Upload at least one product photo on Upload before generating graphics.",
                variant: "destructive",
              });
              return;
            }
            const sourceImageUrls =
              scratchWorkflowImageUrls.length > 0 ? scratchWorkflowImageUrls : uploadedImages;
            const started = await startWalmartGuestGraphics({
              auditId,
              guestToken: token,
              name: projectName.trim() || productName || "Product",
              productName: productName || "Product",
              category,
              sourceImageUrls,
              imageTypes: selectedImageTypes,
              typeConfigs: graphicsTypeConfigsPayload,
            });
            setGraphicsProjectId(started.id);
            setGraphicsStatus("generating");
            completionToastShownRef.current = false;
            hasSeenGeneratingRef.current = false;
            setGraphicsProgress({
              generated: started.generatedCount ?? 0,
              total: selectedImageTypes.length,
            });
            toast({
              title: "Generating graphics",
              description: "Creating your Walmart listing images…",
            });
          } catch (err) {
            setGraphicsStatus("failed");
            toast({
              title: "Graphics generation failed",
              description: err instanceof Error ? err.message : "Please try again",
              variant: "destructive",
            });
          } finally {
            setIsCreating(false);
          }
        })();
        return;
      }
      const graphicsCreditsNeeded = selectedImageTypes.length * aplusImageCostPerModule;
      if (!hasTeamAwareImageCredits(isTeamMember, memberCredits?.imageCredits, accountImageCredits, graphicsCreditsNeeded)) {
        setIsCreating(false);
        const balance = teamAwareImageCreditBalance(isTeamMember, memberCredits?.imageCredits, accountImageCredits);
        toast({
          title: "Insufficient image credits",
          description: `You need ${graphicsCreditsNeeded} image credits but only have ${balance}.`,
          variant: "destructive",
        });
        return;
      }
      // Reuse existing graphics project for this audit, or create new one
      void ensureAuditDraft({ graphicsImageCount: selectedImageTypes.length }).then(async (auditId) => {
        if (!auditId) {
          setIsCreating(false);
          return;
        }
        try {
          const freshProject = await fetchGraphicsProjectForAudit(auditId);
          await startGraphicsGeneration({
            auditId,
            existingProjectId: freshProject?.id ?? existingGraphicsProject?.id ?? null,
            createBody: {
              name: projectName.trim() || productName || "Product",
              productName: productName || "Product",
              category,
              sourceImageUrls:
                scratchWorkflowImageUrls.length > 0 ? scratchWorkflowImageUrls : uploadedImages,
              imageTypes: selectedImageTypes,
              auditId,
            },
            imageTypes: selectedImageTypes,
            typeConfigs: graphicsTypeConfigsPayload,
            sourceImageUrls:
              scratchWorkflowImageUrls.length > 0 ? scratchWorkflowImageUrls : uploadedImages,
          });
        } catch (err) {
          setGraphicsStatus("failed");
          toast({
            title: "Graphics generation failed",
            description: err instanceof Error ? err.message : "Please try again",
            variant: "destructive",
          });
        } finally {
          setIsCreating(false);
        }
      });

    }
  }, [activeStep, mergeGraphicsAplusSteps, graphicsStepPanel, handleWorkflowOptimizeContent, contentMarketplaceId, selectedImageTypes, productName, projectName, category, uploadedImages, graphicsTypeConfigsPayload, getImageTypeConfig, brandName, ensureAuditDraft, fetchGraphicsProjectForAudit, startGraphicsGeneration, existingGraphicsProject, toast, isTeamMember, memberCredits?.imageCredits, accountImageCredits, aplusImageCostPerModule, generateListingFromUploadContext, persistWorkflowStep, queryClient, scratchWorkflowImageUrls, apiAuthReady, isWalmartWorkflow]);

  const handleGenerateAplus = useCallback(() => {
    if (generateAplus.isPending || aplusStatus === "generating" || isCreating) return;
    if (!productName.trim()) {
      toast({ title: "Product name required", description: "Please enter a product name in the Upload step first.", variant: "destructive" });
      return;
    }
    if (!category) {
      toast({ title: "Category required", description: "Please select a category in the Upload step first.", variant: "destructive" });
      return;
    }
    if (selectedAplusModules.length === 0) {
      toast({ title: "Select modules", description: "Choose at least one A+ module to generate.", variant: "destructive" });
      return;
    }
    const imageCreditsNeeded = aplusImageCostPerModule * selectedAplusModules.length;
    if (!hasTeamAwareImageCredits(isTeamMember, memberCredits?.imageCredits, accountImageCredits, imageCreditsNeeded)) {
      const imageBalance = teamAwareImageCreditBalance(isTeamMember, memberCredits?.imageCredits, accountImageCredits);
      toast({
        title: "Insufficient image credits",
        description: `You need ${imageCreditsNeeded} image credits but only have ${imageBalance}.${isTeamMember ? " Ask your workspace owner to assign more." : ""}`,
        variant: "destructive",
      });
      return;
    }
    void (async () => {
      const auditId = await ensureAuditDraft({ aplusModuleCount: selectedAplusModules.length });
      if (!auditId) return;
      try {
        await persistUploadTabToAudit(auditId);
      } catch (err) {
        toast({
          title: "Could not save upload references",
          description: err instanceof Error ? err.message : "Please try again",
          variant: "destructive",
        });
        return;
      }
      setCreatingStep(5);
      setGraphicsStepPanel("aplus");
      setActiveStep(mergeGraphicsAplusSteps ? 4 : 5);
      setIsCreating(true);
      setAplusStatus("generating");
      setAplusProgress({ done: 0, total: selectedAplusModules.length || 4 });
      aplusCompletionToastShownRef.current = false;
      patchAudit.mutate({ id: auditId, data: { currentStep: uiStepToApiStep(5) } });
      generateAplus.mutate({
        auditId,
        moduleIds: selectedAplusModules,
        imageUrls: scratchWorkflowImageUrls.length > 0 ? scratchWorkflowImageUrls : uploadedImages,
        ...aplusGenerateOptions,
      });
    })();
  }, [productName, category, selectedAplusModules, generateAplus, patchAudit, toast, isTeamMember, memberCredits, accountImageCredits, aplusImageCostPerModule, aplusGenerateOptions, ensureAuditDraft, persistUploadTabToAudit, mergeGraphicsAplusSteps, scratchWorkflowImageUrls, uploadedImages, aplusStatus, isCreating]);

  /* ── Auto-save helper ── */
  const autoSave = useCallback((step: StepId) => {
    if (!currentAuditId) return;
    const payload: Record<string, unknown> = { currentStep: uiStepToApiStep(step) };
    if (projectName) payload.projectName = projectName;
    if (brandName) payload.brandName = brandName;
    if (productName) payload.productName = productName;
    if (category) payload.category = category;
    if (uploadedImages.length) payload.imageUrls = uploadedImages;
    if (generatedContent) payload.generatedContent = generatedContent;
    if (selectedImageTypes.length) payload.selectedImageTypes = selectedImageTypes;
    // Persist generated images via imageRecords — only if there are real URLs
    if (generatedImages.length > 0 && generatedImages.some((img) => img.url)) {
      payload.imageRecords = generatedImages
        .filter((img) => img.url)
        .map((img, i) => ({
          id: `${img.type}_${img.index ?? i}`,
          type: img.type === "infographic" ? "infographic" : "lifestyle",
          index: img.index ?? i,
          style: "modern",
          aspectRatio: "1:1",
          currentUrl: img.url,
          versions: [],
        }));
    }
    patchAudit.mutate(
      { id: currentAuditId, data: payload },
      {
        onSuccess: () => {
          queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(currentAuditId) });
          void queryClient.invalidateQueries({ queryKey: ["audit-export-preview", currentAuditId] });
        },
      }
    );
    setIsDirty(false);
  }, [currentAuditId, projectName, brandName, productName, category, uploadedImages, generatedContent, generatedImages, selectedImageTypes, patchAudit, queryClient]);

  const exportStepPrimedRef = useRef(false);
  useEffect(() => {
    if (activeStep !== 7 || !currentAuditId) {
      exportStepPrimedRef.current = false;
      return;
    }
    if (exportStepPrimedRef.current) return;
    exportStepPrimedRef.current = true;
    autoSave(7);
  }, [activeStep, currentAuditId, autoSave]);

  const handleOpenProductExplorer = useCallback(() => {
    if (!currentAuditId) {
      toast({ title: "Save project first", description: "Complete the Upload step before continuing.", variant: "destructive" });
      return;
    }
    if (!generatedContent) {
      toast({ title: "Listing content required", description: "Generate listing content before continuing to Product Explorer.", variant: "destructive" });
      return;
    }
    autoSave(7);
    persistWorkflowStep(7);
    void queryClient.invalidateQueries({ queryKey: ["products"] });
    nav(`${basePath}/products/${currentAuditId}?source=listing`);
    toast({
      title: "Saved to Product Explorer",
      description: "Publish to Amazon, Shopify, or WooCommerce from the Marketplaces step.",
    });
  }, [autoSave, currentAuditId, generatedContent, nav, persistWorkflowStep, queryClient, toast]);

  const handleSaveSelectedProductToExplorer = useCallback(() => {
    if (!selectedProduct || selectedProduct.sourceType === "graphics") return;
    const source = selectedProduct.sourceType === "audit" ? "audit" : "listing";
    void queryClient.invalidateQueries({ queryKey: ["products"] });
    nav(`${basePath}/products/${selectedProduct.id}?source=${source}`);
    toast({
      title: "Saved to Product Explorer",
      description: "Continue editing, publishing, and marketplace sync from Product Explorer.",
    });
  }, [nav, queryClient, selectedProduct, toast]);

  const handleSaveSelectedProductToAudit = useCallback(() => {
    if (!selectedProduct || selectedProduct.sourceType === "graphics") return;
    void queryClient.invalidateQueries({ queryKey: ["products"] });
    nav(auditListingDetailViewPath(selectedProduct.id, AUDIT_LISTING_HISTORY_FROM, "audit_result"));
    toast({
      title: "Saved to Audit",
      description: "Review listing scores and recommendations on the Audit result tab.",
    });
  }, [nav, queryClient, selectedProduct, toast]);

  const [graphicsProjectLinking, setGraphicsProjectLinking] = useState(false);

  const handleOpenSelectedProductGraphics = useCallback(() => {
    if (!selectedProduct) return;
    if (selectedProduct.sourceType === "graphics") {
      nav(graphicsInDetailViewPath(selectedProduct.id, "overview"));
      return;
    }
    const auditId = selectedProduct.id;
    setGraphicsProjectLinking(true);
    void (async () => {
      try {
        const projectId = await ensureGraphicsProjectForAudit(auditId);
        await queryClient.invalidateQueries({ queryKey: ["products"] });
        await queryClient.invalidateQueries({ queryKey: ["graphics-project", String(projectId)] });
        nav(graphicsInDetailViewPath(projectId, "overview"));
        toast({
          title: "Create Graphics",
          description: "Review the product overview, then switch to Create Graphics to generate images.",
        });
      } catch (err) {
        toast({
          title: "Could not open graphics project",
          description: err instanceof Error ? err.message : "Please try again.",
          variant: "destructive",
        });
      } finally {
        setGraphicsProjectLinking(false);
      }
    })();
  }, [nav, queryClient, selectedProduct, toast]);

  const step1OpensExistingDestination =
    activeStep === 1
    && selectedProduct !== null
    && selectedProduct.sourceType !== "graphics";

  const step1PrimaryOpensAudit =
    step1OpensExistingDestination
    && workflowFromAuditListings
    && workflowEntry === "existing";

  const step1PrimaryOpensGraphics =
    step1OpensExistingDestination
    && workflowFromCreateGraphics
    && workflowEntry === "existing";

  const step1PrimaryOpensProductExplorer =
    step1OpensExistingDestination
    && !step1PrimaryOpensAudit
    && !step1PrimaryOpensGraphics;

  const handleStepClick = useCallback((step: StepId) => {
    setIsCreating(false);
    if (step >= 4) {
      if (isWalmartWorkflow && !apiAuthReady) {
        setActiveStep(step);
        return;
      }
      void ensureAuditDraft().then((auditId) => {
        if (!auditId) return;
        setActiveStep(step);
        if (step > 1) persistWorkflowStep(step);
      });
      return;
    }
    setActiveStep(step);
    if (step > 1) persistWorkflowStep(step);
  }, [persistWorkflowStep, ensureAuditDraft, isWalmartWorkflow, apiAuthReady]);

  /* ── Bottom bar ── */
  function handleBack() {
    if (activeStep === 1) {
      nav(returnTo);
      return;
    }
    if (workflowEntry === "scratch" && activeStep === 2) {
      nav(returnTo);
      return;
    }
    if (resumeAuditId && activeStep === 2) {
      nav(returnTo);
      return;
    }
    const prev = prevBuildBrandUiStep(activeStep, mergeGraphicsAplusSteps);
    autoSave(prev);
    setActiveStep(prev);
  }

  function handleSkipToUpload() {
    setSelectedProduct(null);
    setCurrentAuditId(null);
    stepRestoredForAuditIdRef.current = null;
    lastRestoredAtRef.current = null;
    const params = new URLSearchParams(window.location.search);
    params.delete("resume");
    const query = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
    setActiveStep(2);
  }

  /* ── Next step ── */
  function handleNextStep() {
    if (activeStep === 1) {
      if (selectedProduct !== null) {
        if (selectedProduct.sourceType === "graphics") {
          nav(selectedProduct.workflowUrl);
          return;
        }
        if (step1PrimaryOpensAudit) {
          handleSaveSelectedProductToAudit();
        } else if (step1PrimaryOpensGraphics) {
          handleOpenSelectedProductGraphics();
        } else {
          handleSaveSelectedProductToExplorer();
        }
        return;
      }
      toast({
        title: "Select a product or create new",
        description: "Choose an existing product from the list, or use “Create new product instead”.",
        variant: "destructive",
      });
      return;
    }
    if (activeStep === 2) {
      if (!productName.trim()) {
        toast({ title: "Product name required", description: "Please enter a product name before continuing.", variant: "destructive" });
        return;
      }
      if (!category) {
        toast({ title: "Category required", description: "Please select a category before continuing.", variant: "destructive" });
        return;
      }
      const attrCheck = uploadAttributesRef.current?.validateMandatory();
      if (attrCheck && !attrCheck.ok) {
        toast({
          title: "Attribute values invalid",
          description:
            attrCheck.errors[0]?.message
            ?? `Fix ${attrCheck.errors.length} attribute field(s) before continuing.`,
          variant: "destructive",
        });
        return;
      }
      if (currentAuditId === null) {
        handleCreate();
        return;
      }
      void uploadAttributesRef.current?.flushPersist({ enforceMandatory: true });
    }
    const next = nextBuildBrandUiStep(activeStep, mergeGraphicsAplusSteps);
    if (next) {
      autoSave(next);
      setActiveStep(next);
    }
  }

  const handleSaveProductFromExport = useCallback(() => {
    if (!currentAuditId) return;
    autoSave(7);
    toast({ title: "Product saved", description: "Your listing package is saved to this project." });
  }, [autoSave, currentAuditId, toast]);

  const workflowUploadReady = Boolean(productName.trim() && category);

  const scratchOptimizeListingPanel = useMemo(
    () => (
      <ListingMarketplaceContentPanel
        contentMarketplaces={workflowMarketplaces}
        contentMarketplaceId={contentMarketplaceId}
        onContentMarketplaceChange={handleContentMarketplaceChange}
        contentVariants={contentVariants}
        legacyGeneratedContent={generatedContent}
        legacyMarketplaceId={auditSavedContentMarketplaceId}
        suggestions={scratchListingSuggestions}
        isOptimizing={generateListingContent.isPending || guestContentPending}
        onGenerate={handleWorkflowOptimizeContent}
        optimizeDisabled={!workflowUploadReady || isCreating}
        marketplacesLoading={marketplacesLoading}
        existingContent={scratchExistingListingContent}
        showListingCompare={listingContentViewHasBaseline(scratchExistingListingContent)}
        auditId={currentAuditId}
        onLivePreviewChange={handleLivePreviewChange}
        onContentVariantsUpdated={(variants) => {
          if (!currentAuditId) return;
          queryClient.setQueryData<GetAuditQueryResult | undefined>(
            getGetAuditQueryKey(currentAuditId),
            (current) => (current ? { ...current, contentVariants: variants } : current),
          );
          const row = variants.find((v) => v.contentMarketplaceId === contentMarketplaceId) ?? variants[0];
          const gc = row?.generatedContent;
          if (gc?.title?.trim()) {
            setGeneratedContent({
              title: gc.title,
              bulletPoints: gc.bulletPoints ?? [],
              keywords: gc.keywords ?? [],
              htmlDescription: gc.htmlDescription ?? "",
            });
          }
        }}
      />
    ),
    [
      auditSavedContentMarketplaceId,
      contentMarketplaceId,
      handleContentMarketplaceChange,
      handleLivePreviewChange,
      workflowMarketplaces,
      contentVariants,
      currentAuditId,
      generateListingContent.isPending,
      guestContentPending,
      generatedContent,
      handleWorkflowOptimizeContent,
      isCreating,
      marketplacesLoading,
      queryClient,
      scratchExistingListingContent,
      scratchListingSuggestions,
      workflowUploadReady,
    ],
  );

  const scratchExplorerGraphicsStep = useMemo(
    () => (
      <div className="rounded-lg border border-slate-200 bg-white p-3.5 shadow-sm space-y-3 min-w-0">
        {!isWalmartWorkflow ? (
          <BuildBrandGraphicsAplusSubTabs active={graphicsStepPanel} onChange={setGraphicsStepPanel} />
        ) : null}
        {!canEditGraphics && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            Your workspace role does not include permission to create graphics. Ask your workspace owner to enable
            <strong> Build Your Brand </strong> or <strong> Create Graphics </strong> edit access.
          </div>
        )}
        {!currentAuditId ? (
          <p className="text-sm text-muted-foreground px-1 py-4">
            Save your project from the Upload step before generating graphics
            {isWalmartWorkflow ? "." : " or A+ content."}
          </p>
        ) : graphicsStepPanel === "graphics" || isWalmartWorkflow ? (
          <div className="min-w-0 pt-1">
            <GraphicsWizard
              embedded
              createOnly
              auditId={currentAuditId}
              productName={productName || "Product"}
              imageUrls={scratchWorkflowImageUrls}
              category={category || null}
              targetKeywords={(auditData?.targetKeywords as string[] | null | undefined) ?? null}
            />
          </div>
        ) : (
          <div className="min-w-0 pt-1">
            <AplusContentWizard
              embedded
              createOnly
              auditId={currentAuditId}
              productName={productName || "Product"}
            />
          </div>
        )}
      </div>
    ),
    [
      canEditGraphics,
      category,
      currentAuditId,
      graphicsStepPanel,
      isWalmartWorkflow,
      productName,
      auditData?.targetKeywords,
      scratchWorkflowImageUrls,
    ],
  );

  const scratchHasOptimizedListing = useMemo(
    () => workflowHasOptimizedScratchListing(generatedContent, contentVariants, scratchListingIdentity),
    [generatedContent, contentVariants, scratchListingIdentity],
  );

  const stepCompleted = useMemo((): Record<StepId, boolean> => ({
    1: activeStep > 1 || currentAuditId !== null,
    2: uploadedImages.length > 0 || currentAuditId !== null,
    3: mergeGraphicsAplusSteps
      ? scratchHasOptimizedListing
      : workflowHasGeneratedListing(generatedContent, contentVariants, scratchListingIdentity),
    4: mergeGraphicsAplusSteps
      ? activeStep >= 6
      : generatedImages.some((img) => Boolean(img.url)) || graphicsStatus === "completed",
    5: aplusModules.length > 0 || aplusStatus === "completed",
    6: mergeGraphicsAplusSteps
      ? scratchHasOptimizedListing
      : workflowHasGeneratedListing(generatedContent, contentVariants, scratchListingIdentity),
    7: mergeGraphicsAplusSteps
      ? scratchHasOptimizedListing
      : workflowHasGeneratedListing(generatedContent, contentVariants, scratchListingIdentity),
  }), [
    activeStep,
    currentAuditId,
    uploadedImages,
    generatedContent,
    contentVariants,
    scratchListingIdentity,
    generatedImages,
    graphicsStatus,
    aplusModules,
    aplusStatus,
    mergeGraphicsAplusSteps,
    scratchHasOptimizedListing,
  ]);

  const productExplorerSaveBlocker = useMemo((): string | null => {
    if (patchAudit.isPending) return "Saving your project…";
    if (!workflowUploadReady) return "Enter a product name and category on the Upload step first.";
    if (!currentAuditId) return "Saving your project…";
    const listingReady = mergeGraphicsAplusSteps
      ? scratchHasOptimizedListing
      : workflowHasGeneratedListing(generatedContent, contentVariants, scratchListingIdentity);
    if (!listingReady) {
      return "Go to the Listing step and generate optimized content for at least one marketplace.";
    }
    return null;
  }, [
    currentAuditId,
    generatedContent,
    contentVariants,
    scratchListingIdentity,
    patchAudit.isPending,
    workflowUploadReady,
    mergeGraphicsAplusSteps,
    scratchHasOptimizedListing,
  ]);

  const canSaveToProductExplorer = productExplorerSaveBlocker === null;

  const hideWorkflowStepper = workflowEntry === "existing" && activeStep === 1;
  const hideSelectStepInStepper =
    workflowEntry === "scratch" || workflowEntry === "existing";

  /* ════════════════════════════════════════════════════════════════════════ */
  return (
    <div className="flex flex-col h-full overflow-hidden bg-background">

      {/* ── Top Progress Stepper ─────────────────────────────────────────── */}
      {!hideWorkflowStepper && (
        <div className="border-b border-border bg-card py-0 flex-shrink-0 px-4 sm:px-6 lg:px-8">
          <div className="w-full lg:max-w-6xl lg:mx-auto min-w-0">
            <BuildBrandWorkflowStepper
              className="border-0 rounded-none"
              activeStep={activeStep}
              stepCompleted={stepCompleted}
              onStepClick={handleStepClick}
              hideSelectStep={hideSelectStepInStepper}
              mergeGraphicsAplusSteps={mergeGraphicsAplusSteps}
              walmartChannel={isWalmartWorkflow}
            />
          </div>
        </div>
      )}

      {/* ── Content area (relative for panel positioning) ─────────────────── */}
      <div className="flex-1 overflow-y-auto relative">

        {/* Loading panel */}
        {isCreating && (
          <CreatingPanel
            stepId={creatingStep}
            onCancel={() => setIsCreating(false)}
            walmartChannel={isWalmartWorkflow}
          />
        )}

        <div
          className={cn(
            "py-4 sm:py-5 w-full min-w-0 px-4 sm:px-6 lg:px-8 mx-auto",
            activeStep === 2
              ? "max-w-[min(100rem,100%)] xl:max-w-[min(96rem,calc(100vw-3rem))] 2xl:max-w-[min(100rem,calc(100vw-4rem))]"
              : "lg:max-w-6xl",
          )}
        >

          {/* STEP 1: Select existing product ── */}
          {activeStep === 1 && (
            <BuildBrandProductSearch
              selectedProduct={selectedProduct}
              onSelectProduct={setSelectedProduct}
              onSkipToUpload={handleSkipToUpload}
              primaryActionTarget={
                workflowFromAuditListings
                  ? "audit"
                  : workflowFromCreateGraphics
                    ? "graphics"
                    : "product-explorer"
              }
            />
          )}

          {/* STEP 2: Upload ── */}
          {activeStep === 2 && (
            <div className="w-full max-w-none space-y-5 sm:space-y-6">
              {/* Header */}
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-orange-100 flex items-center justify-center">
                  <Upload className="w-4 h-4 text-orange-500" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-foreground">Upload Product Images</h2>
                  <p className="text-xs text-muted-foreground">Add high-quality images to showcase your product in the best way</p>
                </div>
              </div>

              {/* Two-column: upload zone + preview */}
              <div className="w-full border border-border rounded-2xl p-4 sm:p-5 lg:p-6 grid grid-cols-1 lg:grid-cols-2 gap-4 lg:gap-6">
                {/* Left: upload zone */}
                <div
                  className="border-2 border-dashed border-orange-200 rounded-xl bg-orange-500/5 p-6 flex flex-col items-center gap-3 cursor-pointer hover:bg-orange-500/10 transition-colors"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); handleFiles(e.dataTransfer.files); }}
                >
                  <div className="w-14 h-14 rounded-full bg-orange-500/10 flex items-center justify-center">
                    <Upload className="w-7 h-7 text-orange-400" />
                  </div>
                  <div className="text-center">
                    <p className="text-xs font-semibold text-foreground">Drag or upload product images</p>
                    <p className="text-xs text-muted-foreground mt-0.5">PNG, JPG up to 20MB each</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    className="flex items-center gap-2 px-4 py-2 bg-orange-500 hover:bg-orange-600 text-white text-sm font-medium rounded-xl transition-colors w-full justify-center"
                  >
                    <Monitor className="w-4 h-4" />
                    Upload from device
                  </button>
                  <span className="text-xs text-muted-foreground">or</span>
                  <button
                    type="button"
                    onClick={() => cameraRef.current?.click()}
                    className="flex items-center gap-2 px-4 py-2 border border-border text-foreground hover:bg-muted text-sm font-medium rounded-xl transition-colors w-full justify-center"
                  >
                    <Camera className="w-4 h-4 text-orange-400" />
                    Use camera
                  </button>
                  <div className="flex items-start gap-2 bg-orange-500/10 border border-orange-100 rounded-lg px-3 py-2 w-full">
                    <Lightbulb className="w-3.5 h-3.5 text-orange-400 mt-0.5 flex-shrink-0" />
                    <p className="text-xs text-orange-600">Tip: Use high-quality images with good lighting for better results.</p>
                  </div>
                  <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => handleFiles(e.target.files)} />
                  <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => handleFiles(e.target.files)} />
                </div>

                {/* Right: uploaded images preview */}
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">
                      Uploaded Images ({uploadedImages.length}/10)
                    </span>
                    {uploadedImages.length > 0 && (
                      <button
                        className="text-xs text-orange-500 hover:text-orange-600 font-medium"
                        onClick={() => setUploadedImages([])}
                      >
                        Clear all
                      </button>
                    )}
                  </div>

                  {uploadedImages.length === 0 ? (
                    <div className="flex-1 flex items-center justify-center text-muted-foreground/50 text-sm border-2 border-dashed border-border rounded-xl py-10">
                      No images yet
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {uploadedImages.slice(0, 8).map((img, idx) => (
                          <div key={idx} className="relative aspect-square rounded-xl border border-border overflow-hidden bg-card">
                            <img src={img} alt={`Preview ${idx + 1}`} className="w-full h-full object-cover" />
                            <button
                              className="absolute top-1 right-1 w-5 h-5 bg-card/90 rounded-full border border-border flex items-center justify-center text-muted-foreground hover:text-red-500 transition-colors"
                              onClick={() => setUploadedImages((p) => p.filter((_, i) => i !== idx))}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        className="mt-auto w-full flex items-center justify-center gap-2 border border-border rounded-xl py-2.5 text-xs text-orange-500 hover:bg-orange-500/10 font-medium transition-colors"
                      >
                        <Plus className="w-4 h-4" />
                        Add more images
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Product Details */}
              <div className="w-full max-w-none space-y-3 sm:space-y-4">
                <div className="flex items-center gap-2 mb-3">
                  <div className="w-8 h-8 rounded-lg bg-orange-100 flex items-center justify-center">
                    <FileText className="w-4 h-4 text-orange-500" />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-foreground">Product Details</p>
                    <p className="text-xs text-muted-foreground">Provide basic information about your product</p>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground">Project Name</label>
                  <Input
                    value={projectName}
                    onChange={(e) => { setProjectName(e.target.value); if (currentAuditId) setIsDirty(true); }}
                    placeholder="e.g. Summer Launch 2025"
                    className={cn(UPLOAD_TAB_FIELD_CLASS, "h-11 sm:h-12 text-sm")}
                  />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 lg:gap-6">
                  <div className="space-y-1.5 min-w-0">
                    <label className="text-xs font-medium text-foreground">Brand Name</label>
                    <Input
                      value={brandName}
                      onChange={(e) => { setBrandName(e.target.value); if (currentAuditId) setIsDirty(true); }}
                      placeholder={egPlaceholderCompanyWithPrefix()}
                      className={cn(UPLOAD_TAB_FIELD_CLASS, "h-11 sm:h-12 text-sm")}
                    />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <label className="text-xs font-medium text-foreground">Product Name <span className="text-red-500">*</span></label>
                    <Input
                      value={productName}
                      onChange={(e) => { setProductName(e.target.value); if (currentAuditId) setIsDirty(true); }}
                      placeholder="Enter product name"
                      className={cn(UPLOAD_TAB_FIELD_CLASS, "h-11 sm:h-12 text-sm")}
                    />
                  </div>
                </div>
                <ListingVariationsSection
                  value={listingVariations}
                  disabled={isUploading || isCreating}
                  applying={applyingVariations}
                  onChange={(next) => {
                    setListingVariations(next);
                    if (currentAuditId) setIsDirty(true);
                  }}
                  onApply={() => { void applyListingVariations(); }}
                />
                <BrandLogoUpload
                  value={brandLogoUrl}
                  disabled={isUploading}
                  onInvalidFile={(description) => toast({ title: "Invalid logo", description, variant: "destructive" })}
                  onChange={(next) => {
                    setBrandLogoUrl(next);
                    if (currentAuditId) setIsDirty(true);
                  }}
                />
                <div className="space-y-1.5 w-full">
                  <label className="text-xs font-medium text-foreground">Product Description</label>
                  <Textarea
                    value={productDescription}
                    onChange={(e) => {
                      const next = e.target.value.slice(0, 4000);
                      setProductDescription(next);
                      if (currentAuditId) setIsDirty(true);
                    }}
                    placeholder="Materials, key features, who it's for, sizing, care instructions — used for optimized content, graphics, and A+ modules."
                    className={cn(UPLOAD_TAB_FIELD_CLASS, "min-h-[100px] sm:min-h-[120px] resize-y text-sm")}
                    rows={4}
                  />
                  <p className="text-[11px] text-muted-foreground">Optional. Combined with your uploaded images and product name for AI generation.</p>
                </div>
                <AmazonBrowseCategorySelect
                  required
                  label="Category"
                  value={category}
                  onChange={(v) => {
                    setCategory(v);
                    if (currentAuditId) setIsDirty(true);
                  }}
                />

                <BuildBrandUploadAttributesSection
                  key={currentAuditId ?? "new-upload"}
                  ref={uploadAttributesRef}
                  auditId={currentAuditId}
                  initialData={
                    (auditData as { referenceResearch?: ReferenceResearchData | null } | undefined)
                      ?.referenceResearch ?? null
                  }
                  creditLabel={referenceCreditLabel}
                  onEnsureAudit={ensureAuditDraft}
                  onResearchUpdated={() => {
                    if (currentAuditId) {
                      void queryClient.invalidateQueries({
                        queryKey: getGetAuditQueryKey(currentAuditId),
                      });
                    }
                  }}
                />
              </div>
            </div>
          )}

          {/* STEP 3: Listing ── */}
          {activeStep === 3 && mergeGraphicsAplusSteps && (
            <div className="space-y-4 min-w-0">{scratchOptimizeListingPanel}</div>
          )}

          {activeStep === 3 && !mergeGraphicsAplusSteps && (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-orange-100 flex items-center justify-center">
                  <FileText className="w-5 h-5 text-orange-500" />
                </div>
                <div>
                  <h2 className="text-base font-semibold text-foreground">Create Listing Content</h2>
                  <p className="text-xs text-muted-foreground">AI will generate optimized content based on your product images and details</p>
                </div>
              </div>

              {/* What gets generated */}
              <div className="bg-card border border-border rounded-2xl p-6 space-y-4">
                <p className="text-xs font-medium text-foreground">What will be generated</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {["Product Title", "Bullet Points", "Keywords", "Description"].map((item) => (
                    <div key={item} className="flex items-center gap-2 text-xs text-muted-foreground">
                      <div className="w-5 h-5 rounded-full bg-orange-100 flex items-center justify-center flex-shrink-0">
                        <Check className="w-3 h-3 text-orange-500" />
                      </div>
                      {item}
                    </div>
                  ))}
                </div>
              </div>

              <ContentMarketplaceSelect
                marketplaces={workflowMarketplaces}
                value={contentMarketplaceId}
                onChange={setContentMarketplaceId}
                loading={marketplacesLoading}
                disabled={isCreating}
                className="bg-card border border-border rounded-2xl p-4"
              />

              <div className="bg-orange-500/10 border border-orange-100 rounded-2xl p-5 flex items-start gap-3">
                <Sparkles className="w-5 h-5 text-orange-400 mt-0.5 flex-shrink-0" />
                <div>
                  <p className="text-xs font-semibold text-orange-900">AI-Powered Optimization</p>
                  <p className="text-xs text-orange-700 mt-1">
                    Our AI generates titles, bullet points, keywords, and descriptions using Upload-step product details,
                    attributes, and reference research, plus rules for{" "}
                    <span className="font-medium">{selectedMarketplace?.name ?? "your selected marketplace"}</span>.
                  </p>
                </div>
              </div>

              {/* Generate button — no ASIN required */}
              <button
                type="button"
                onClick={() => {
                  if (!productName.trim()) {
                    toast({ title: "Product name required", description: "Please enter a product name in the Upload step first.", variant: "destructive" });
                    return;
                  }
                  if (!category) {
                    toast({ title: "Category required", description: "Please select a category in the Upload step first.", variant: "destructive" });
                    return;
                  }
                  setCreatingStep(3);
                  setIsCreating(true);

                  void generateListingFromUploadContext()
                    .then((data) => {
                      setIsCreating(false);
                      setGeneratedContent(data);
                      persistWorkflowStep(3);
                      toast({
                        title: generatedContent ? "Listing content regenerated!" : "Listing content ready!",
                        description: "Your optimized content is ready.",
                      });
                      refreshCreditBalances(queryClient);
                    })
                    .catch((err) => {
                      setIsCreating(false);
                      toast({
                        title: "Failed",
                        description: err instanceof Error ? err.message : "Content generation failed",
                        variant: "destructive",
                      });
                    });
                }}
                disabled={isCreating}
                className="w-full flex items-center justify-center gap-2.5 py-2.5 bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white text-sm font-semibold rounded-xl transition-colors shadow-sm shadow-orange-200"
              >
                {isCreating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                {generatedContent ? "Regenerate Content" : "Generate Listing Content"}
              </button>

              {/* Display generated content */}
              {generatedContent && (
                <div className="bg-card border border-orange-200 rounded-2xl overflow-hidden shadow-sm">
                  <div className="bg-orange-500/10 border-b border-orange-100 px-6 py-3 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-orange-500" />
                    <p className="text-xs font-semibold text-orange-900">Generated Content</p>
                  </div>
                  <div className="p-6 space-y-5">
                    {/* Title */}
                    <div>
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">Product Title</p>
                      <p className="text-xs text-foreground font-medium">{generatedContent.title}</p>
                    </div>
                    {/* Bullet Points */}
                    <div>
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">Bullet Points</p>
                      <ul className="space-y-1.5">
                        {previewBullets.map((b, i) => (
                          <li key={i} className="text-xs text-foreground flex items-start gap-2 leading-relaxed">
                            <span className="w-5 h-5 rounded-full bg-orange-100 text-orange-600 text-xs font-bold flex items-center justify-center flex-shrink-0 mt-0.5" aria-hidden>
                              {i + 1}
                            </span>
                            <span>{b}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    {/* Keywords */}
                    <div>
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-1.5">Keywords</p>
                      <div className="flex flex-wrap gap-1.5">
                        {generatedContent.keywords.map((k, i) => (
                          <span key={i} className="px-2.5 py-1 rounded-full bg-orange-500/10 text-orange-700 text-xs font-medium border border-orange-100">{k}</span>
                        ))}
                      </div>
                    </div>
                    {/* Description */}
                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Description</p>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => {
                              navigator.clipboard.writeText(generatedContent.htmlDescription);
                              toast({ title: "Copied", description: "HTML description copied to clipboard." });
                            }}
                            className="flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-all"
                            title="Copy HTML"
                          >
                            <Copy className="w-3 h-3" /> Copy
                          </button>
                          <div className="flex items-center bg-muted rounded-lg p-0.5">
                            <button
                              onClick={() => setDescViewMode("preview")}
                              className={cn(
                                "flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-all",
                                descViewMode === "preview" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-muted-foreground"
                              )}
                            >
                              <Eye className="w-3 h-3" /> Preview
                            </button>
                            <button
                              onClick={() => setDescViewMode("code")}
                              className={cn(
                                "flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium transition-all",
                                descViewMode === "code" ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-muted-foreground"
                              )}
                            >
                              <Code2 className="w-3 h-3" /> Code
                            </button>
                          </div>
                        </div>
                      </div>
                      {descViewMode === "preview" ? (
                        <div
                          className="amazon-listing-description prose prose-sm max-w-none text-foreground/90 border rounded-md p-4 bg-muted/20"
                          dangerouslySetInnerHTML={{ __html: descriptionPreviewHtml }}
                        />
                      ) : (
                        <pre className="text-xs text-slate-100 leading-relaxed border rounded-md p-3 bg-slate-900 overflow-x-auto whitespace-pre-wrap font-mono">{generatedContent.htmlDescription}</pre>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {mergeGraphicsAplusSteps && activeStep === 4 && (
            <div className="min-w-0">{scratchExplorerGraphicsStep}</div>
          )}

          {/* STEP 4: Graphics (legacy BYB wizard) ── */}
          {activeStep === 4 && !mergeGraphicsAplusSteps && (
            <div className="space-y-8">
              {!canEditGraphics && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  Your workspace role does not include permission to create graphics. Ask your workspace owner to enable
                  <strong> Build Your Brand </strong> or <strong> Create Graphics </strong> edit access.
                </div>
              )}
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-xl bg-orange-100 flex items-center justify-center">
                  <Wand2 className="w-6 h-6 text-orange-500" />
                </div>
                <div>
                  <h2 className="text-2xl font-bold text-foreground">Create Product Graphics</h2>
                  <p className="text-base text-muted-foreground mt-0.5">Choose the image types you want to generate</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {IMAGE_TYPES.map((type) => {
                  const isSelected = selectedImageTypes.includes(type.id);
                  return (
                    <button
                      key={type.id}
                      onClick={() => {
                        if (!selectedImageTypes.includes(type.id)) {
                          setSelectedImageTypes((prev) => [...prev, type.id]);
                        }
                        setGraphicsCustomizeTypeId(type.id);
                        if (currentAuditId) setIsDirty(true);
                      }}
                      className={cn(
                        "relative rounded-2xl border-2 p-5 text-left transition-all",
                        isSelected ? "border-orange-500 bg-orange-500/10 shadow-sm" : "border-border bg-card hover:border-border hover:shadow-sm"
                      )}
                    >
                      <span className="text-3xl leading-none block mb-3">{type.icon}</span>
                      <p className={cn("text-base font-semibold", isSelected ? "text-orange-900" : "text-foreground")}>
                        {type.label}
                      </p>
                      <p className="text-xs text-muted-foreground mt-1 leading-snug">{type.desc}</p>
                      {isSelected && (
                        <div className="absolute top-3 right-3 w-6 h-6 rounded-full bg-orange-500 flex items-center justify-center shadow-sm">
                          <Check className="w-3.5 h-3.5 text-white" />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {selectedImageTypes.length > 0 && (
                <div className="flex items-center gap-3">
                  <span className="px-4 py-1.5 rounded-full bg-orange-100 text-orange-600 font-semibold text-sm">
                    {selectedImageTypes.length} selected
                  </span>
                  <span className="text-base text-muted-foreground">~{selectedImageTypes.length * 30}s total</span>
                </div>
              )}

              {selectedImageTypes.length > 0 && (
                <SelectedGraphicsTypesSummary
                  imageTypes={IMAGE_TYPES}
                  selectedTypeIds={selectedImageTypes}
                  getConfig={getImageTypeConfig}
                  onEdit={setGraphicsCustomizeTypeId}
                  onRemove={(typeId) => {
                    setSelectedImageTypes((prev) => prev.filter((id) => id !== typeId));
                    if (graphicsCustomizeTypeId === typeId) setGraphicsCustomizeTypeId(null);
                    if (currentAuditId) setIsDirty(true);
                  }}
                />
              )}

              <ImageTypeCustomizeDialog
                open={graphicsCustomizeTypeId !== null}
                onOpenChange={(open) => { if (!open) setGraphicsCustomizeTypeId(null); }}
                type={IMAGE_TYPES.find((t) => t.id === graphicsCustomizeTypeId) ?? null}
                config={graphicsCustomizeTypeId ? getImageTypeConfig(graphicsCustomizeTypeId) : DEFAULT_IMAGE_TYPE_PROMPT_CONFIG}
                onConfigChange={(patch) => {
                  if (graphicsCustomizeTypeId) {
                    updateImageTypeConfig(graphicsCustomizeTypeId, patch);
                    if (currentAuditId) setIsDirty(true);
                  }
                }}
                productCategory={category}
              />

              {/* Generate Graphics button */}
              <Button
                size="lg"
                className="w-full h-14 rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white gap-2.5 shadow-lg shadow-orange-500/20 text-base font-semibold"
                disabled={isCreating || selectedImageTypes.length === 0 || graphicsStatus === "generating"}
                onClick={handleCreate}
              >
                {isCreating || graphicsStatus === "generating" ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Generating…
                  </>
                ) : (
                  <>
                    <Wand2 className="w-4 h-4" />
                    Generate {selectedImageTypes.length > 0 ? `${selectedImageTypes.length} Image${selectedImageTypes.length > 1 ? "s" : ""}` : "Graphics"}
                  </>
                )}
              </Button>

              {/* Inline progress */}
              {graphicsStatus === "generating" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-base">
                    <span className="text-muted-foreground font-medium">
                      Generating {graphicsProgress.total} image{graphicsProgress.total > 1 ? "s" : ""}…
                    </span>
                    <span className="text-orange-600 font-semibold">
                      {graphicsProgress.generated} / {graphicsProgress.total}
                    </span>
                  </div>
                  <div className="h-3 bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-orange-500 to-amber-500 rounded-full transition-all duration-500"
                      style={{ width: `${graphicsProgress.total > 0 ? (graphicsProgress.generated / graphicsProgress.total) * 100 : 0}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Generated images grid */}
              {generatedImages.length > 0 && (
                <div className="space-y-5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-semibold text-foreground">
                      Generated Images ({generatedImages.length})
                    </h3>
                    {graphicsStatus === "completed" && (
                      <span className="text-xs text-orange-600 font-medium flex items-center gap-1">
                        <Check className="w-4 h-4" /> Complete
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Hover or tap an image for actions. AI edits use {graphicsEditCreditCost} image credit{graphicsEditCreditCost === 1 ? "" : "s"} each.
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {generatedImages.map((img, i) => {
                      const recordKey = img.recordId ?? `${img.type}-${img.index}-${i}`;
                      const isEditing = img.recordId ? graphicsEditingIds.has(img.recordId) : false;
                      const typeLabel = resolveGraphicsRecordLabel(
                        { type: img.type, imageType: img.imageType },
                        IMAGE_TYPES,
                      );
                      return (
                        <div
                          key={`${recordKey}-${img.url}`}
                          className="relative aspect-square rounded-xl border border-border overflow-hidden hover:border-orange-300 hover:shadow-md transition-all group bg-card"
                        >
                          <img
                            src={img.url}
                            alt={`Generated ${typeLabel} ${img.index + 1}`}
                            className="w-full h-full object-cover"
                            loading="lazy"
                          />
                          {isEditing && (
                            <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center gap-2 z-10">
                              <Loader2 className="w-7 h-7 text-white animate-spin" />
                              <span className="text-xs text-white/90 font-medium">Applying edit…</span>
                            </div>
                          )}
                          <div className="absolute bottom-2 left-2 px-2 py-1 rounded-md bg-black/50 text-white text-[10px] font-medium uppercase tracking-wider">
                            {typeLabel}
                          </div>
                          {!isEditing && (
                            <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/0 opacity-0 transition-opacity group-hover:opacity-100 group-hover:bg-black/45 max-sm:opacity-100 max-sm:bg-black/35">
                              <button
                                type="button"
                                className="w-9 h-9 rounded-full bg-white/95 flex items-center justify-center shadow-lg hover:bg-white"
                                title="View full screen"
                                onClick={() => setLightboxImage(img.url)}
                              >
                                <Maximize2 className="w-4 h-4 text-slate-800" />
                              </button>
                              {canEditGraphics && (
                                <button
                                  type="button"
                                  className="w-9 h-9 rounded-full bg-white/95 flex items-center justify-center shadow-lg hover:bg-white"
                                  title={`Edit with AI (${graphicsEditCreditCost} credit)`}
                                  onClick={() => openGraphicsEdit(img)}
                                >
                                  <Wand2 className="w-4 h-4 text-slate-800" />
                                </button>
                              )}
                              <button
                                type="button"
                                className="w-9 h-9 rounded-full bg-white/95 flex items-center justify-center shadow-lg hover:bg-white"
                                title="Download"
                                onClick={() => handleDownloadGeneratedImage(img.url, `${typeLabel}-${img.index + 1}.png`)}
                              >
                                <Download className="w-4 h-4 text-slate-800" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* STEP 5: A+ Content (legacy BYB wizard) ── */}
          {activeStep === 5 && !mergeGraphicsAplusSteps && (
            <div className="space-y-8">
              <div className="flex items-center gap-4">
                <div className="w-12 h-12 rounded-xl bg-orange-100 flex items-center justify-center">
                  <Sparkles className="w-6 h-6 text-orange-500" />
                </div>
                <div>
                  <h2 className="text-2xl font-bold text-foreground">Create A+ Content</h2>
                  <p className="text-base text-muted-foreground mt-0.5">Choose the modules you want to generate. You can select multiple.</p>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  {(
                    [
                      { id: "standard" as const, label: "Standard A+" },
                      { id: "premium" as const, label: "Premium A+" },
                      { id: "brand_story" as const, label: "Brand Story" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      disabled={aplusStatus === "generating" || generateAplus.isPending}
                      onClick={() => {
                        setAplusTierTab(tab.id);
                        setSelectedAplusModules((prev) =>
                          prev.filter((id) => APLUS_MODULE_CARDS.find((m) => m.id === id)?.aplusTier === tab.id),
                        );
                        setAplusCustomizeModuleId(null);
                      }}
                      className={cn(
                        "rounded-full px-3 py-1.5 text-xs font-semibold border transition-colors",
                        aplusTierTab === tab.id
                          ? "bg-orange-500 text-white border-orange-500"
                          : "bg-white text-slate-600 border-slate-200 hover:border-orange-300",
                      )}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className={cn(
                "grid grid-cols-1 sm:grid-cols-2 gap-4",
                aplusTierTab === "brand_story" ? "lg:grid-cols-4" : "lg:grid-cols-3",
              )}>
                {visibleAplusModuleCards.map((module) => {
                  const isSelected = selectedAplusModules.includes(module.id);
                  const generated = aplusModules.find((m) => m.id === module.id);
                  const dim =
                    module.imageWidth && module.imageHeight
                      ? `${module.imageWidth}×${module.imageHeight}`
                      : null;
                  return (
                    <button
                      key={module.id}
                      type="button"
                      onClick={() => {
                        if (aplusStatus === "generating" || generateAplus.isPending) return;
                        if (!selectedAplusModules.includes(module.id)) {
                          setSelectedAplusModules((prev) => {
                            const sameTier = prev.filter(
                              (id) => APLUS_MODULE_CARDS.find((m) => m.id === id)?.aplusTier === module.aplusTier,
                            );
                            return [...sameTier, module.id];
                          });
                        }
                        setAplusCustomizeModuleId(module.id);
                        setIsDirty(true);
                      }}
                      disabled={aplusStatus === "generating" || generateAplus.isPending}
                      className={cn(
                        "relative rounded-2xl border-2 p-5 text-left transition-all",
                        isSelected
                          ? "border-orange-500 bg-orange-500/10 shadow-sm"
                          : "border-border bg-card hover:border-border hover:shadow-sm",
                        (aplusStatus === "generating" || generateAplus.isPending) && "opacity-60 cursor-not-allowed",
                      )}
                    >
                      <span className="text-3xl leading-none block mb-3">{module.icon}</span>
                      <p className={cn("text-base font-semibold", isSelected ? "text-orange-900" : "text-foreground")}>
                        {module.label}
                      </p>
                      <p className="text-xs text-muted-foreground mt-1 leading-snug">{module.desc}</p>
                      {dim && (
                        <p className="text-[11px] font-semibold text-orange-600 mt-2 tabular-nums">{dim} px</p>
                      )}
                      {isSelected && (
                        <div className="absolute top-3 right-3 w-6 h-6 rounded-full bg-orange-500 flex items-center justify-center shadow-sm">
                          <Check className="w-3.5 h-3.5 text-white" />
                        </div>
                      )}
                      {generated && !isSelected && (
                        <div className="absolute top-3 right-3 w-6 h-6 rounded-full bg-emerald-500 flex items-center justify-center shadow-sm" aria-label="Generated">
                          <Check className="w-3.5 h-3.5 text-white" />
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {selectedAplusModules.length > 0 && (
                <div className="flex items-center gap-3">
                  <span className="px-4 py-1.5 rounded-full bg-orange-100 text-orange-600 font-semibold text-sm">
                    {selectedAplusModules.length} selected
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {selectedAplusModules.length === allAplusModuleIds.length && allAplusModuleIds.length > 0
                      ? `All ${aplusTierTab.replace("_", " ")} modules will be generated`
                      : `${selectedAplusModules.length} module${selectedAplusModules.length > 1 ? "s" : ""} will be generated`}
                  </span>
                </div>
              )}

              {selectedAplusModules.length > 0 && (
                <SelectedGraphicsTypesSummary
                  imageTypes={visibleAplusModuleCards}
                  selectedTypeIds={selectedAplusModules}
                  getConfig={getAplusModuleConfig}
                  onEdit={setAplusCustomizeModuleId}
                  onRemove={(moduleId) => {
                    setSelectedAplusModules((prev) => prev.filter((id) => id !== moduleId));
                    if (aplusCustomizeModuleId === moduleId) setAplusCustomizeModuleId(null);
                    setIsDirty(true);
                  }}
                  instructionText="Selected modules — tap a row to customize prompt, references, and quality."
                  hideAspectRatio
                />
              )}

              <ImageTypeCustomizeDialog
                open={aplusCustomizeModuleId !== null}
                onOpenChange={(open) => { if (!open) setAplusCustomizeModuleId(null); }}
                type={APLUS_MODULE_CARDS.find((m) => m.id === aplusCustomizeModuleId) ?? null}
                config={aplusCustomizeModuleId ? getAplusModuleConfig(aplusCustomizeModuleId) : DEFAULT_IMAGE_TYPE_PROMPT_CONFIG}
                onConfigChange={(patch) => {
                  if (aplusCustomizeModuleId) {
                    updateAplusModuleConfig(aplusCustomizeModuleId, patch);
                  }
                }}
                hideAspectRatio
                productCategory={category}
                templateCategory="aplus"
              />

              <Button
                size="lg"
                className="w-full h-14 rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white gap-2.5 shadow-lg shadow-orange-500/20 text-base font-semibold"
                disabled={
                  isCreating
                  || generateAplus.isPending
                  || aplusStatus === "generating"
                  || !workflowUploadReady
                  || selectedAplusModules.length === 0
                  || !hasTeamAwareImageCredits(
                    isTeamMember,
                    memberCredits?.imageCredits,
                    accountImageCredits,
                    aplusImageCostPerModule * selectedAplusModules.length,
                  )
                }
                onClick={handleGenerateAplus}
              >
                {isCreating || generateAplus.isPending || aplusStatus === "generating" ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Generating A+ Content…
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    {selectedAplusModules.length > 0
                      ? `Generate ${selectedAplusModules.length} A+ Module${selectedAplusModules.length > 1 ? "s" : ""}`
                      : "Generate A+ Content"}
                  </>
                )}
              </Button>

              {aplusStatus === "generating" && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-base">
                    <span className="text-muted-foreground font-medium">
                      Generating {aplusProgress.total} A+ module image{aplusProgress.total > 1 ? "s" : ""}…
                    </span>
                    <span className="text-orange-600 font-semibold">
                      {aplusProgress.done} / {aplusProgress.total}
                    </span>
                  </div>
                  <div className="h-3 bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-orange-500 to-amber-500 rounded-full transition-all duration-500"
                      style={{ width: `${aplusProgress.total > 0 ? (aplusProgress.done / aplusProgress.total) * 100 : 0}%` }}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">This can take a few minutes. Keep this page open while images finish.</p>
                </div>
              )}

              {!workflowUploadReady && (
                <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
                  Enter a product name and category on the Upload step before generating A+ content.
                </p>
              )}

              {aplusModules.length > 0 && currentAuditId && (
                <AplusModuleGallery
                  auditId={currentAuditId}
                  modules={aplusModules}
                  onModulesUpdate={(updated) => {
                    setAplusModules(updated);
                    void queryClient.invalidateQueries({ queryKey: getGetAuditQueryKey(currentAuditId) });
                  }}
                  onLightbox={setLightboxImage}
                />
              )}
            </div>
          )}

          {/* STEP 6: Listing Preview ── */}
          {activeStep === 6 && currentAuditId && (
            <ProductListingPreview
              auditId={currentAuditId}
              audit={{
                imageUrls: undefined,
                imageRecords: auditData?.imageRecords
                  ?? (generatedImages.length > 0
                    ? generatedImages.map((img, index) => ({
                        id: img.recordId ?? `guest_${index}`,
                        type: img.type === "infographic" ? "infographic" : "lifestyle",
                        index: img.index ?? index,
                        style: "modern",
                        aspectRatio: "1:1",
                        currentUrl: img.url,
                        versions: [],
                      }))
                    : null),
                generatedImages: auditData?.generatedImages,
                generatedContent: listingPreviewGeneratedContent,
                brandName,
                category,
                productName,
              }}
              generatedContent={listingPreviewGeneratedContent}
              listingPreviewMarketplaces={mergeGraphicsAplusSteps ? listingPreviewMarketplaces : undefined}
              listingPreviewMarketplaceId={listingPreviewMarketplaceId}
              onListingPreviewMarketplaceChange={setListingPreviewMarketplaceId}
              productName={productName}
              brandName={brandName}
              category={category}
              productImageUrl={uploadedImages[0] ?? null}
              fallbackImageUrls={uploadedImages}
              sharePreviewLink={!isWalmartGuest}
              publicView={isWalmartGuest}
              generatedOnly
              referenceIntelligence={
                (auditData as { referenceResearch?: { intelligence?: ReferenceIntelligenceRow[] } } | undefined)
                  ?.referenceResearch?.intelligence ?? null
              }
              productDetails={
                (auditData as { referenceResearch?: { productDetails?: SellerProductDetail[] } } | undefined)
                  ?.referenceResearch?.productDetails
                ?? guestProductDetails
              }
            />
          )}

          {activeStep === 7 && currentAuditId && (
            <BuildBrandExportStep
              auditId={currentAuditId}
              guestToken={isWalmartGuest ? (walmartGuestToken ?? undefined) : undefined}
              onSaveProduct={isWalmartGuest ? undefined : handleSaveProductFromExport}
              isSaving={patchAudit.isPending}
              showSaveProduct={!isWalmartGuest}
            />
          )}

        </div>
      </div>

      {/* ── Bottom Bar ───────────────────────────────────────────────────── */}
      <div className="border-t border-border bg-card px-4 sm:px-5 py-3 sm:py-4 flex-shrink-0 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="w-full lg:max-w-6xl lg:mx-auto flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-3">
        <Button
          variant="outline"
          className="w-full sm:w-auto rounded-xl border-border text-muted-foreground hover:bg-muted gap-2 h-11"
          onClick={handleBack}
          disabled={isCreating}
        >
          <ArrowLeft className="w-4 h-4" />
          Back
        </Button>

        <div className="flex flex-col w-full sm:w-auto sm:items-end gap-2">
          {activeStep === 7 && productExplorerSaveBlocker && (
            <p className="text-xs text-amber-700 text-center sm:text-right">{productExplorerSaveBlocker}</p>
          )}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 sm:gap-3">
            {activeStep === 7 && (
              <Button
                className="w-full sm:w-auto rounded-xl bg-orange-500 hover:bg-orange-600 text-white gap-2 h-11"
                onClick={handleOpenProductExplorer}
                disabled={!canSaveToProductExplorer}
              >
                {patchAudit.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Package className="w-4 h-4" />
                )}
                Finish — Product Explorer
              </Button>
            )}

            {activeStep < 7 && (
            <Button
              className="w-full sm:w-auto rounded-xl bg-orange-500 hover:bg-orange-600 text-white gap-2 h-11"
              onClick={handleNextStep}
              disabled={
                isCreating
                || graphicsProjectLinking
                || (activeStep === 1 && selectedProduct === null)
              }
            >
              {graphicsProjectLinking ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Opening…
                </>
              ) : isCreating && activeStep === 2 ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Saving…
                </>
              ) : step1PrimaryOpensAudit ? (
                <>
                  <FileSearch className="w-4 h-4" />
                  Save to Audit
                </>
              ) : step1PrimaryOpensGraphics ? (
                <>
                  <Wand2 className="w-4 h-4" />
                  Create Graphics
                </>
              ) : step1PrimaryOpensProductExplorer ? (
                <>
                  <Package className="w-4 h-4" />
                  Save to Product Explorer
                </>
              ) : (
                <>
                  Save & Continue
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </Button>
          )}
          </div>
        </div>
        </div>
      </div>

      <Dialog
        open={!!graphicsEditTarget}
        onOpenChange={(open) => {
          if (!open && graphicsEditTarget?.recordId && graphicsEditingIds.has(graphicsEditTarget.recordId)) return;
          if (!open) {
            setGraphicsEditTarget(null);
            setGraphicsEditPrompt("");
            setGraphicsEditReferenceImages([]);
          }
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Wand2 className="h-4 w-4" />
              Edit image with AI
              <span className="text-xs font-normal text-muted-foreground ml-1">
                ({graphicsEditCreditCost} image credit{graphicsEditCreditCost === 1 ? "" : "s"} per edit)
              </span>
            </DialogTitle>
          </DialogHeader>
          {graphicsEditTarget && (
            <div className="space-y-4">
              <div className="rounded-lg border bg-muted/30 aspect-video max-h-48 overflow-hidden flex items-center justify-center">
                <img
                  src={graphicsEditTarget.url}
                  alt="Image to edit"
                  className="max-h-48 w-full object-contain"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">Edit instructions</label>
                <Textarea
                  value={graphicsEditPrompt}
                  onChange={(e) => setGraphicsEditPrompt(e.target.value)}
                  placeholder="e.g. Brighten the background, make callout text larger, add a subtle shadow under the product…"
                  rows={3}
                  className="resize-none"
                />
              </div>
              <ReferenceImageUploadField
                images={graphicsEditReferenceImages}
                onImagesChange={setGraphicsEditReferenceImages}
                label="Reference images (optional)"
                hint="Upload references to guide colors, layout, or style."
              />
              <div className="flex justify-end gap-2 pt-2 border-t">
                <Button
                  variant="outline"
                  onClick={() => {
                    setGraphicsEditTarget(null);
                    setGraphicsEditPrompt("");
                    setGraphicsEditReferenceImages([]);
                  }}
                  disabled={graphicsEditTarget.recordId ? graphicsEditingIds.has(graphicsEditTarget.recordId) : false}
                >
                  Cancel
                </Button>
                <Button
                  onClick={() => void submitGraphicsEdit()}
                  disabled={
                    !graphicsEditPrompt.trim()
                    || (graphicsEditTarget.recordId ? graphicsEditingIds.has(graphicsEditTarget.recordId) : false)
                  }
                  className="gap-2"
                >
                  {graphicsEditTarget.recordId && graphicsEditingIds.has(graphicsEditTarget.recordId) ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Wand2 className="h-4 w-4" />
                  )}
                  Apply edit ({graphicsEditCreditCost} credit{graphicsEditCreditCost === 1 ? "" : "s"})
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Lightbox modal */}
      {lightboxImage && createPortal(
        <div
          className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div className="relative max-w-[90vw] max-h-[90vh]">
            <img
              src={lightboxImage}
              alt="Full size"
              className="max-w-full max-h-[85vh] rounded-xl shadow-2xl object-contain"
              onClick={(e) => e.stopPropagation()}
            />
            <button
              className="absolute -top-3 -right-3 w-8 h-8 rounded-full bg-card text-foreground flex items-center justify-center shadow-lg hover:bg-muted transition-colors"
              onClick={() => setLightboxImage(null)}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>,
        document.body
      )}

    </div>
  );
}
