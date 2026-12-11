import { Suspense, useEffect, useRef, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { ClerkProvider, SignIn, AuthenticateWithRedirectCallback, Show, useAuth, useClerk, useUser } from "@clerk/react";
import { useWsNotifications } from "@/hooks/use-ws-notifications";
import { Switch, Route, useLocation, Router as WouterRouter, Redirect } from "wouter";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider } from "@/components/theme-provider";
import { BrandingHead } from "@/components/branding-head";
import { PreviewClerkEnvGate } from "@/components/preview-clerk-env-gate";
import { HomepageCmsProvider } from "@/components/homepage-cms-context";
import { AppVersionWatcher } from "@/components/app-version-watcher";
import { ErrorBoundary } from "@/components/error-boundary";
import { useBranding } from "@/hooks/use-branding";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useAdminPermissions } from "@/hooks/use-admin-permissions";
import { WorkspaceProvider } from "@/hooks/use-workspace";
import { WorkspacePermissionGate } from "@/components/workspace-permission-gate";
import { ManageAdsComingSoonGate } from "@/components/manage-ads-coming-soon-gate";
import { EcommGuruProductionNavGate } from "@/components/ecomm-guru-production-nav-gate";
import { AdminAccessDenied } from "@/components/admin-access-denied";
import { ApiTokenBridge, useApiAuthReady } from "@/components/api-token-bridge";
import { ApiFetchError, fetchJson } from "@/lib/api-fetch";
import { clerkAppearance } from "@/lib/clerk-appearance";
import {
  clerkFrontendHostFromPublishableKey,
  isSellerLensAppHostname,
  shouldUseSameOriginClerkProxy,
} from "@/lib/clerk-proxy-host";
import { buildClerkLocalization } from "@/lib/clerk-localization";
import {
  isSharedProjectDeepLink,
  pendingWorkspaceInviteRedirect,
  requiresOnboarding,
  type ProfileSummaryForGate,
} from "@/lib/onboarding-gate";
import { isCloudflareQuickPreviewHost } from "@/lib/cloudflare-preview";
import { normalizeAdminPath } from "@workspace/admin-permissions";
import { PublicNav } from "@/components/public-layout";
import {
  Layout,
  AdminLayout,
  LiveChatWidget,
  Landing,
  NotFound,
  SignUpPage,
  ResetPasswordPage,
  Features,
  Pricing,
  Contact,
  Help,
  Enterprise,
  About,
  Blog,
  BlogPost,
  Terms,
  Privacy,
  Tutorials,
  PublicListingPreviewPage,
  Dashboard,
  RecentProjectsPage,
  ProductsPage,
  ProductDetailPage,
  AuditNew,
  AuditImportFromLink,
  AuditDetail,
  CompetitorNew,
  AuditListings,
  AuditInDetail,
  GraphicsInDetail,
  AuditWorkflow,
  WalmartPage,
  Billing,
  Team,
  Profile,
  ProjectsPage,
  CreateProject,
  ProjectDetail,
  GeneratingPage,
  UrlGeneratorPage,
  ArchivePage,
  NotificationsPage,
  VideosPage,
  AdsPage,
  AdsCampaignsConsolePage,
  AdsCampaignManagerPage,
  AdsTargetsConsolePage,
  AdsSearchTermsConsolePage,
  AdsProductsConsolePage,
  AdsPlacementsConsolePage,
  AdsNegativeTargetsConsolePage,
  AdsWorkflowPage,
  SettingsPage,
  SupportTicketPage,
  WorkspacesPage,
  WorkspaceDetailPage,
  RolesPage,
  WorkspaceMembersPage,
  AcceptInvite,
  AcceptWorkspaceInvite,
  AcceptAdminInvite,
  Onboarding,
  CheckoutSuccess,
  CheckoutCancel,
  CheckoutCardSuccess,
  CheckoutPayPalSuccess,
  AdminDashboard,
  AdminCustomers,
  AdminCustomerDetail,
  AdminAudits,
  AdminPlans,
  AdminCredits,
  AdminCreditRules,
  AdminAnalytics,
  AdminBillingPayments,
  AdminBillingInvoices,
  AdminBillingRefunds,
  AdminBillingCoupons,
  AdminContentGenerated,
  AdminContentImages,
  AdminContentLogs,
  AdminBusinessAdvisorData,
  AdminBuildBrandLogs,
  AdminContentDownloads,
  AdminGraphicsLogs,
  AdminRoles,
  AdminAnnouncements,
  AdminNotifications,
  AdminTeamActivity,
  AdminArchivePage,
  AdminSettingsPlatform,
  AdminSettingsAI,
  AdminAiOverview,
  AdminAiSkills,
  AdminAiSkillEditor,
  AdminSettingsDefaultAgents,
  AdminSettingsAPI,
  AdminSettingsSecurity,
  AdminSettingsPaymentGateway,
  AdminSettingsEmail,
  AdminSettingsImagePromptTemplates,
  AdminMarketingHomepage,
  AdminMarketingPages,
  AdminMarketingBlog,
  AdminBlogEdit,
  AdminMarketingSeo,
  AdminMarketingTestimonials,
  AdminMarketingMedia,
  AdminMarketingForms,
  AdminSupportTickets,
  AdminMarketingNavigation,
  AdminFaqs,
  AdminMarketingHelpCenter,
  RevenueReport,
  CustomerReport,
  SubscriptionReport,
  SellerMateAiPage,
  BusinessAdvisorPage,
} from "@/routes/lazy-pages";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      retry: 1,
    },
  },
});

const AUTH_SCOPED_QUERY_KEYS = [
  ["is-admin"],
  ["user-profile"],
  ["user-profile-summary"],
  ["team-membership"],
  ["team-membership-credits"],
  ["dashboard"],
  ["notifications"],
] as const;

