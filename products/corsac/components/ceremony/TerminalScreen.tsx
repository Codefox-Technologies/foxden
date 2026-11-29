import type { OrgBranding } from "@/lib/branding/types";
import SignerScreen from "./SignerScreen";

export type TerminalKind = "declined" | "voided" | "expired" | "completed_doc" | "already_signed";

const COPY: Record<TerminalKind, { title: string; body: string }> = {
  declined: {
    title: "This document was declined",
    body: "Someone on it declined, so this document is closed. The sender has been notified and can issue a new one.",
  },
  voided: {
    title: "This document was voided",
    body: "The sender voided this document, so it can no longer be signed. If you were expecting to sign, contact the sender.",
  },
  expired: {
    title: "This signing link has expired",
    body: "The signing deadline for this document has passed. Contact the sender if you still need to sign.",
  },
  completed_doc: {
    title: "This document is fully signed",
    body: "Everyone has signed. The final record goes out by email, and anyone holding it can re-check it on the verify page.",
  },
  already_signed: {
    title: "You’ve already signed",
    body: "Your part is done. You’ll receive the completed document by email once every signer has finished.",
  },
};

/** The two that promise an email, as they read when mail is off on this instance. */
const MAIL_OFF_BODY: Partial<Record<TerminalKind, string>> = {
  completed_doc:
    "Everyone has signed. The sender has the final record to pass on, and anyone holding it can re-check it on the verify page.",
  already_signed: "Your part is done. The sender passes the completed document on once every signer has finished.",
};

/** "Already signed" in the words of what an approver or a viewer did, who signed nothing. */
const ALREADY_DONE_TITLE: Record<string, string> = {
  approver: "You’ve already approved this",
  viewer: "You’ve already confirmed you read this",
};

/** One closed-ceremony message per terminal kind (spec §5). */
export default function TerminalScreen({
  kind,
  role,
  testMode,
  branding,
  mailOff = false,
}: {
  kind: TerminalKind;
  /** The recipient's role, for `already_signed`. */
  role?: string;
  testMode: boolean;
  branding?: OrgBranding | null;
  mailOff?: boolean;
}) {
  const c = { ...COPY[kind], ...(mailOff && MAIL_OFF_BODY[kind] ? { body: MAIL_OFF_BODY[kind] } : {}) };
  if (kind === "already_signed" && role && ALREADY_DONE_TITLE[role]) c.title = ALREADY_DONE_TITLE[role];
  return (
    <SignerScreen title={c.title} branding={branding} testMode={testMode}>
      {c.body}
    </SignerScreen>
  );
}
