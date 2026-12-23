"use client";

import { RouteError } from "@brand/react/Notice";

import { useEffect } from "react";
import { AuthShell } from "@/components/auth-shell";

/**
 * **`error.message` is never rendered**: a development build could print a connection string or a query. The
 * digest is shown instead, which finds the line in the container logs.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[console] unhandled error", error.digest ?? error);
  }, [error]);

  return <AuthShell><RouteError title="This page could not load" hint="Try again. If the problem continues, share the support reference with your workspace owner." error={error} reset={reset} links={[{ href: "/", label: "Go to workspace" }]} /></AuthShell>;
}
