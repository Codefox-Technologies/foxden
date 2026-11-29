"use client";

import { RouteError } from "@brand/react/Notice";

import { useEffect } from "react";
import { AuthShell } from "@/components/auth-shell";

/**
 * The last-resort error boundary.
 *
 * **`error.message` is never rendered.** In production Next replaces it with a
 * digest for exactly this reason, but a development build would happily print a
 * connection string or a query here, and this file is the one place a raw
 * exception reaches a page. The digest is shown instead: it is meaningless to a
 * reader and precisely what an operator needs to find the matching line in the
 * container logs.
 *
 * A client component because an error boundary must be — that is the only
 * reason, and it renders no state of its own beyond the reset button.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Server-side logging already happened; this covers the client half, where
    // otherwise the only record is the user's own console.
    console.error("[console] unhandled error", error.digest ?? error);
  }, [error]);

  return <AuthShell><RouteError title="This page could not load" hint="Try again. If the problem continues, share the support reference with your workspace owner." error={error} reset={reset} links={[{ href: "/", label: "Go to workspace" }]} /></AuthShell>;
}
