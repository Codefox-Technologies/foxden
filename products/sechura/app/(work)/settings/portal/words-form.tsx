"use client";

import { useState } from "react";
import { portalLinkMessage } from "@/lib/portal/auth/email";
import { PORTAL_WORD_LIMITS, portalInSentence, type PortalWordsSetting } from "@/lib/portal/words";
import { ChordTextarea } from "@/components/ui/ChordTextarea";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { ServerForm } from "@/components/ui/ServerForm";
import { PendingButton } from "@/components/ui/PendingButton";

/** The preview uses the same builder the send uses (lib/portal/auth/email.ts). */
export function PortalWordsForm({ words, firm, action }: { words: PortalWordsSetting; firm: string; action: (form: FormData) => Promise<{ error: string; reauth?: boolean }> }) {
  const [w, setW] = useState<PortalWordsSetting>(words);
  const set = (k: keyof PortalWordsSetting) => (e: { target: { value: string } }) => setW({ ...w, [k]: e.target.value || undefined });
  const mail = portalLinkMessage({ to: "", url: "https://…/portal/login/magic?token=…", kind: "invite", firm, words: w });
  return (
    <div className="sx-portal-words-cfg">
      <ServerForm action={action} className="sx-portal-words-form">
        <Field label="What the portal is called"><Input name="portal" defaultValue={words.portal ?? ""} placeholder="Client portal" maxLength={PORTAL_WORD_LIMITS.portal} onChange={set("portal")} /></Field>
        <label className="fx-label">An invitation opens with
          <ChordTextarea className="fx-input" name="invite" rows={3} defaultValue={words.invite ?? ""} maxLength={PORTAL_WORD_LIMITS.invite}
            placeholder={`${firm} invited you to their ${portalInSentence(w)}. Open it here:`} onChange={set("invite")} />
        </label>
        <label className="fx-label">Every email ends with
          <ChordTextarea className="fx-input" name="signoff" rows={2} defaultValue={words.signoff ?? ""} maxLength={PORTAL_WORD_LIMITS.signoff}
            placeholder="Nothing more (a name and a phone number, say)" onChange={set("signoff")} />
        </label>
        <p className="wl-muted">Plain text. Every email still says where the link goes, how long it lasts and what to do if it wasn&apos;t expected.</p>
        <div><PendingButton className="fx-btn">Save words</PendingButton></div>
      </ServerForm>
      <figure className="sx-mail-preview" aria-label="The invitation, as it will be sent">
        <figcaption className="wl-muted">The invitation, as it will be sent</figcaption>
        <div className="sx-mail-preview-body">
          <p className="sx-mail-preview-subject">{mail.subject}</p>
          {mail.text.split("\n\n").map((para, i) => <p key={i} className="sx-mail-preview-p">{para}</p>)}
        </div>
      </figure>
    </div>
  );
}
