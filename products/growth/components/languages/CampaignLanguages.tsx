"use client";

import { useState } from "react";
import NextLink from "next/link";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf } from "@/components/shell/answers";
import { Button, buttonClass, Chip } from "@/packages/brand/react/controls";
import { SectionHead } from "@/packages/brand/react/Frame";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { LANGUAGES_COPY } from "@/lib/languages/words";
import { Translate } from "./Translate";
import "./languages.css";

export interface CampaignLanguageRow {
  code: string;
  label: string;
  state: "none" | "draft" | "ready";
  /** Left out where nobody can say yet (a journey's email). */
  readers?: number;
  /** Its words were last written by a tool. */
  byTool: boolean;
  /** Ready, and the email changed after it was read (a finding, never a stop). */
  older?: boolean;
}

/** A draft never rides: only a translation a person read and marked ready. */
export function CampaignLanguages({
  id,
  rows,
  line,
  studio,
  start,
  remove,
  writeAt = `/campaigns/${id}/write`,
  primary = true,
  subtitle = "Each reader gets their own language's email where a ready translation rides, and this one otherwise. Open a translation to read it: only a person marks it ready, there.",
}: {
  id: string;
  rows: CampaignLanguageRow[];
  line: string | null;
  studio: boolean;
  /** Its own editor for a journey's email; `?language=` is added. */
  writeAt?: string;
  /** False beside an editor that has its own primary act. */
  primary?: boolean;
  subtitle?: string;
  start: (prev: ActionState, form: FormData) => Promise<ActionState>;
  remove: (language: string) => Promise<ActionState>;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  async function run(key: string, act: () => Promise<ActionState>) {
    setBusy(key);
    try {
      const done = await answerOf(act());
      if (done.error) toastError("That did not change", done.error);
      else {
        toast(done.notice ?? "Saved.", { tone: "success" });
        router.refresh();
      }
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className="growth-stack">
      <SectionHead title="Languages" />
      <div className="growth-muted">{subtitle}</div>
      {line ? <div>{line}</div> : null}
      <ul className="growth-translations" aria-label="Languages">
        {rows.map((r) => (
          <li key={r.code} className="growth-translation-row">
            <span className="growth-stack-tight">
              <strong>{r.label}</strong>
              {r.readers === undefined ? null : <span className="growth-muted">{r.readers === 1 ? "1 reader said it" : `${r.readers} readers said it`}</span>}
            </span>
            <span className="growth-actions">
              <Chip size="sm" tone={r.state === "ready" ? "success" : r.state === "draft" ? "warning" : "neutral"}>
                {r.state === "ready" ? "Ready" : r.state === "draft" ? "Draft" : "No translation"}
              </Chip>
              {r.older ? (
                <Chip size="sm" tone="warning">
                  {LANGUAGES_COPY.olderChip}
                </Chip>
              ) : null}
              {r.state !== "none" && r.byTool ? (
                <Chip size="sm" tone="neutral">
                  Written by a tool
                </Chip>
              ) : null}
              {r.state === "none" ? (
                <Translate what="this email" options={[{ code: r.code, label: r.label }]} studio={studio} run={start} />
              ) : (
                <>
                  <NextLink className={buttonClass({ variant: r.state === "ready" || !primary ? "secondary" : "primary", size: "sm" })} href={`${writeAt}?language=${r.code}`}>
                    {r.state === "ready" ? "Open" : "Read and mark ready"}
                  </NextLink>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={busy === `remove:${r.code}`}
                    onClick={async () => {
                      // Removing cannot be undone, a ready translation's words included: asked first.
                      const ok = await confirm(LANGUAGES_COPY.removeTranslation(r.label.replace(/ \(.*\)$/, ""), r.state === "ready"));
                      if (ok) await run(`remove:${r.code}`, () => remove(r.code));
                    }}
                  >
                    Remove
                  </Button>
                </>
              )}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
