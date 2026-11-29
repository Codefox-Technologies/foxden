"use client";

import { useState } from "react";
import { buttonClass } from "@brand/react/controls";
import { toastError } from "@brand/react/toast-store";
import { CopilotMarkdown } from "@/components/copilot/markdown";

/**
 * The Profile's text: the first window the page drew, and the rest a window
 * at a time when somebody asks for it (the risk review: the
 * whole text was drawn on every view of the company).
 */
export function ProfileText({ versionId, first, totalChars, more }: { versionId: string; first: string; totalChars: number; more: boolean }) {
  const [text, setText] = useState(first);
  const [next, setNext] = useState<number | null>(more ? first.length : null);
  const [busy, setBusy] = useState(false);

  async function readMore() {
    if (next === null) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/client-documents/${encodeURIComponent(versionId)}/text?offset=${next}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`The rest of the profile could not be read (${res.status}).`);
      const page = (await res.json()) as { text: string; more: boolean; nextOffset: number | null };
      setText((t) => t + page.text);
      setNext(page.more ? page.nextOffset : null);
    } catch (err) {
      toastError("Could not read the rest", err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <CopilotMarkdown text={text} />
      {next !== null ? (
        <button type="button" className={buttonClass({ size: "sm", variant: "secondary" }) + " mt-3"} disabled={busy} onClick={readMore}>
          {busy ? "Reading…" : `Show more (${(totalChars - next).toLocaleString("en-GB")} more characters)`}
        </button>
      ) : null}
    </>
  );
}
