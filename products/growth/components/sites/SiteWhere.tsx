"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Button } from "@/packages/brand/react/controls";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { ListEditor } from "@/packages/brand/react/ListEditor";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { SiteInput } from "@/lib/sites/sites";
import { SITE_COPY, SITE_LIMITS, SITE_NEEDS_PRIVACY_COPY } from "@/lib/sites/words";
import { HEAD } from "@/lib/brand/head";

/** A manager's; read only for anyone else. Each address is https and the host with nothing after it. */
export function SiteWhere({ origins, privacy, trackingPrivacy, needsPrivacy, save, manage, readOnly }: { origins: string[]; privacy: string; trackingPrivacy: string | null; needsPrivacy: boolean; save: (input: SiteInput) => Promise<ActionState>; manage: boolean; readOnly: boolean }) {
  const [list, setList] = useState<string[]>(origins);
  const [notice, setNotice] = useState(privacy);
  const [needs, setNeeds] = useState(needsPrivacy);
  const [busy, setBusy] = useState(false);
  const locked = readOnly || !manage;
  const changed = list.join() !== origins.join() || notice.trim() !== privacy || needs !== needsPrivacy;
  return (
    <div className="growth-stack">
      <ListEditor label="Addresses" value={list} onValueChange={setList} max={SITE_LIMITS.origins} addLabel="Add an address" placeholder="https://www.example.com" readOnly={locked} />
      <Field label="Privacy notice" hint={SITE_COPY.privacyHint(trackingPrivacy)}>
        <Input type="url" inputMode="url" value={notice} onValueChange={setNotice} placeholder="https://www.example.com/privacy" maxLength={SITE_LIMITS.privacy} readOnly={locked} />
      </Field>
      <Checkbox label={SITE_NEEDS_PRIVACY_COPY.label} description={needs ? SITE_NEEDS_PRIVACY_COPY.on : SITE_NEEDS_PRIVACY_COPY.off} checked={needs} disabled={locked} onCheckedChange={(v) => setNeeds(v === true)} />
      {locked ? (
        readOnly ? null : <p className="growth-muted">{`A person who can manage ${HEAD.place} changes where a site answers and its privacy notice.`}</p>
      ) : (
        <div className="growth-actions">
          <Button
            variant={changed ? "primary" : "secondary"}
            disabled={!changed}
            loading={busy}
            loadingLabel="Saving…"
            onClick={async () => {
              setBusy(true);
              try {
                const done = await answerOf(save({ origins: list.filter((o) => o.trim()), privacyUrl: notice, needsPrivacyNotice: needs }));
                if (done.error) toastError("Not saved", done.error);
                else toast(done.notice ?? "Saved.", { tone: "success" });
              } finally {
                setBusy(false);
              }
            }}
          >
            Save addresses and privacy
          </Button>
        </div>
      )}
    </div>
  );
}
