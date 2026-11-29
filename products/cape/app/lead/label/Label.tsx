"use client";
import { useState } from "react";
import { ApiError, errorMessage, request, toastFailure, useResource } from "../../admin/ui";
import { toast } from "@/packages/brand/react/Toaster";
import { EmptyState, LoadFailed } from "../../components/States";
import type { LabelCall } from "@/lib/ai/draft-types";
import { mergeLanes, parts } from "../../calls/transcript-sync";
import { clock } from "../../calls/waveform";
import styles from "./Label.module.css";
import { HeadBand } from "@/packages/brand/react/Frame";
import { PageHeader } from "@/packages/brand/react/feedback";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Button } from "@/packages/brand/react/controls";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Transcript, Utterance } from "@/packages/brand/react/Transcript";
import { Loading as Wait, Skeleton, SkeletonText } from "@/packages/brand/react/Skeleton";
import { formatDateTime } from "@codefox/shared/format/index.ts";

const LANES = { customer: "Customer", agent: "Agent" } as const;

/**
 * "Label outcomes (blind)" (plan 05 A2/A4, §2.5): a lead reads one call's transcript — only that — and says how it
 * ended. The AI's summary and suggestion, the outcome the agent saved and who took the call are never sent to this
 * page; calls the lead took are never offered. These labels are what the outcome hint is measured against before the
 * wrap-up may ever pre-select it (`scripts/ai-eval/outcome-acceptance.ts`).
 */
export default function Label() {
  const next = useResource<{ call: LabelCall | null; done: { mine: number; total: number } }>("/api/lead/labels/next");
  const [choice, setChoice] = useState("");
  const [saving, setSaving] = useState(false);
  const call = next.data?.call ?? null;

  async function save() {
    if (!call || !choice || saving) return;
    setSaving(true);
    try {
      await request("/api/lead/labels", "POST", { interactionId: call.interactionId, transcriptId: call.transcriptId, outcome: choice });
      setChoice("");
      toast("Label saved", { tone: "success", description: "Here is the next call." });
      next.refresh();
    } catch (saveError) {
      // Review F5 (M5): saved already (another tab, a double press): nothing is lost — on to the next call, said.
      if (saveError instanceof ApiError && saveError.code === "already_labelled") { setChoice(""); toast("You had already labelled that call. Here is the next one."); next.refresh(); }
      else toastFailure("Label not saved", saveError);
    }
    finally { setSaving(false); }
  }

  const done = next.data?.done;
  const refused = next.error instanceof ApiError ? next.error.status : null;
  const counts = done ? <p className={styles.counts}><b>{done.mine}</b> labelled by you<span aria-hidden>·</span><b>{done.total}</b> by the team</p>
    : !next.error ? <Skeleton width={230} height={18} /> : undefined;
  return <main className="fx-page">
    <HeadBand composition="workspace" maxWidth={1180}>
      <PageHeader back={{ href: "/lead", label: "Team" }} title="Label outcomes (blind)"
        description="Read the call and choose how it ended. You won’t see the AI’s suggestion or the agent’s outcome; that is what makes your label count."
        actions={counts} />
    </HeadBand>
    <div className={styles.body}>
    {!next.data ? (next.error ? <LoadFailed message={<>{errorMessage(next.error)}{refused === 401 && <> <a href="/login">Sign in</a></>}</>}
        onRetry={refused === 401 || refused === 403 ? undefined : next.refresh} /> : <Wait label="Loading the next call"><div className={styles.layout}>
        <div className="fx-card"><CardBody><Skeleton width={180} height={13} /><div style={{ marginTop: 16 }}><SkeletonText lines={8} /></div></CardBody></div>
        <div className="fx-card"><CardBody><Skeleton width={160} height={16} />{[0, 1, 2, 3].map(i => <Skeleton key={i} height={44} style={{ marginTop: 10 }} />)}</CardBody></div>
      </div></Wait>)
      : !call
      ? <EmptyState title="Nothing to label right now" hint="Every summarised call you didn’t take has your label. New ones appear as calls are summarised." />
      : <form className={styles.layout} onSubmit={event => { event.preventDefault(); void save(); }}>
        <section className="fx-card" aria-label="Call transcript">
          <CardHeader title={call.direction === "outbound" ? "Outbound call" : "Inbound call"}
            aside={<><time dateTime={call.startedAt}>{formatDateTime(call.startedAt, { zone: true })}</time>
              {call.durationMs !== null && <> · <span className={styles.mono}>{clock(call.durationMs)}</span></>}</>} />
          <div className={styles.lines}><Transcript>{mergeLanes(call.lanes).map((line, i, all) => <Utterance key={line.index} at={line.startMs / 1000}
            speaker={{ id: line.lane, name: LANES[line.lane] }} continued={i > 0 && all[i - 1].lane === line.lane} data-lane={line.lane}>
            {parts(line.text, "").map((p, j) => <span key={j} className={p.kind === "removed" ? styles.removed : undefined}>{p.text}</span>)}</Utterance>)}</Transcript></div>
        </section>
        <aside className={`fx-card ${styles.side}`}><CardBody>
          <fieldset className={styles.plain} disabled={saving}>
            <RadioCards legend="How did this call end?" value={choice} onValueChange={setChoice}
              options={[...call.outcomes, { value: "unclear", label: "Can’t tell from the transcript", description: "The words alone don’t say how it ended" }]} />
          </fieldset>
          <Button type="submit" variant="primary" disabled={!choice || saving}>{saving ? "Saving…" : "Save and next"}</Button>
          <p className={styles.small}>Labels are kept with the call. Saving shows the next call you didn’t take.</p>
        </CardBody></aside>
      </form>}
    </div>
  </main>;
}
