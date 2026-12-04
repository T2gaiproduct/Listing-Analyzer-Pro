import { useMemo } from "react";
import { Redirect, useSearch } from "wouter";
import { useUser } from "@clerk/react";
import AuditWorkflow from "./audit-workflow";

/**
 * Walmart Create Listing channel (public).
 * Same steps as `/audits/workflow?entry=scratch` (Upload → Listing → Graphics/A+ → Preview → Export).
 * Page is viewable signed-out; generating/saving still needs a signed-in session.
 */
export default function WalmartPage() {
  const search = useSearch();
  const { isSignedIn, isLoaded } = useUser();

  const redirectTo = useMemo(() => {
    const params = new URLSearchParams(search);
    if (params.get("entry") === "scratch") return null;
    params.set("entry", "scratch");
    const q = params.toString();
    return q ? `/walmart?${q}` : "/walmart?entry=scratch";
  }, [search]);

  if (redirectTo) {
    return <Redirect to={redirectTo} />;
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {isLoaded && !isSignedIn ? (
        <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-xs text-amber-900 sm:px-6">
          Browse the Walmart listing workflow freely.{" "}
          <a
            href={`${import.meta.env.BASE_URL.replace(/\/$/, "")}/sign-in?redirect_url=${encodeURIComponent("/walmart")}`}
            className="font-semibold underline underline-offset-2"
          >
            Sign in
          </a>{" "}
          when you are ready to upload, generate, or export.
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden">
        <AuditWorkflow />
      </div>
    </div>
  );
}
