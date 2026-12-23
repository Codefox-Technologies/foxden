import type { Metadata } from "next";
import { StopPage } from "../StopPage";
import { genericOgMetadata } from "@/lib/og/metadata";
import { DOOR_GROUND } from "@/app/respondent-host";
export const metadata: Metadata = genericOgMetadata("Stop reminders");
export const dynamic = "force-dynamic";

// The token is deliberately never read here: it must not appear in the server's HTML or in serialized props.
// The client shell reads it from location.pathname and strips it at once. It is kept in memory only, so after
// a reload the shell asks for the email link again.
export default function HostedStopPage() {
  return (
    <main className={DOOR_GROUND}>
      <div className="m-auto w-full max-w-2xl">
        <StopPage />
      </div>
    </main>
  );
}
