"use client";
import { RouteError } from "@/packages/brand/react/Notice";

/** Follow-ups threw while it drew: the missed calls, voicemails and callbacks are kept on the server, so trying again is safe. */
export default function FollowUpsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RouteError title="Follow-ups stopped working" error={error} reset={reset}
    hint="Nothing was lost: missed calls, voicemails and callbacks are kept on the server, so trying again is safe." links={[{ href: "/console", label: "Open the Phone page" }]} />;
}