function AuthLoading() {
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-background">
      <Loader2 className="h-8 w-8 animate-spin text-orange-500" aria-label="Loading" />
    </div>
  );
}

function ProfileSummaryError({ onRetry }: { onRetry: () => void }) {
  const { signOut } = useClerk();
  const viteClerkHost = clerkFrontendHostFromPublishableKey(clerkPubKey);
  const { data: apiHealth, isFetched: healthFetched } = useQuery({
    queryKey: ["api-healthz"],
    queryFn: () =>
      fetch(`${basePath}/api/healthz`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    staleTime: 15_000,
    refetchOnMount: "always",
  });
  const clerkKeyMismatch = apiHealth?.clerkKeyPair === "mismatch";
  const clerkSecretInvalid =
    apiHealth?.clerkProxySecret === "invalid" || apiHealth?.clerkProxySecret === "missing";
  const clerkPlaceholderSecret = apiHealth?.clerkSecretLooksLikePlaceholder === true;
  const clerkSecretOk = apiHealth?.clerkProxySecret === "ok";
  const clerkMisconfigured = !isNativeAuthProvider
    && (
      clerkKeyMismatch
      || clerkSecretInvalid
      || clerkPlaceholderSecret
      || (healthFetched && apiHealth != null && !clerkSecretOk && apiHealth.clerkProxySecret !== "skipped")
    );
  const clerkInstanceHost =
    (apiHealth?.clerkPublishableHost as string | undefined) || viteClerkHost || undefined;
  const apiStale = apiHealth?.staleProcess === true;
  const onCloudPreview = isCloudflareQuickPreviewHost();

  return (
    <div className="flex min-h-[100dvh] items-center justify-center p-6">
      <div className="max-w-md space-y-3 text-center">
        <p className="text-lg font-semibold text-slate-900">Cannot load your account</p>
        <p className="text-sm text-slate-500">
          We could not verify your profile from the API. The server may be offline or the preview tunnel lost its
          connection to the backend.
        </p>
        {clerkMisconfigured && (
          <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-left">
            {clerkKeyMismatch ? (
              <>
                <span className="font-medium">CLERK_SECRET_KEY</span> and{" "}
                <span className="font-medium">VITE_CLERK_PUBLISHABLE_KEY</span> are from different Clerk apps (session JWT
                cannot be verified — <span className="font-mono text-xs">jwk-kid-mismatch</span>). In Cursor Cloud →
                Environment, set both keys from the <span className="font-medium">same</span> Clerk instance (API Keys
                page), then run <span className="font-mono text-xs">bash scripts/dev-stack.sh</span> and sign in again.
              </>
            ) : (
              <>
                This preview environment&apos;s <span className="font-medium">CLERK_SECRET_KEY</span> is missing or
                invalid
                {clerkInstanceHost ? (
                  <>
                    {" "}
                    (frontend uses Clerk instance{" "}
                    <span className="font-mono text-xs">{clerkInstanceHost}</span>)
                  </>
                ) : null}
                . In Cursor Cloud → Environment, set{" "}
                <span className="font-medium">CLERK_SECRET_KEY</span> to the{" "}
                <span className="font-medium">Secret key</span> from that same Clerk app&apos;s API Keys page, and set{" "}
                <span className="font-medium">CLERK_PUBLISHABLE_KEY</span> to match{" "}
                <span className="font-medium">VITE_CLERK_PUBLISHABLE_KEY</span>
                {clerkPlaceholderSecret ? (
                  <>
                    {" "}
                    (replace the documentation placeholder <span className="font-mono text-xs">sk_test_0123456…</span>)
                  </>
                ) : null}
                . Start a <span className="font-medium">new</span> Cloud Agent run (or run{" "}
                <span className="font-mono text-xs">bash scripts/dev-stack.sh</span>), then sign in again.
              </>
            )}
          </p>
        )}
        {!healthFetched && (
          <p className="text-sm text-slate-600">Checking API configuration…</p>
        )}
        {apiStale && (
          <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-left">
            The API server is running an older build. In the Cloud Agent VM run{" "}
            <span className="font-mono text-xs">bash scripts/dev-stack.sh</span>, then reload this page.
          </p>
        )}
        {healthFetched && clerkMisconfigured && !clerkKeyMismatch && (
          <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-left">
            Signing out and back in will <span className="font-medium">not</span> fix this until the server secret is
            updated.
          </p>
        )}
        {healthFetched && clerkSecretOk && !apiStale && (
          <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 text-left">
            {onCloudPreview ? (
              <>
                On Cloudflare preview links, sign out and sign in again on the <span className="font-medium">same</span>{" "}
                hostname you use in the browser.
              </>
            ) : (
              <>Sign out and sign in again to refresh your session.</>
            )}{" "}
            <span className="font-medium">Public listing preview links</span> (
            <span className="font-mono text-xs">/listing-preview/…?token=…</span>) work without an account.
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            className="text-sm font-medium text-orange-600 hover:text-orange-700"
            onClick={() => void onRetry()}
          >
            Try again
          </button>
          <button
            type="button"
            className="text-sm font-medium text-orange-600 hover:text-orange-700"
            onClick={() => window.location.reload()}
          >
            Reload page
          </button>
          <button
            type="button"
            className="text-sm font-medium text-slate-700 hover:text-slate-900 underline underline-offset-2"
            onClick={() => void signOut({ redirectUrl: `${basePath}/sign-in` })}
          >
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}

const isNativeAuthProvider = import.meta.env.VITE_AUTH_PROVIDER === "native";
const clerkPubKey = (import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined) ?? "";
const clerkProxyUrlFromEnv = import.meta.env.VITE_CLERK_PROXY_URL as string | undefined;
const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function sameOriginClerkProxyPath(): string {
  const proxyPath = `${basePath}/api/__clerk`.replace(/\/+/g, "/");
  return proxyPath.startsWith("/") ? proxyPath : `/${proxyPath}`;
}

function resolveClerkProxyUrl(): string | undefined {
  if (typeof window !== "undefined" && isSellerLensAppHostname(window.location.hostname)) {
    return undefined;
  }

  const envProxy = clerkProxyUrlFromEnv?.trim();
  if (envProxy) {
    if (envProxy.includes("sellerlens.io")) return undefined;
    return envProxy;
  }

  if (typeof window === "undefined") return undefined;

  const host = window.location.hostname;
  if (shouldUseSameOriginClerkProxy(host, clerkPubKey)) {
    const path = sameOriginClerkProxyPath();
    // Clerk accepts relative paths, but absolute same-origin URLs are more reliable on quick tunnels.
    return `${window.location.origin}${path}`;
  }

  return undefined;
}

const adminUserIdsEnv = (import.meta.env.VITE_ADMIN_USER_IDS as string | undefined ?? "")
  .split(",").map((s) => s.trim()).filter(Boolean);

function stripBase(path: string): string {
  return basePath && path.startsWith(basePath)
    ? path.slice(basePath.length) || "/"
    : path;
}

if (!isNativeAuthProvider && !clerkPubKey) {
  throw new Error("Missing VITE_CLERK_PUBLISHABLE_KEY");
}


function OnboardingSignUpRedirect() {
  const params = new URLSearchParams(window.location.search);
  const redirectParam = params.get("redirect_url");
  if (redirectParam) {
    return <Redirect to={`/sign-up?redirect_url=${encodeURIComponent(redirectParam)}`} />;
  }
  return <Redirect to="/sign-up" />;
}

function SignInPage() {
  const { isLoaded: clerkLoaded } = useAuth();
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const onPreview = isCloudflareQuickPreviewHost() && !isNativeAuthProvider;

  useEffect(() => {
    if (isNativeAuthProvider || clerkLoaded) {
      setLoadTimedOut(false);
      return;
    }
    const t = window.setTimeout(() => setLoadTimedOut(true), 12_000);
    return () => window.clearTimeout(t);
  }, [clerkLoaded]);

  const params = new URLSearchParams(window.location.search);
  const redirectParam = params.get("redirect_url");
  const email = params.get("email") ?? undefined;
  // Default to `/` so HomeRedirect can send platform admins to /admin/dashboard
  // instead of the empty customer workspace shell.
  const redirectUrl = redirectParam?.startsWith("/")
    ? `${basePath}${redirectParam}`
    : `${basePath}/`;
  const signUpUrl = redirectParam
    ? `${basePath}/sign-up?redirect_url=${encodeURIComponent(redirectParam)}${email ? `&email=${encodeURIComponent(email)}` : ""}`
    : `${basePath}/sign-up`;

  const resetSuccess = params.get("reset") === "success";

  const productionSignInHref = useMemo(() => {
    const qs = new URLSearchParams();
    if (redirectParam?.startsWith("/")) {
      qs.set(
        "redirect_url",
        `${window.location.origin}${basePath}${redirectParam}`,
      );
    }
    if (email) qs.set("email", email);
    const q = qs.toString();
    return q ? `https://sellerlens.io/sign-in?${q}` : "https://sellerlens.io/sign-in";
  }, [redirectParam, email]);

  const showClerkSpinner = !isNativeAuthProvider && !clerkLoaded && !loadTimedOut;

  const signIn = (
    <SignIn
      routing="path"
      path={`${basePath}/sign-in`}
      signUpUrl={signUpUrl}
      fallbackRedirectUrl={redirectUrl}
      forceRedirectUrl={redirectUrl}
      initialValues={email ? { emailAddress: email } : undefined}
    />
  );

  return (
    <div className="flex min-h-[100dvh] flex-col items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50 px-4 py-10">
      {resetSuccess && (
        <p className="mb-4 w-full max-w-[440px] rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-center text-sm text-green-800">
          Password updated. Sign in with your new password.
        </p>
      )}
      {onPreview && (
        <p className="mb-4 max-w-[440px] text-center text-xs text-slate-500">
          Preview sign-in uses Clerk through this hostname. If the form stays blank,{" "}
          <a href={productionSignInHref} className="font-medium text-orange-600 hover:underline">
            sign in on sellerlens.io
          </a>{" "}
          instead.
        </p>
      )}
      {loadTimedOut && !clerkLoaded && (
        <div className="mb-4 w-full max-w-[440px] rounded-xl border border-amber-200 bg-amber-50 px-4 py-4 text-sm text-amber-950 space-y-3">
          <p className="font-semibold">Sign-in is still loading on this preview link</p>
          <p className="text-amber-900/90">
            Try a hard refresh (Ctrl+Shift+R), disable ad blockers for this hostname, or use production sign-in
            (sessions do not carry over — sign in again on the preview after creating an account).
          </p>
          <a
            href={productionSignInHref}
            className="inline-flex rounded-lg bg-orange-600 px-3 py-2 text-xs font-semibold text-white hover:bg-orange-700"
          >
            Open sign-in on sellerlens.io
          </a>
        </div>
      )}
      <div className="relative w-full max-w-[440px]">
        {showClerkSpinner && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 rounded-xl bg-gradient-to-br from-slate-50/95 to-blue-50/95">
            <Loader2 className="h-8 w-8 animate-spin text-orange-500" aria-hidden />
            <p className="text-sm text-slate-600">Loading sign-in…</p>
          </div>
        )}
        {signIn}
      </div>
    </div>
  );
}


function ClerkQueryClientCacheInvalidator() {
  const { addListener } = useClerk();
  const qc = useQueryClient();
  const prevUserIdRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const unsubscribe = addListener(({ user }) => {
      const userId = user?.id ?? null;
      if (prevUserIdRef.current !== undefined && prevUserIdRef.current !== userId) {
        for (const queryKey of AUTH_SCOPED_QUERY_KEYS) {
          void qc.removeQueries({ queryKey: [...queryKey] });
        }
      }
      prevUserIdRef.current = userId;
    });
    return unsubscribe;
  }, [addListener, qc]);

  return null;
}

function useOnboardingSummary() {
  const { user, isLoaded } = useUser();
  const apiAuthReady = useApiAuthReady();

  return useQuery({
    queryKey: ["user-profile-summary"],
    queryFn: () =>
      fetchJson<ProfileSummaryForGate>(`${basePath}/api/profile/summary`),
    enabled: isLoaded && !!user && apiAuthReady,
    staleTime: 60_000,
    retry: (failureCount, error) => {
      // Quick tunnels: Clerk token + API session can lag right after sign-in — do not sign out; retry longer.
      const onPreview = isCloudflareQuickPreviewHost();
      if (error instanceof ApiFetchError && error.status === 401) {
        return failureCount < (onPreview ? 8 : 3);
      }
      if (
        error instanceof ApiFetchError
        && (error.status === 502 || error.status === 503 || error.status === 504)
      ) {
        return failureCount < (onPreview ? 12 : 4);
      }
      if (error instanceof Error && /session could not be verified/i.test(error.message)) {
        return failureCount < (onPreview ? 8 : 5);
      }
      if (
        error instanceof TypeError
        || (error instanceof Error && /failed to fetch|network|load failed|context canceled/i.test(error.message))
      ) {
        return failureCount < (onPreview ? 12 : 4);
      }
      return failureCount < 3;
    },
    retryDelay: (attempt) => {
      const base = isCloudflareQuickPreviewHost() ? 750 : 500;
      return Math.min(base * 2 ** attempt, 8000);
    },
    refetchOnWindowFocus: false,
  });
}

function HomeRedirect() {
  const { user, isLoaded } = useUser();
  const envAdmin = adminUserIdsEnv.includes(user?.id ?? "");
  const { isAdmin, isLoaded: adminLoaded } = useIsAdmin();
  const { defaultRoute, isLoaded: permLoaded } = useAdminPermissions();
  const {
    data: summary,
    isFetched: summaryFetched,
    isFetching: summaryFetching,
    isError: summaryError,
    refetch: refetchSummary,
  } = useOnboardingSummary();
  if (!isLoaded) return <Landing />;
  if (!user) return <Landing />;
  if (envAdmin && !adminLoaded) return <AuthLoading />;
  if ((envAdmin || (adminLoaded && isAdmin)) && !permLoaded) return <AuthLoading />;
  if (envAdmin || (adminLoaded && isAdmin)) return <Redirect to={defaultRoute} />;
  if (!summaryFetched || (summaryFetching && !summary)) return <AuthLoading />;
  if (summaryError || !summary) {
    // Match ProtectedRoute: on quick tunnel, enter the app and surface auth issues in-layout.
    if (isCloudflareQuickPreviewHost()) {
      return <Redirect to="/dashboard" />;
    }
    return <ProfileSummaryError onRetry={() => void refetchSummary()} />;
  }
  const inviteRedirect = pendingWorkspaceInviteRedirect(summary);
  if (inviteRedirect) return <Redirect to={inviteRedirect} />;
  if (requiresOnboarding(summary)) return <Redirect to="/onboarding" />;
  return <Redirect to="/dashboard" />;
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  const { user, isLoaded } = useUser();
  const envAdmin = adminUserIdsEnv.includes(user?.id ?? "");
  const { isAdmin, isLoaded: adminLoaded } = useIsAdmin();
  const {
    data: summary,
    isFetched: summaryFetched,
    isError: summaryError,
    refetch: refetchSummary,
  } = useOnboardingSummary();
  if (!isLoaded) return <AuthLoading />;
  const isAdminUser = envAdmin || (adminLoaded && isAdmin);
  if (user && envAdmin && !adminLoaded) return <AuthLoading />;
  if (user && !isAdminUser && !summaryFetched) return <AuthLoading />;
  if (user && !isAdminUser && (summaryError || !summary) && !isCloudflareQuickPreviewHost()) {
    return <ProfileSummaryError onRetry={() => void refetchSummary()} />;
  }
  const fullSearch = typeof window !== "undefined" ? window.location.search : "";
  const inviteRedirect = summary ? pendingWorkspaceInviteRedirect(summary) : null;
  if (user && !isAdminUser && inviteRedirect) return <Redirect to={inviteRedirect} />;
  if (
    user
    && !isAdminUser
    && summary
    && requiresOnboarding(summary)
    && !isSharedProjectDeepLink(location, fullSearch)
  ) {
    return <Redirect to="/onboarding" />;
  }
  // Customer SaaS routes always use the customer shell (workspace switcher, sidebar).
  // Platform admins reach /admin/* via AdminRoute with AdminLayout.
  const fullDestination = `${location}${fullSearch}`;
  const encodedDestination = encodeURIComponent(fullDestination);

  return (
    <>
      <Show when="signed-in">
        <Layout>{children}</Layout>
      </Show>
      <Show when="signed-out">
        <Redirect to={`/sign-in?redirect_url=${encodedDestination}`} />
      </Show>
    </>
  );
}

function ProfilePageRoute() {
  const { isAdmin, isLoaded } = useIsAdmin();
  if (!isLoaded) return <AuthLoading />;
  if (isAdmin) return <Redirect to="/admin/profile" />;
  return (
    <WorkspaceProtectedRoute>
      <Profile />
    </WorkspaceProtectedRoute>
  );
}

/** Customer /dashboard — platform admins skip the empty workspace shell and open Admin. */
function CustomerDashboardRoute() {
  const { user, isLoaded } = useUser();
  const envAdmin = adminUserIdsEnv.includes(user?.id ?? "");
  const { isAdmin, isLoaded: adminLoaded } = useIsAdmin();
  const { defaultRoute, isLoaded: permLoaded } = useAdminPermissions();

  if (!isLoaded) return <AuthLoading />;
  if (user && envAdmin && !adminLoaded) return <AuthLoading />;
  if (user && (envAdmin || (adminLoaded && isAdmin)) && !permLoaded) return <AuthLoading />;
  if (user && (envAdmin || (adminLoaded && isAdmin))) {
    return <Redirect to={defaultRoute || "/admin/dashboard"} />;
  }

  return (
    <ProtectedRoute>
      <Dashboard />
    </ProtectedRoute>
  );
}

function WorkspaceProtectedRoute({
  requireCreate,
  children,
}: {
  requireCreate?: boolean;
  children: React.ReactNode;
}) {
  const [location] = useLocation();
  return (
    <ProtectedRoute>
      <WorkspacePermissionGate path={location} requireCreate={requireCreate}>
        {children}
      </WorkspacePermissionGate>
    </ProtectedRoute>
  );
}

function AdminRoute({ children }: { children: React.ReactNode }) {
  const [location] = useLocation();
  const { user, isLoaded } = useUser();
  const { isAdmin, isLoaded: adminLoaded, isError, refetch } = useIsAdmin();
  const { canAccessRoute, isLoaded: permLoaded, defaultRoute } = useAdminPermissions();
  if (!isLoaded || !adminLoaded || !permLoaded) return <AuthLoading />;
  if (!user) {
    const returnTo = encodeURIComponent(location || "/admin/dashboard");
    return <Redirect to={`/sign-in?redirect_url=${returnTo}`} />;
  }
  if (isError) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-6">
        <div className="max-w-md text-center space-y-3">
          <p className="text-lg font-semibold text-slate-900">Cannot reach admin API</p>
          <p className="text-sm text-slate-500">
            The API server may be offline or the preview tunnel lost its connection to the backend.
            If you are using a Cloudflare preview link, restart the dev stack so the tunnel routes through the API proxy.
          </p>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              className="text-sm font-medium text-orange-600 hover:text-orange-700"
              onClick={() => void refetch()}
            >
              Try again
            </button>
            <button
              type="button"
              className="text-sm font-medium text-orange-600 hover:text-orange-700"
              onClick={() => window.location.reload()}
            >
              Reload page
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (!isAdmin) {
    const email = user.emailAddresses?.[0]?.emailAddress ?? "your account";
    return (
      <div className="min-h-[60vh] flex items-center justify-center p-6">
        <div className="max-w-md text-center space-y-4">
          <p className="text-lg font-semibold text-slate-900">No admin access</p>
          <p className="text-sm text-slate-500">
            You&apos;re signed in as <span className="font-medium text-slate-700">{email}</span>, but this account
            doesn&apos;t have an admin role yet. Ask a super admin to assign you in Admin → Roles.
          </p>
          <a href={`${basePath}/dashboard`} className="text-sm font-medium text-orange-600 hover:text-orange-700">
            Go to dashboard
          </a>
        </div>
      </div>
    );
  }
  if (!canAccessRoute(location)) {
    const current = normalizeAdminPath(location);
    const fallback = normalizeAdminPath(defaultRoute);
    if (fallback !== current) {
      return <Redirect to={defaultRoute} />;
    }
    return (
      <ErrorBoundary title="Admin page failed to load">
        <AdminLayout>
          <AdminAccessDenied defaultRoute={defaultRoute} />
        </AdminLayout>
      </ErrorBoundary>
    );
  }
  return (
    <ErrorBoundary title="Admin page failed to load">
      <AdminLayout>{children}</AdminLayout>
    </ErrorBoundary>
  );
}

function AdminHomeRedirect() {
  const { user, isLoaded } = useUser();
  const { isAdmin, isLoaded: adminLoaded } = useIsAdmin();
  const { defaultRoute, isLoaded: permLoaded } = useAdminPermissions();
  if (!isLoaded || !adminLoaded || !permLoaded) return <AuthLoading />;
  if (!user) return <Redirect to="/sign-in?redirect_url=%2Fadmin" />;
  if (!isAdmin) return <Redirect to="/dashboard" />;
  return <Redirect to={defaultRoute} />;
}

/** Signed-out shell for the public /walmart Create Listing flow. */
function WalmartPublicShell() {
  return (
    <div className="min-h-[100dvh] flex flex-col bg-background">
      <PublicNav />
      <div className="flex-1 min-h-0 overflow-hidden">
        <WalmartPage />
      </div>
    </div>
  );
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={HomeRedirect} />
      <Route path="/sign-in/*?" component={SignInPage} />
      <Route path="/sign-up/*?" component={SignUpPage} />
      <Route path="/reset-password">
        {isNativeAuthProvider ? (
          <Suspense fallback={<AuthLoading />}>
            <ResetPasswordPage />
          </Suspense>
        ) : (
          <Redirect to="/sign-in" />
        )}
      </Route>
      <Route path="/sso-callback">
        <div className="flex min-h-[100dvh] items-center justify-center">
          <AuthenticateWithRedirectCallback />
        </div>
      </Route>

      {/* Admin routes */}
      <Route path="/admin">
        <AdminHomeRedirect />
      </Route>
      <Route path="/admin/dashboard">
        <AdminRoute><AdminDashboard /></AdminRoute>
      </Route>
      <Route path="/admin/customers">
        <AdminRoute><AdminCustomers /></AdminRoute>
      </Route>
      <Route path="/admin/customers/:userId">
        {params => <AdminRoute><AdminCustomerDetail userId={params.userId} /></AdminRoute>}
      </Route>
      <Route path="/admin/audits">
        <AdminRoute><AdminAudits /></AdminRoute>
      </Route>
      <Route path="/admin/plans">
        <AdminRoute><AdminPlans /></AdminRoute>
      </Route>
      <Route path="/admin/credits">
        <AdminRoute><AdminCredits /></AdminRoute>
      </Route>
      <Route path="/admin/credit-rules">
        <AdminRoute><AdminCreditRules /></AdminRoute>
      </Route>
      <Route path="/admin/analytics">
        <AdminRoute><AdminAnalytics /></AdminRoute>
      </Route>
      <Route path="/admin/billing/payments">
        <AdminRoute><AdminBillingPayments /></AdminRoute>
      </Route>
      <Route path="/admin/billing/invoices">
        <AdminRoute><AdminBillingInvoices /></AdminRoute>
      </Route>
      <Route path="/admin/billing/refunds">
        <AdminRoute><AdminBillingRefunds /></AdminRoute>
      </Route>
      <Route path="/admin/billing/coupons">
        <AdminRoute><AdminBillingCoupons /></AdminRoute>
      </Route>
      <Route path="/admin/content/generated">
        <AdminRoute><AdminContentGenerated /></AdminRoute>
      </Route>
      <Route path="/admin/content/images">
        <AdminRoute><AdminContentImages /></AdminRoute>
      </Route>
      <Route path="/admin/content/logs">
        <AdminRoute><AdminContentLogs /></AdminRoute>
      </Route>
      <Route path="/admin/content/business-advisor">
        <AdminRoute><AdminBusinessAdvisorData /></AdminRoute>
      </Route>
      <Route path="/admin/content/downloads">
        <AdminRoute><AdminContentDownloads /></AdminRoute>
      </Route>
      <Route path="/admin/content/graphics-logs">
        <AdminRoute><AdminGraphicsLogs /></AdminRoute>
      </Route>
      <Route path="/admin/content/build-brand-logs">
        <AdminRoute><AdminBuildBrandLogs /></AdminRoute>
      </Route>
      <Route path="/admin/roles">
        <AdminRoute><AdminRoles /></AdminRoute>
      </Route>
      <Route path="/admin/announcements">
        <AdminRoute><AdminAnnouncements /></AdminRoute>
      </Route>
      <Route path="/admin/notifications">
        <AdminRoute><AdminNotifications /></AdminRoute>
      </Route>
      <Route path="/admin/archive">
        <AdminRoute><AdminArchivePage /></AdminRoute>
      </Route>
      <Route path="/admin/team-activity">
        <AdminRoute><AdminTeamActivity /></AdminRoute>
      </Route>
      <Route path="/admin/profile">
        <AdminRoute><Profile /></AdminRoute>
      </Route>
      <Route path="/admin/settings/platform">
        <AdminRoute><AdminSettingsPlatform /></AdminRoute>
      </Route>
      <Route path="/admin/settings/ai">
        <AdminRoute><AdminSettingsAI /></AdminRoute>
      </Route>
      <Route path="/admin/settings/ai/providers">
        <Redirect to="/admin/settings/ai" />
      </Route>
      <Route path="/admin/settings/ai/overview">
        <AdminRoute><AdminAiOverview /></AdminRoute>
      </Route>
      <Route path="/admin/settings/ai/skills/new">
        <AdminRoute><AdminAiSkillEditor /></AdminRoute>
      </Route>
      <Route path="/admin/settings/ai/skills/:skillId">
        <AdminRoute><AdminAiSkillEditor /></AdminRoute>
      </Route>
      <Route path="/admin/settings/ai/skills">
        <AdminRoute><AdminAiSkills /></AdminRoute>
      </Route>
      <Route path="/admin/settings/default-agents">
        <AdminRoute><AdminSettingsDefaultAgents /></AdminRoute>
      </Route>
      <Route path="/admin/settings/api">
        <AdminRoute><AdminSettingsAPI /></AdminRoute>
      </Route>
      <Route path="/admin/settings/security">
        <AdminRoute><AdminSettingsSecurity /></AdminRoute>
      </Route>
      <Route path="/admin/settings/payment-gateway">
        <AdminRoute><AdminSettingsPaymentGateway /></AdminRoute>
      </Route>
      <Route path="/admin/settings/email">
        <AdminRoute><AdminSettingsEmail /></AdminRoute>
      </Route>
      <Route path="/admin/settings/image-prompt-templates">
        <Redirect to="/admin/settings/ai/skills" />
      </Route>
      <Route path="/admin/settings/content-marketplaces">
        <Redirect to="/admin/settings/ai/skills" />
      </Route>

      {/* Marketing */}
      <Route path="/admin/marketing/homepage">
        <AdminRoute><AdminMarketingHomepage /></AdminRoute>
      </Route>
      <Route path="/admin/marketing/pages">
        <AdminRoute><AdminMarketingPages /></AdminRoute>
      </Route>
      <Route path="/admin/marketing/blog/new">
        <AdminRoute><AdminBlogEdit postId="new" /></AdminRoute>
      </Route>
      <Route path="/admin/marketing/blog/:id">
        {params => <AdminRoute><AdminBlogEdit postId={params.id} /></AdminRoute>}
      </Route>
      <Route path="/admin/marketing/blog">
        <AdminRoute><AdminMarketingBlog /></AdminRoute>
      </Route>
      <Route path="/admin/marketing/seo">
        <AdminRoute><AdminMarketingSeo /></AdminRoute>
      </Route>
      <Route path="/admin/marketing/testimonials">
        <AdminRoute><AdminMarketingTestimonials /></AdminRoute>
      </Route>
      <Route path="/admin/marketing/media">
        <AdminRoute><AdminMarketingMedia /></AdminRoute>
      </Route>
      <Route path="/admin/help/support-tickets">
        <AdminRoute><AdminSupportTickets /></AdminRoute>
      </Route>
      <Route path="/admin/marketing/forms">
        <AdminRoute><AdminMarketingForms /></AdminRoute>
      </Route>
      <Route path="/admin/marketing/navigation">
        <AdminRoute><AdminMarketingNavigation /></AdminRoute>
      </Route>
      <Route path="/admin/marketing/faqs">
        <AdminRoute><AdminFaqs /></AdminRoute>
      </Route>
      <Route path="/admin/marketing/help-center">
        <AdminRoute><AdminMarketingHelpCenter /></AdminRoute>
      </Route>
      <Route path="/admin/reports/revenue">
        <AdminRoute><RevenueReport /></AdminRoute>
      </Route>
      <Route path="/admin/reports/customers">
        <AdminRoute><CustomerReport /></AdminRoute>
      </Route>
      <Route path="/admin/reports/subscriptions">
        <AdminRoute><SubscriptionReport /></AdminRoute>
      </Route>

      {/* Public pages */}
      <Route path="/features" component={Features} />
      <Route path="/pricing" component={Pricing} />
      <Route path="/contact" component={Contact} />
      <Route path="/help" component={Help} />
      <Route path="/enterprise" component={Enterprise} />
      <Route path="/about" component={About} />
      <Route path="/blog/:slug">
        {params => <BlogPost slug={params.slug} />}
      </Route>
      <Route path="/blog" component={Blog} />
      <Route path="/terms" component={Terms} />
      <Route path="/privacy" component={Privacy} />
      <Route path="/tutorials" component={Tutorials} />
      <Route path="/listing-preview/:auditId">
        {(params) => (
          <PublicListingPreviewPage auditId={parseInt(params.auditId, 10)} />
        )}
      </Route>

      {/* Accept invite — full-page, works signed in or out */}
      <Route path="/accept-invite">
        <AcceptInvite />
      </Route>
      <Route path="/accept-workspace-invite">
        <AcceptWorkspaceInvite />
      </Route>
      <Route path="/accept-admin-invite">
        <AcceptAdminInvite />
      </Route>

      {/* Onboarding — full-page, no Layout wrapper */}
      <Route path="/onboarding">
        <Show when="signed-in">
          <Onboarding />
        </Show>
        <Show when="signed-out">
          <OnboardingSignUpRedirect />
        </Show>
      </Route>

      {/* Stripe checkout result pages — full-page, no Layout wrapper */}
      <Route path="/checkout/success">
        <Show when="signed-in">
          <CheckoutSuccess />
        </Show>
        <Show when="signed-out">
          <Redirect to="/sign-in" />
        </Show>
      </Route>
      <Route path="/checkout/cancel">
        <Show when="signed-in">
          <CheckoutCancel />
        </Show>
        <Show when="signed-out">
          <Redirect to="/sign-in" />
        </Show>
      </Route>
      <Route path="/checkout/card-success">
        <Show when="signed-in">
          <CheckoutCardSuccess />
        </Show>
        <Show when="signed-out">
          <Redirect to="/sign-in" />
        </Show>
      </Route>
      <Route path="/checkout/paypal-success">
        <Show when="signed-in">
          <CheckoutPayPalSuccess />
        </Show>
        <Show when="signed-out">
          <Redirect to="/sign-in" />
        </Show>
      </Route>

      {/* Protected customer pages */}
      <Route path="/billing">
        <WorkspaceProtectedRoute><Billing /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/team">
        <WorkspaceProtectedRoute><Team /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/roles">
        <ProtectedRoute><RolesPage /></ProtectedRoute>
      </Route>
      <Route path="/workspaces">
        <WorkspaceProtectedRoute><WorkspacesPage /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/workspaces/:id/members">
        {params => <WorkspaceProtectedRoute><WorkspaceMembersPage /></WorkspaceProtectedRoute>}
      </Route>
      <Route path="/workspaces/:id/roles">
        <Redirect to="/roles" />
      </Route>
      <Route path="/workspaces/:id">
        {params => <WorkspaceProtectedRoute><WorkspaceDetailPage /></WorkspaceProtectedRoute>}
      </Route>
      <Route path="/profile">
        <ProfilePageRoute />
      </Route>
      <Route path="/dashboard">
        <CustomerDashboardRoute />
      </Route>
      <Route path="/marketplaces">
        <Redirect to="/settings?tab=marketplaces" />
      </Route>
      <Route path="/ai">
        <WorkspaceProtectedRoute>
          <EcommGuruProductionNavGate>
            <SellerMateAiPage />
          </EcommGuruProductionNavGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/products/:id">
        {params => (
          <WorkspaceProtectedRoute>
            <ProductDetailPage id={parseInt(params.id, 10)} />
          </WorkspaceProtectedRoute>
        )}
      </Route>
      <Route path="/products">
        <WorkspaceProtectedRoute><ProductsPage /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/recent-projects">
        <WorkspaceProtectedRoute><RecentProjectsPage /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/audit-listings">
        <WorkspaceProtectedRoute><AuditListings /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/audit-in-detail">
        <WorkspaceProtectedRoute><AuditInDetail /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/graphics-in-detail">
        <WorkspaceProtectedRoute><GraphicsInDetail /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/videos">
        <WorkspaceProtectedRoute>
          <EcommGuruProductionNavGate>
            <VideosPage />
          </EcommGuruProductionNavGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/ads/new">
        <WorkspaceProtectedRoute requireCreate>
          <ManageAdsComingSoonGate>
            <AdsWorkflowPage />
          </ManageAdsComingSoonGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/ads/campaigns">
        <WorkspaceProtectedRoute>
          <ManageAdsComingSoonGate>
            <AdsCampaignsConsolePage />
          </ManageAdsComingSoonGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/ads/targets">
        <WorkspaceProtectedRoute>
          <ManageAdsComingSoonGate>
            <AdsTargetsConsolePage />
          </ManageAdsComingSoonGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/ads/search-terms">
        <WorkspaceProtectedRoute>
          <ManageAdsComingSoonGate>
            <AdsSearchTermsConsolePage />
          </ManageAdsComingSoonGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/ads/products">
        <WorkspaceProtectedRoute>
          <ManageAdsComingSoonGate>
            <AdsProductsConsolePage />
          </ManageAdsComingSoonGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/ads/placements">
        <WorkspaceProtectedRoute>
          <ManageAdsComingSoonGate>
            <AdsPlacementsConsolePage />
          </ManageAdsComingSoonGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/ads/negative-targets">
        <WorkspaceProtectedRoute>
          <ManageAdsComingSoonGate>
            <AdsNegativeTargetsConsolePage />
          </ManageAdsComingSoonGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/ads/campaign-manager">
        <WorkspaceProtectedRoute>
          <ManageAdsComingSoonGate>
            <AdsCampaignManagerPage />
          </ManageAdsComingSoonGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/ads/:id">
        {params => {
          const id = parseInt(params.id, 10);
          if (!Number.isFinite(id) || String(id) !== params.id) {
            return null;
          }
          return (
            <WorkspaceProtectedRoute requireCreate>
              <ManageAdsComingSoonGate>
                <AdsWorkflowPage projectId={id} />
              </ManageAdsComingSoonGate>
            </WorkspaceProtectedRoute>
          );
        }}
      </Route>
      <Route path="/ads">
        <WorkspaceProtectedRoute>
          <ManageAdsComingSoonGate>
            <AdsPage />
          </ManageAdsComingSoonGate>
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/settings">
        <WorkspaceProtectedRoute><SettingsPage /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/business-advisor">
        <WorkspaceProtectedRoute>
          <BusinessAdvisorPage />
        </WorkspaceProtectedRoute>
      </Route>
      <Route path="/support-ticket">
        <WorkspaceProtectedRoute><SupportTicketPage /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/audits/new">
        <WorkspaceProtectedRoute requireCreate><AuditNew /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/audits/import-from-link">
        <WorkspaceProtectedRoute requireCreate><AuditImportFromLink /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/audits/workflow">
        <WorkspaceProtectedRoute requireCreate><AuditWorkflow /></WorkspaceProtectedRoute>
      </Route>
      {/* /walmart is public — same scratch workflow UI; actions that need a session prompt sign-in */}
      <Route path="/walmart">
        <Show when="signed-in">
          <Layout>
            <WalmartPage />
          </Layout>
        </Show>
        <Show when="signed-out">
          <WalmartPublicShell />
        </Show>
      </Route>
      <Route path="/audits/:id">
        {params => (
          <WorkspaceProtectedRoute><AuditDetail id={parseInt(params.id)} /></WorkspaceProtectedRoute>
        )}
      </Route>
      <Route path="/audits/:id/competitors/new">
        {params => (
          <WorkspaceProtectedRoute requireCreate><CompetitorNew id={parseInt(params.id)} /></WorkspaceProtectedRoute>
        )}
      </Route>
      <Route path="/projects">
        <WorkspaceProtectedRoute><ProjectsPage /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/url-generator">
        <WorkspaceProtectedRoute><UrlGeneratorPage /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/projects/create">
        <WorkspaceProtectedRoute requireCreate><CreateProject /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/projects/:id/generating">
        {params => (
          <WorkspaceProtectedRoute><GeneratingPage params={{ id: params.id }} /></WorkspaceProtectedRoute>
        )}
      </Route>
      <Route path="/projects/:id">
        {params => (
          <WorkspaceProtectedRoute><ProjectDetail params={{ id: params.id }} /></WorkspaceProtectedRoute>
        )}
      </Route>
      <Route path="/archive">
        <WorkspaceProtectedRoute><ArchivePage /></WorkspaceProtectedRoute>
      </Route>
      <Route path="/notifications">
        <WorkspaceProtectedRoute><NotificationsPage /></WorkspaceProtectedRoute>
      </Route>
      <Route component={NotFound} />
    </Switch>
  );
}

