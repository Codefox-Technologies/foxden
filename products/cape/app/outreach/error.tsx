"use client";
import { RouteError } from "@/packages/brand/react/Notice";

/** Call lists threw while it drew: nobody was taken or called by it, so trying again is safe. */
export default function CallListsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError title="Call lists stopped working" error={error} reset={reset}
    hint="Nothing was lost: the person you hold stays yours, and trying again is safe." links={[{ href: "/worklist", label: "Open Follow-ups" }]} />;
}
