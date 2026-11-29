import { formatDate } from "@codefox/shared/format";
import type { VerifyView } from "@/lib/seal/verify";

/**
 * The verdict and the sentence beside it — the one thing a counterparty
 * opens this page to learn. The tone is DERIVED, never passed in by the
 * caller: a green mark has to mean the evidence held, so the broken cases are
 * tested first and no later branch can promote a document back to certified.
 */

export type SealTone = "certified" | "warning" | "danger" | "neutral";

export interface Verdict {
  tone: SealTone;
  headline: string;
  detail: string;
}

const dayFmt = (d: Date): string => formatDate(d, { timeZone: "UTC" });

export function verdictOf(view: VerifyView): Verdict {
  // Evidence first: a document whose chain does not recompute is unverified
  // whatever its lifecycle says, and that reading outranks every case below.
  if (!view.chainOk || !view.presentedStateOk) {
    return {
      tone: "danger",
      headline: "This document could not be verified",
      detail: !view.chainOk
        ? "The evidence chain does not recompute. Treat the contents of this document as unproven and contact the sender."
        : "The sealed artifact does not reproduce the state that was presented for signature. Treat the contents of this document as unproven and contact the sender.",
    };
  }

  if (view.testMode) {
    return {
      tone: "warning",
      headline: "Test document: not intended for execution",
      detail:
        "This document was produced in test mode. Its evidence chain is intact, but it was never meant to be executed.",
    };
  }

  if (view.status === "declined" || view.status === "voided" || view.status === "expired") {
    return {
      tone: "danger",
      // "This document was expired" reads wrong: a deadline passing is something the document did.
      headline: view.status === "expired" ? "This document expired" : `This document was ${view.status}`,
      detail: view.outcomeReason
        ? `Reason given: ${view.outcomeReason}. The evidence chain below records how it reached that state.`
        : "The evidence chain below records how it reached that state.",
    };
  }

  if (view.status === "completed") {
    const at = view.events.find((e) => e.type === "completed")?.ts;
    return {
      tone: "certified",
      headline: "Document verified",
      detail: `${at ? `All parties completed signing on ${dayFmt(at)}. ` : ""}The evidence chain is intact and the sealed artifact reproduces exactly what was presented for signature.`,
    };
  }

  return {
    tone: "neutral",
    headline: "Signing is still in progress",
    detail:
      "Not every party has completed yet. The evidence recorded so far is intact and is listed below.",
  };
}
