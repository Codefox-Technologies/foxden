import type { OrgBranding } from "@/lib/branding/types";
import SignerScreen from "./SignerScreen";

/** Sequential ceremony, not this signer's turn yet (spec §5). */
export default function WaitingScreen({
  testMode,
  branding,
  mailOff = false,
}: {
  testMode: boolean;
  branding?: OrgBranding | null;
  mailOff?: boolean;
}) {
  return (
    <SignerScreen title="It’s not your turn yet" branding={branding} testMode={testMode}>
      This document is being signed in order, and an earlier signer hasn’t finished.{" "}
      {mailOff
        ? "Open this link again when the sender tells you it’s your turn."
        : "We’ll email you when it’s your turn to sign."}
    </SignerScreen>
  );
}
