import { useMemo } from "react";
import { Redirect, useSearch } from "wouter";
import AuditWorkflow from "./audit-workflow";

/**
 * Walmart Create Listing channel (public, auth-free browsing).
 * Same steps as `/audits/workflow?entry=scratch`.
 * Save & Continue works without sign-in (local state). AI generate still needs a session.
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
