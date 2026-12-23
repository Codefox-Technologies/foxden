"use client";

import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { CopyButton } from "@/packages/brand/react/copy";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert } from "@/packages/brand/react/Notice";
import type { BlockPanels } from "@/components/email-editor/Inspector";
import { htmlWidthOf } from "@/lib/design/document";
import { cleanHtml, HTML_LIMITS, HTML_WORDS } from "@/lib/design/html";

/** The source is cleaned as it is typed so its problems show, but the email changes only on Apply. */

/** As HTML writes them, each with the fallback every field needs. */
const FIELDS = ["{{first_name|there}}", "{{company|your team}}", "{{email|you}}", "{{attribute:key|fallback}}"];

function HtmlPanel({ block, doc, set }: Parameters<BlockPanels[string]>[0]) {
  const stored = block.type === "html" ? block.html : "";
  const [source, setSource] = useState(stored);
  // The block changed from outside (Apply, Undo, another block chosen): the source shows what is stored.
  useEffect(() => setSource(stored), [block.id, stored]);
  const typed = useDeferredValue(source);
  const cleaned = useMemo(() => cleanHtml(typed, { contentWidth: htmlWidthOf(doc.settings.width) }), [typed, doc.settings.width]);
  if (block.type !== "html") return null;
  const changed = source !== stored;
  return (
    <>
      <Field label="Your HTML" hint="Paste it, then apply it. Merge fields go in the words, each with words for a contact who has none.">
        <Textarea
          mono
          value={source}
          rows={10}
          maxRows={24}
          autoGrow
          spellCheck={false}
          maxLength={HTML_LIMITS.source}
          onValueChange={setSource}
          aria-label="Your HTML"
        />
      </Field>
      <div className="growth-actions">
        <Button type="button" size="sm" variant="primary" disabled={!changed} onClick={() => set({ html: cleaned.html, text: cleaned.text, links: cleaned.links })}>
          <Icon name="check" />
          Apply
        </Button>
        {changed ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => setSource(stored)}>
            Undo my typing
          </Button>
        ) : null}
      </div>
      {/* Fixes first, as the cleaner gives them. */}
      {cleaned.problems.map((p) => (
        <Alert key={p.sentence} size="sm" tone={p.level === "fix" ? "danger" : "info"} title={p.level === "fix" ? "Fix" : undefined}>
          {p.sentence}
        </Alert>
      ))}
      <Field label="Merge fields" hint="Press one to copy it, then paste it into the words.">
        <div className="growth-actions">
          {FIELDS.map((f) => (
            <CopyButton key={f} value={f} label={f} className="fx-btn fx-btn-xs" />
          ))}
        </div>
      </Field>
      <p className="growth-muted">{HTML_WORDS.kept}</p>
    </>
  );
}

export const emailsPanels: BlockPanels = { html: HtmlPanel };
