import type { OrgBranding } from "@/lib/branding/types";
import { Fox } from "@/packages/brand/react/Fox";
import PoweredBy from "./PoweredBy";
import SignerScreen from "./SignerScreen";

/**
 * Shown right after a successful complete. No download here: the signing link
 * stops serving the source once a signer has finished, and the sealed artifact
 * reaches the signer by email (re-verifiable on the public verify page).
 * An approver or a viewer gets the same screen in their own words. A signer
 * whose signature completed the document is told so (`complete`), instead of
 * being asked to wait for others who have already finished.
 */
export default function FinishScreen({
  testMode,
  branding,
  role,
  complete = false,
  embedded = false,
  mailOff = false,
}: {
  testMode: boolean;
  branding?: OrgBranding | null;
  role?: string;
  complete?: boolean;
  embedded?: boolean;
  /** Mail is off on this instance: the sender, not an email, brings the signed copy. */
  mailOff?: boolean;
}) {
  // ponytail: with mail off nothing is emailed, so say who brings the copy instead.
  const later = mailOff
    ? "the sender passes the completed document on to everyone."
    : "everyone receives the completed document by email.";
  const [title, body] =
    role === "approver"
      ? [
          "You’re done, thanks for approving",
          `Your approval has been recorded. Once everyone has finished, ${later}`,
        ]
      : role === "viewer"
        ? [
            "You’re done, thanks for reviewing",
            `Your acknowledgement has been recorded. Once everyone has finished, ${later}`,
          ]
        : complete
          ? [
              "Everyone has signed",
              mailOff
                ? "The document is now complete. The sender has the signed copy to pass on to everyone."
                : "The document is now complete, and everyone receives it by email shortly.",
            ]
          : [
              "You’re done. Thanks for signing",
              `Your signature has been recorded. Once every signer has finished, ${later}`,
            ];
  return (
    <SignerScreen
      title={title}
      branding={branding}
      testMode={testMode}
      lead={embedded ? null : <Fox action="flip" className="fx-screen-fox" />}
      foot={embedded ? <PoweredBy /> : undefined}
    >
      {body}
    </SignerScreen>
  );
}
