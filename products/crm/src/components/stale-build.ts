"use client";

import { useEffect } from "react";
import { reloadForStaleBuild } from "@brand/react/toast-store";

/**
 * A page left open across a deploy holds the old build's server actions, which Next throws into the
 * nearest boundary. Load the page again, once: a second stale throw within a minute shows the boundary
 * rather than looping (`reloadForStaleBuild`).
 */
export function useReloadOnStaleBuild(error: unknown) {
  useEffect(() => {
    reloadForStaleBuild(error);
  }, [error]);
}
