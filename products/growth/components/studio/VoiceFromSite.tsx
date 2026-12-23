"use client";

import { useRef, useState } from "react";
import { answerOf, refused } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import { PracticeAiLine } from "@/components/ai/PracticeAiInEditors";
import type { VoiceProposal } from "@/lib/studio/voice-from-site";
import { VOICE_FROM_SITE } from "@/lib/studio/words";
import "./studio.css";

export type ProposeFromSite = (address: string) => Promise<{ error?: string; proposal?: VoiceProposal; pages?: Array<{ url: string; title: string; words: number }>; host?: string }>;

/** Nothing here posts the form, and the address has no name, so it never rides with the voice's Save. */
export function VoiceFromSiteAsk({ propose, onProposal }: { propose: ProposeFromSite; /** Null when a new reading starts: the last site's proposals leave with it. */ onProposal: (proposal: VoiceProposal | null) => void }) {
  const [address, setAddress] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [read, setRead] = useState<string | null>(null);
  const said = useRef<HTMLParagraphElement>(null);
  const run = async () => {
    if (working) return;
    setWorking(true);
    setError(null);
    setRead(null);
    onProposal(null);
    const done = await answerOf(propose(address));
    setWorking(false);
    if (done.error || !done.proposal) {
      setError(refused(done, VOICE_FROM_SITE.failed));
      return;
    }
    onProposal(done.proposal);
    setRead(VOICE_FROM_SITE.read(done.pages?.length ?? 0, done.host ?? address));
    // The line saying what was read takes the focus, so a screen reader hears it and the proposals follow
    // below.
    requestAnimationFrame(() => said.current?.focus());
  };
  return (
    <div id="voice-from-site" className="growth-stack-tight">
      <Field label={VOICE_FROM_SITE.question} hint={VOICE_FROM_SITE.hint}>
        <div className="growth-site-ask">
          <Input
            value={address}
            onValueChange={setAddress}
            inputMode="url"
            autoComplete="url"
            placeholder="larkmoor.co.uk"
            onKeyDown={(ev) => {
              // Enter reads the site; it never submits the voice form around it.
              if (ev.key === "Enter" && !ev.nativeEvent.isComposing) {
                ev.preventDefault();
                void run();
              }
            }}
          />
          <Button type="button" variant="secondary" loading={working} loadingLabel={VOICE_FROM_SITE.working} onClick={() => void run()}>
            <Icon name="sparkles" />
            {VOICE_FROM_SITE.button}
          </Button>
        </div>
      </Field>
      {error ? (
        <Alert tone="danger" live="assertive">
          {error}
        </Alert>
      ) : null}
      {read ? (
        <>
          <p ref={said} className="growth-muted" role="status" aria-live="polite" tabIndex={-1}>
            {read}
          </p>
          <PracticeAiLine />
        </>
      ) : null}
    </div>
  );
}
