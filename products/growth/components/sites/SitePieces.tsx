"use client";

import { useState } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Alert } from "@/packages/brand/react/Notice";
import { Button } from "@/packages/brand/react/controls";
import { CopyRow } from "@/packages/brand/react/Frame";
import { Field } from "@/packages/brand/react/Form";
import { MultiSelect } from "@/packages/brand/react/TagInput";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { SiteInput } from "@/lib/sites/sites";
import { SITE_LIMITS, SITE_PRIVACY_ADVICE, SITE_REFUSE } from "@/lib/sites/words";

export interface PieceOption {
  /** `form:<id>` or `guide:<id>`. */
  value: string;
  label: string;
  kind: "form" | "guide";
  placeholder: string;
}

/** Without a privacy notice it advises adding one, and refuses only under the site's own switch. */
export function SitePieces({ options, initial, save, canShow, advise, readOnly }: { options: PieceOption[]; initial: string[]; save: (input: SiteInput) => Promise<ActionState>; canShow: boolean; advise: boolean; readOnly: boolean }) {
  const [chosen, setChosen] = useState<string[]>(initial);
  const [busy, setBusy] = useState(false);
  const changed = chosen.join() !== initial.join();
  const ids = (kind: "form" | "guide") => chosen.filter((v) => v.startsWith(`${kind}:`)).map((v) => v.slice(kind.length + 1));
  const shown = chosen.map((v) => options.find((o) => o.value === v)).filter((o): o is PieceOption => Boolean(o));
  return (
    <div className="growth-stack">
      {!canShow ? <Alert tone="info">{SITE_REFUSE.privacyFirst}</Alert> : advise ? <Alert tone="info">{SITE_PRIVACY_ADVICE}</Alert> : null}
      <Field label="Forms and guides" hint={`Sign-up forms and guides, at most ${SITE_LIMITS.pieces}. Each shows only where its placeholder is.`}>
        <MultiSelect
          options={options.map((o) => ({ value: o.value, label: o.label, detail: o.kind === "form" ? "Sign-up form" : "Guide" }))}
          value={chosen}
          onValueChange={setChosen}
          max={SITE_LIMITS.pieces}
          disabled={readOnly || !canShow}
          emptyText="No live form or guide has that name."
        />
      </Field>
      {/* Save stands only while the choice differs from what the site shows: never a dead button. */}
      {readOnly || !canShow || !changed ? null : (
        <div className="growth-actions">
          <Button
            variant="primary"
            loading={busy}
            loadingLabel="Saving…"
            onClick={async () => {
              setBusy(true);
              try {
                const done = await answerOf(save({ formIds: ids("form"), guideIds: ids("guide") }));
                if (done.error) toastError("Not saved", done.error);
                else toast(done.notice ?? "Saved.", { tone: "success" });
              } finally {
                setBusy(false);
              }
            }}
          >
            Save what it shows
          </Button>
        </div>
      )}
      {shown.length ? (
        <ul className="growth-site-pieces" aria-label="Where each appears">
          {shown.map((o) => (
            <li key={o.value}>
              <CopyRow label={`Where ${o.label} appears`} value={o.placeholder} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