function ClerkProviderWithRoutes() {
  const [, setLocation] = useLocation();
  const { logoUrl, platformName } = useBranding();
  const clerkProxyUrl = useMemo(() => resolveClerkProxyUrl(), []);

  const appearance = useMemo(
    () => ({
      ...clerkAppearance,
      options: {
        ...clerkAppearance.options,
        logoImageUrl: logoUrl,
      },
    }),
    [logoUrl],
  );

  const localization = useMemo(() => buildClerkLocalization(platformName), [platformName]);

  return (
    <ClerkProvider
      publishableKey={clerkPubKey}
      proxyUrl={clerkProxyUrl}
      appearance={appearance}
      signInUrl={`${basePath}/sign-in`}
      signUpUrl={`${basePath}/sign-up`}
      localization={localization}
      routerPush={(to) => setLocation(stripBase(to))}
      routerReplace={(to) => setLocation(stripBase(to), { replace: true })}
    >
      <ClerkQueryClientCacheInvalidator />
      <ApiTokenBridge>
      <WorkspaceProvider>
      <TooltipProvider>
        <Suspense fallback={<AuthLoading />}>
          <ErrorBoundary title="Application failed to load">
            <Router />
          </ErrorBoundary>
        </Suspense>
        <Toaster />
        <AppVersionWatcher />
        <Suspense fallback={null}>
          <LiveChatWidget />
        </Suspense>
        <WsNotificationListener />
      </TooltipProvider>
      </WorkspaceProvider>
      </ApiTokenBridge>
    </ClerkProvider>
  );
}

function WsNotificationListener() {
  useWsNotifications();
  return null;
}

function App() {
  return (
    <WouterRouter base={basePath}>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <PreviewClerkEnvGate>
            <HomepageCmsProvider>
              <BrandingHead />
              <ClerkProviderWithRoutes />
            </HomepageCmsProvider>
          </PreviewClerkEnvGate>
        </QueryClientProvider>
      </ThemeProvider>
    </WouterRouter>
  );
}

export default App;
