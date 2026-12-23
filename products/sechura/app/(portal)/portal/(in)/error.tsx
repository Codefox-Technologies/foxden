"use client";

import { EmptyState } from "@/packages/brand/react/feedback";
import { useRouteRetry } from "@/components/ui/use-route-retry";

export default function PortalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const retry = useRouteRetry(error, reset);
  return (
    <div className="px-card px-card-pad" style={{ maxWidth: 640, margin: "24px auto" }}>
      <EmptyState bare moment="error" title="This page didn't load" hint="Something went wrong on our side. Try again in a moment."
        action={<button type="button" className="fx-btn fx-btn-primary" onClick={retry}>Try again</button>}>
        {error.digest ? <>Reference <code>{error.digest}</code></> : null}
      </EmptyState>
    </div>
  );
}
