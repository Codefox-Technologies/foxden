import Link from "next/link";
import { acceptTermsAction, answerAction, askAction, dealDocumentCodeCheckAction, dealDocumentCodeRequestAction, gateCheckCodeAction, gateRequestCodeAction, signDealDocumentAction } from "@/app/(outside)/r/[token]/gate/actions";
import { getDb } from "@/lib/db/client";
import { normaliseAddress } from "@/lib/outsiders/verify";
import { deliveredDoc } from "@/lib/outsiders/render";
import { maskAddress } from "@/lib/shares/visit";
import type { StepView } from "@/lib/rooms/gate/engine";
import { gateHref } from "@/lib/rooms/gate/paths";
import type { AcceptTermsConfig, PreparedTerms } from "@/lib/rooms/gate/steps/accept-terms";
import type { AnswerQuestionsConfig } from "@/lib/rooms/gate/steps/answer-questions";
import type { PreparedApprover } from "@/lib/rooms/gate/steps/owner-approval";
import type { PreparedDealDocument } from "@/lib/rooms/gate/steps/deal-document";
import { asksForAddress, type VerifyEmailConfig } from "@/lib/rooms/gate/steps/verify-email";
import { provedAddress, type Taker } from "@/lib/rooms/gate/visit";
import { waitingWords } from "@/lib/rooms/gate/visitor-words";
import styles from "../../visitor.module.css";
import g from "../gate.module.css";
import { AcceptTerms } from "./AcceptTerms";
import { AskApproval } from "./AskApproval";
import { CorsacSign } from "./CorsacSign";
import { Questions } from "./Questions";
import { SignDealDocument } from "./SignDealDocument";
import { VerifyAddress } from "./VerifyAddress";
import { WaitingRefresh } from "./WaitingRefresh";

/**
 * The step a visitor is on, as they take it: on the gate's own page (`/r/<t>/gate`) and in the sheet over a
 * shut item (UnlockSheet). Each form's action goes back to the gate, carrying where they came from (`then`);
 * the gate sends them on to the item once it opens, or back to the sheet for the next step. While they wait on
 * someone, the page asks again by itself (WaitingRefresh).
 */
export function CurrentStep({ token, then, step, contact, mail, inviteeName, inviteeEmail, given, who, opens = false }: {
  token: string;
  then: string | null;
  step: StepView;
  contact: string | null;
  mail: boolean;
  inviteeName: string;
  inviteeEmail: string;
  given: Record<string, string>;
  who: Taker;
  /** Taking this step opens the item they came for: its button says so ("Accept and open"). */
  opens?: boolean;
}) {
  const s = step.state;
  const id = step.step.id;
  const write = contact ? ` Write to ${contact} if you need it.` : "";
  if (step.step.kind === "corsac-sign" && (s.state === "todo" || s.state === "waiting")) return <CorsacSign token={token} then={then} step={step} who={who} mail={mail} contact={contact} />;
  if (s.state === "todo") {
    switch (step.step.kind) {
      case "accept-terms": {
        const c = step.config as AcceptTermsConfig;
        const p = step.prepared as Extract<PreparedTerms, { ok: true }>;
        return <AcceptTerms doc={deliveredDoc(p.markdown, () => null)} title={p.title} statement={c.statement} defaultName={inviteeName} submitLabel={opens ? "Accept and open" : "Accept and continue"} action={acceptTermsAction.bind(null, token, id, then)} />;
      }
      case "verify-email": {
        const c = step.config as VerifyEmailConfig;
        // No email to send the code by: said once, plainly, rather than a button that can only fail (readiness L02).
        if (!mail) return <p className={styles.lede}>This step sends a code by email, which cannot be sent at the moment. {contact ? `Write to ${contact} about it.` : "Ask the person who shared this."}</p>;
        return <VerifyAddress fixed={asksForAddress(c) ? null : maskAddress(inviteeEmail)} request={gateRequestCodeAction.bind(null, token, id)} check={gateCheckCodeAction.bind(null, token, id, then)} />;
      }
      case "answer-questions":
        return <Questions questions={(step.config as AnswerQuestionsConfig).questions} given={given} action={answerAction.bind(null, token, id, then)} />;
      case "owner-approval":
        return <AskApproval approver={(step.prepared as PreparedApprover).name} mail={mail} action={askAction.bind(null, token, id, then)} />;
      case "deal-document":
        return <DealDocument token={token} then={then} step={step} who={who} mail={mail} contact={contact} />;
    }
    return <p className={styles.lede}>This step cannot be taken here yet.{write}</p>;
  }
  if (s.state === "waiting")
    return (
      <div className={g.form}>
        <p className={styles.lede} role="status">{waitingWords(step, mail)}</p>
        <WaitingRefresh />
      </div>
    );
  if (s.state === "refused") return <p className={styles.lede}>You were not let in to the rest of this room.{contact ? ` Write to ${contact} if you think that is wrong.` : ""}</p>;
  if (s.state === "locked" && (s.why === "unconfirmed" || s.why === "unavailable"))
    return (
      <div className={g.form}>
        <p className={styles.lede} role="status">
          {s.why === "unconfirmed" ? "We could not confirm this step just now. Try again." : "This step could not be checked just now. Try again in a few minutes."}
        </p>
        <Link className={styles.primary} href={gateHref(token, then)}>Try again</Link>
      </div>
    );
  if (s.state === "locked") return <p className={styles.lede}>{s.why === "not-connected" ? "This step cannot be taken here yet." : "This step is not ready yet."}{write}</p>;
  return null;
}

/**
 * The deal's own document, as its signatory takes it: Fennec hands the signing link only to an address a code
 * proved in this room, so until theirs is proved the step asks for the code right here, as a Corsac signing step
 * does, instead of a button that could only be refused.
 */
async function DealDocument({ token, then, step, who, mail, contact }: { token: string; then: string | null; step: StepView; who: Taker; mail: boolean; contact: string | null }) {
  const id = step.step.id;
  const proved = await provedAddress(getDb(), who);
  if (proved && normaliseAddress(proved) === normaliseAddress(who.invitee.email))
    return <SignDealDocument label={(step.prepared as PreparedDealDocument).doc?.kindLabel ?? "document"} forEveryone={step.step.opensFor === "everyone"} action={signDealDocumentAction.bind(null, token, id)} />;
  if (!mail) return <p className={styles.lede}>Before you sign, a code by email checks it is you, and email cannot be sent at the moment. {contact ? `Write to ${contact} about it.` : "Ask the person who shared this."}</p>;
  return (
    <div className={g.form}>
      <p className={styles.lede}>Before you sign, check it is you.</p>
      <VerifyAddress fixed={maskAddress(who.invitee.email)} request={dealDocumentCodeRequestAction.bind(null, token, id)} check={dealDocumentCodeCheckAction.bind(null, token, id, then)} />
    </div>
  );
}
