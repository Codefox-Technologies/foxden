"use client";

import { useEffect } from "react";
import { reloadForStaleBuild } from "@brand/react/toast-store";

/**
 * A page left open across a deploy still holds the old build's server actions.
 * The first button that calls one (dialling from an opportunity, Bastian)
 * asks the new server for an action it no longer has, and Next throws that into
 * the nearest boundary as if the page had broken. Nothing is wrong but the tab's
 * age, so load the page again, once: the reload brings the new build. A second
 * stale throw within a minute shows the boundary as usual rather than looping.
 * The rule is the library's (`reloadForStaleBuild`), which a form's caught throw
 * and a failure toast answer with too (Bastian: a Disqualify).
 */
export function useReloadOnStaleBuild(error: unknown) {
  useEffect(() => {
    reloadForStaleBuild(error);
  }, [error]);
}
