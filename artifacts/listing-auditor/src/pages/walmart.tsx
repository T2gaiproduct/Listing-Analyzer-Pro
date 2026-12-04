import { useMemo } from "react";
import { Redirect, useSearch } from "wouter";
import AuditWorkflow from "./audit-workflow";

/**
 * Walmart Create Listing channel (public, fully auth-free).
 * Same steps as `/audits/workflow?entry=scratch`.
 * Guests can save, generate content/graphics, preview, and export via /api/public/walmart/*.
 */
export default function WalmartPage() {
  const search = useSearch();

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

  return <AuditWorkflow />;
}
