"use client";

import { RouteError } from "@brand/react/Notice";

export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError title="This page could not load" hint="Try again. If the problem continues, check the Admin service on your server. Your saved settings have not been changed by this failed page load." error={error} reset={reset} links={[{ href: "/", label: "Return to workspace" }]} />;
}
