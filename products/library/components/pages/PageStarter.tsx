"use client";

import { useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Input } from "@/packages/brand/react/inputs";
import { Icon } from "@/packages/brand/react/icons";
import { toast } from "@/packages/brand/react/toast-store";
import { templateTextAction } from "@/components/templates/actions";
import type { DraftResult } from "@/lib/ask/draft";
import { readAskStream } from "@/lib/ask/wire";
import { outlinesBeside } from "./starter-outlines";
import styles from "./PageStarter.module.css";

export interface StarterTemplate {
  id: string;
  title: string;
  /** Where it comes from, when not this page's own space. */
  from: string | null;
}

const UNWRITTEN: Extract<DraftResult, { type: "refused" }> = { type: "refused", reason: "unavailable", message: "The draft could not be written just now. Try again in a minute." };

/**
 * An empty page's ways to begin (owner: writing a document should be as easy as possible): say what the
 * page is for and have an AI draft it, where Ask is offered; start from one of the templates the space offers; or
 * take a plain outline. Each writes into the page as the person's own edit, to be changed like anything they typed,
 * and a first keystroke puts all of it away. Drawn by the editor under the page's first line (PageEditor's `starter`).
 */
export function PageStarter({ pageId, templates, ai, apply }: { pageId: string; templates: StarterTemplate[]; ai: boolean; apply: (markdown: string) => void }) {
  const [brief, setBrief] = useState("");
  const [busy, setBusy] = useState<"draft" | string | null>(null);
  const [said, setSaid] = useState<string | null>(null);

  const draft = async () => {
    if (!brief.trim() || busy) return;
    setBusy("draft");
    setSaid(null);
    try {
      // Lines of JSON (lib/ask/wire.ts): a waiting line every 20 s while the model writes, then the draft or why not.
      const res = await fetch(`/api/pages/${pageId}/draft`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ brief }) });
      const answer = res.ok && res.body ? await readAskStream<DraftResult>(res.body, () => {}, UNWRITTEN) : (UNWRITTEN as DraftResult);
      if (answer.type === "draft") {
        apply(answer.markdown);
        // What was written is in the page, under a note that says the same. A toast, since the page is no longer empty and this starter is put away.
        if (answer.cutOff) toast("The draft reached its length limit and stops short. What was written is in the page: finish it yourself, or start again with a narrower brief.", { tone: "info", duration: 15_000 });
      } else setSaid(answer.message);
    } catch {
      setSaid(UNWRITTEN.message);
    }
    setBusy(null);
  };

  const fromTemplate = async (id: string) => {
    if (busy) return;
    setBusy(id);
    setSaid(null);
    const answer = await templateTextAction(pageId, id);
    if (answer.ok && answer.markdown !== undefined) apply(answer.markdown || "\n");
    else setSaid(answer.error ?? "That template could not be read just now.");
    setBusy(null);
  };

  return (
    <section className={styles.starter} aria-label="Ways to start this page">
      {ai && (
        <form
          className={styles.draft}
          onSubmit={(e) => {
            e.preventDefault();
            void draft();
          }}
        >
          <Input
            aria-label="What is this page for? An AI writes a first draft"
            placeholder="Draft it with AI: say what this page is for"
            leading={<Icon name="bot" />}
            maxLength={1000}
            value={brief}
            disabled={busy === "draft"}
            onValueChange={setBrief}
          />
          <Button type="submit" variant="primary" disabled={!brief.trim() || busy !== null}>
            {busy === "draft" ? "Writing…" : "Write a draft"}
          </Button>
        </form>
      )}
      {ai && (
        <p className={styles.note} role={busy === "draft" ? "status" : undefined}>
          {busy === "draft" ? "Writing the draft. This usually takes under a minute, and a long page up to two. Keep this page open." : "The draft uses what your library already says where it helps, and is yours to edit."}
        </p>
      )}
      <h2 className={styles.lead}>{ai ? "Or begin with an outline" : "Begin with an outline"}</h2>
      <ul className={styles.choices}>
        {templates.map((t) => (
          <li key={t.id}>
            <button type="button" className={styles.choice} disabled={busy !== null} onClick={() => void fromTemplate(t.id)}>
              <span className={styles.tile} aria-hidden><Icon name="layout-template" size={18} /></span>
              <b>{t.title}</b>
              <span>{t.from ? "The organisation's template" : "This space's template"}</span>
            </button>
          </li>
        ))}
        {outlinesBeside(templates).map((o) => (
          <li key={o.title}>
            <button type="button" className={styles.choice} disabled={busy !== null} onClick={() => apply(o.markdown)}>
              <span className={styles.tile} aria-hidden><Icon name={o.icon} size={18} /></span>
              <b>{o.title}</b>
              <span>{o.hint}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className={styles.note}>Or just start typing. Paste from Word or Google Docs and it keeps its headings, lists and tables.</p>
      {said && <p className={styles.said} role="alert">{said}</p>}
    </section>
  );
}
