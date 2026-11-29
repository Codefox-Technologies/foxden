import type { Metadata } from "next";
import { StopPage } from "../StopPage";
import { genericOgMetadata } from "@/lib/og/metadata";
import { DOOR_GROUND } from "@/app/respondent-host";
export const metadata: Metadata = genericOgMetadata("Stop reminders");
export const dynamic = "force-dynamic";

// The [token] segment param is deliberately never read: the token must not
// appear in the SSR HTML or in serialized props (the /rights hosted-page
// rule). The client shell reads it from location.pathname, immediately
// strips it from the URL, and keeps it in memory only — one-shot page.
export default function HostedStopPage() {
  return (
    <main className={DOOR_GROUND}>
      <div className="m-auto w-full max-w-2xl">
        <StopPage />
      </div>
    </main>
  );
}
