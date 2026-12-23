"use client";

import { useEffect, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import type { AskResult } from "@/lib/ask/answer";
import { readAskStream } from "@/lib/ask/wire";
import type { LinkEnd } from "@/lib/links/queries";
import { Button, Input } from "@/packages/brand/react/controls";
import { EmptyState } from "@/packages/brand/react/feedback";
import { toastError } from "@/packages/brand/react/Toaster";
import { Answer, Reading } from "./Answer";
import styles from "./ask.module.css";

export interface Turn {
  question: string;
  reading: { pages: LinkEnd[]; flagged: LinkEnd[] } | null;
  result: AskResult | null;
}

const UNREACHABLE: AskResult = { type: "refused", reason: "unavailable", message: "Ask could not be reached just now. Try again in a minute." };

async function asking(body: unknown, onReading: (r: Turn["reading"]) => void): Promise<AskResult> {
  const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok || !res.body) return UNREACHABLE;
  return readAskStream(res.body, onReading, UNREACHABLE);
}

/**
 * A follow-up sends the earlier questions only. The conversation lives here and nowhere else until the
 * reader saves an answer as a page.
 */
export function AskPanel({
  spaceId,
  scopeName,
  initial,
  asked = false,
  turns,
  setTurns,
}: {
  spaceId: string | null;
  scopeName: string;
  initial?: string;
  asked?: boolean;
  turns: Turn[];
  setTurns: Dispatch<SetStateAction<Turn[]>>;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (asked && initial?.trim() && turns.length === 0) form.current?.requestSubmit();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const last = turns.at(-1);
  useEffect(() => {
    if (turns.length) end.current?.scrollIntoView({ block: "end" });
  }, [turns.length, last?.reading, last?.result]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const field = input.current!;
    const question = field.value.trim();
    if (!question || busy) return;
    const earlier = turns.map((t) => t.question);
    const at = turns.length;
    const update = (patch: Partial<Turn>) => setTurns((all) => all.map((t, i) => (i === at ? { ...t, ...patch } : t)));
    setTurns((all) => [...all, { question, reading: null, result: null }]);
    field.value = "";
    setBusy(true);
    setStatus("Asking…");
    let result: AskResult;
    try {
      result = await asking({ question, earlier, spaceId }, (reading) => {
        update({ reading });
        setStatus(reading && reading.pages.length ? `Reading ${reading.pages.length} ${reading.pages.length === 1 ? "page" : "pages"}…` : "Looking for pages…");
      });
    } catch {
      result = UNREACHABLE;
    }
    update({ result });
    if (result.type === "refused") toastError("Ask did not answer", new Error(result.message));
    setBusy(false);
    setStatus(result.type === "answer" ? `Answered, with ${result.claims.length} ${result.claims.length === 1 ? "point" : "points"}.` : result.message);
    field.focus();
  };

  return (
    <div className={styles.body}>
      <div className={styles.talk}>
        {turns.length === 0 ? (
          <EmptyState
            bare
            moment="waiting"
            headingLevel={3}
            title="What do you want to know?"
            hint={`Ask in a full sentence, the way you would ask a colleague. Ask reads the pages you can open${spaceId ? ` in ${scopeName}` : ""} and answers only from them, with each point linked to the passage it came from.`}
          />
        ) : (
          <ol className={styles.turns} aria-label="Questions and answers">
            {turns.map((t, i) => (
              <li key={i} className={styles.turn}>
                <h3 className={styles.question}>{t.question}</h3>
                {t.result ? <Answer question={t.question} result={t.result} /> : <Reading pages={t.reading?.pages ?? []} flagged={t.reading?.flagged ?? []} />}
              </li>
            ))}
          </ol>
        )}
        <div ref={end} />
      </div>
      <p role="status" className="fx-sr-only">
        {status}
      </p>
      <div className={styles.foot}>
        <form ref={form} className={styles.form} onSubmit={submit} aria-label="Ask a question">
          <Input ref={input} name="question" aria-label={turns.length ? "Ask a follow-up" : "Your question"} placeholder={turns.length ? "Ask a follow-up" : "Ask a question"} autoComplete="off" maxLength={1000} defaultValue={initial} data-autofocus required />
          <Button type="submit" variant="primary" loading={busy} loadingLabel="Asking…">
            Ask
          </Button>
        </form>
        <p className={styles.note}>Written by AI, only from pages you can open. Check what it cites.</p>
      </div>
    </div>
  );
}
