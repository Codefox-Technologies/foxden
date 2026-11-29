import type { Metadata } from "next";
import { StopPage } from "./StopPage";
import { genericOgMetadata } from "@/lib/og/metadata";
import { DOOR_GROUND } from "@/app/respondent-host";
export const metadata: Metadata = genericOgMetadata("Stop reminders");
export const dynamic = "force-dynamic";

// Reload target: the client shell replaceStates every /stop/{token} visit to
// the tokenless /stop. Unlike /rights there is no sessionStorage fallback —
// the token lives in memory only, so a reload lands here tokenless and the
// shell asks for the email link again.
export default function StopReloadPage() {
  return (
    <main className={DOOR_GROUND}>
      <div className="m-auto w-full max-w-2xl">
        <StopPage />
      </div>
    </main>
  );
}
