import Link from "next/link";
import { askForDocumentAction, nominateAction, openSigningAction, signingCodeCheckAction, signingCodeRequestAction } from "@/app/(outside)/r/[token]/gate/corsac-actions";
import { getDb } from "@/lib/db/client";
import type { CorsacSignConfig } from "@/lib/integrations/corsac/config";
import { signingView } from "@/lib/integrations/corsac/visitor";
import { STATUS_WORDS } from "@/lib/integrations/corsac/words";
import type { StepView } from "@/lib/rooms/gate/engine";
import { gateHref } from "@/lib/rooms/gate/paths";
import type { Taker } from "@/lib/rooms/gate/visit";
import v from "../../visitor.module.css";
import g from "../gate.module.css";
import c from "./corsac.module.css";
import { ActionButton, Nominate } from "./CorsacSignForms";
import { VerifyAddress } from "./VerifyAddress";

/**
 * A "sign a document in Corsac" step as its visitor takes it (lib/integrations/corsac/visitor.ts): the
 * document and where it stands, read afresh. The signatory asks for their document (each person), checks
 * it is them with a code, then opens it in Corsac; everyone else is told whom it waits on, and may name
 * someone else to sign where the owner allows it. The link to sign is never on this page: the button asks
 * for it, and only the signatory's verified visit is sent there.
 */
export async function CorsacSign({ token, then, step, who, mail, contact }: { token: string; then: string | null; step: StepView; who: Taker; mail: boolean; contact: string | null }) {
  const view = await signingView(getDb(), who, step);
  const title = (step.config as CorsacSignConfig | null)?.document?.templateTitle ?? "The document";
  const ask = contact ? `Ask ${contact} to send a new one.` : "Ask the person who sent you the link to send a new one.";
  const doc = (meta: string) => (
    <div className={c.doc}>
      <p className={c.docTitle}>{title}</p>
      <p className={c.docMeta}>{meta}</p>
    </div>
  );

  if (!view.signs)
    return (
      <div className={g.form}>
        {doc(view.signatoryName ? `${view.signatoryName} signs it for everyone invited.` : "One person signs it for everyone invited.")}
        <p className={v.lede}>Waiting for {view.signatoryName ?? "the signatory"} to sign. The rest of the room opens for you here, at this same link, once they have.</p>
        {view.mayNominate && <Nominate signatory={view.signatoryName ?? "the signatory"} action={nominateAction.bind(null, token, step.step.id, then)} />}
      </div>
    );

  if (!view.doc)
    return view.mode === "each_person" ? (
      <div className={g.form}>
        {doc("You sign it yourself, in Corsac.")}
        <ActionButton action={askForDocumentAction.bind(null, token, step.step.id, then)} label="Send me the document to sign" hint={`Corsac sends it to ${view.masked}.`} />
      </div>
    ) : (
      <div className={g.form}>
        {doc("You sign it for everyone invited.")}
        <p className={v.lede} role="status">The document is on its way from Corsac.</p>
        <Link className={v.secondary} href={gateHref(token, then)}>Check again</Link>
      </div>
    );

  const why = view.why ?? "pending";
  if (why === "preparing")
    return (
      <div className={g.form}>
        {doc(`Being made in Corsac for ${view.masked}.`)}
        <p className={v.lede} role="status">Your document is being prepared. This takes a moment.</p>
        <Link className={v.secondary} href={gateHref(token, then)}>Check again</Link>
      </div>
    );
  if (why !== "pending")
    return (
      <div className={g.form}>
        {doc(`It was ${STATUS_WORDS[why] ?? why}.`)}
        <p className={v.lede}>This document cannot be signed. {ask}</p>
      </div>
    );

  return (
    <div className={g.form}>
      {doc(`Sent to ${view.masked} in Corsac.${view.mode === "everyone" ? " You sign it for everyone invited." : ""}`)}
      {view.verified ? (
        <ActionButton action={openSigningAction.bind(null, token, step.step.id)} label="Open the document to sign" hint="It opens in Corsac. Come back to this link once you have signed." />
      ) : mail ? (
        <>
          <p className={v.lede}>Before you sign, check it is you.</p>
          <VerifyAddress fixed={view.masked} request={signingCodeRequestAction.bind(null, token, step.step.id)} check={signingCodeCheckAction.bind(null, token, step.step.id, then)} />
        </>
      ) : (
        <p className={v.lede}>Corsac sends the link to sign to {view.masked}. Sign there, then come back to this link. Nothing there? {ask}</p>
      )}
      {(view.verified || mail) && <p className={g.small}>Corsac may also have emailed you the link to sign.</p>}
    </div>
  );
}
