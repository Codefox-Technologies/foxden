"use client";

import { startTransition, useEffect } from "react";
import { useRouter } from "next/navigation";
import { reloadForStaleBuild } from "@/packages/brand/react/toast-store";

/**
 * A boundary's own `reset` only draws what the browser already holds, which for a page the server failed to
 * read is the same failure; this asks the server for the page again first. A tab older than the last deploy
 * loads the new build by itself.
 */
export function useRouteRetry(error: unknown, reset: () => void): () => void {
  const router = useRouter();
  useEffect(() => { reloadForStaleBuild(error); }, [error]);
  return () => startTransition(() => { router.refresh(); reset(); });
}
