"use client";

import { RouteError } from "@/packages/brand/react/Notice";
import { useRouteRetry } from "@/components/ui/use-route-retry";

/**
 * The message shown is never `error.message`, which can carry what the page was reading; the digest is the
 * reference the server log has. A tab older than the last deploy loads the new build instead.
 */
export default function WorkError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const retry = useRouteRetry(error, reset);
  return (
    <div className="wl-page">
      <RouteError title="This page didn't load" hint="Something went wrong on our side. Try again; if it keeps happening, send the reference below to your manager."
        error={error} reset={retry} links={[{ href: "/", label: "Go home" }]} />
    </div>
  );
}
