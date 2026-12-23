"use client";

import { RouteError } from "@/packages/brand/react/Notice";
import { useRouteRetry } from "@/components/ui/use-route-retry";

/** Names no product, because a client may be the one reading it. */
export default function RootError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const retry = useRouteRetry(error, reset);
  return (
    <main className="fx-screen">
      <RouteError title="This page didn't load" hint="Something went wrong on our side, and nothing you did is lost. Try again in a moment." error={error} reset={retry} />
    </main>
  );
}
