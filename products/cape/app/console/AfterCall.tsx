"use client";

import type { CSSProperties, ReactNode } from "react";
import type { CallOutcomeSet } from "@/lib/campaigns/types";
import { Button } from "@/packages/brand/react/controls";
import { Radio, RadioCards } from "@/packages/brand/react/Choice";
import { Field } from "@/packages/brand/react/Form";
import { Textarea } from "@/packages/brand/react/inputs";
import { Kbd } from "@/packages/brand/react/Kbd";
import { Dot } from "@/packages/brand/react/Marks";
import { Alert } from "@/packages/brand/react/Notice";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import type { WrapupKey } from "./outcome-keys";
import styles from "./Softphone.module.css";
import aiDraftStyles from "./AiDraft.module.css";

function OutcomeKey({ k, start, span }: { k: WrapupKey; start: number; span: number }) {
  return <>
    {k.caption && <span className={styles.outcomeGroup} data-group={k.group} aria-hidden style={{ "--col": start, "--span": span } as CSSProperties}>{k.caption}</span>}
    <Radio value={k.code} className={`fx-radio-card ${styles.outcome}`} label={<>{k.key && <><Kbd>{k.key}</Kbd>{" "}</>}{k.label}</>} />
  </>;
}

export default function AfterCall(props: {
  /** Who it was (a `CallerName`), or null when not known after a reload. */
  caller: ReactNode;
  facts: string | null;
  /** The call's sound in words ("You talked 55% of the time. Held once, 0:40."), or null. */
  sound: string | null;
  pendingOffline: boolean;
  wrapNote: string | null;
  set: CallOutcomeSet | null;
  keys: WrapupKey[];
  outcome: string;
  onOutcome: (code: string) => void;
  saving: boolean;
  note: string;
  onNote: (note: string) => void;
  summaryKey: ReactNode;
  draft: ReactNode;
  followUp: ReactNode;
  saveBlocked: boolean;
  /** The engine refused this call's notes as not hers (she never joined). */
  onDiscard: (() => void) | null;
  onSkip: () => void;
  skipping: boolean;
  onSubmit: () => void;
}) {
  const { set, keys, saving } = props;
  const kind = set?.builtin === "outbound-p2" ? "outbound" : set?.builtin === "provisional-m1" ? "inbound" : "custom";
  const starts = new Map<string, number>(); keys.forEach((k, i) => { if (!starts.has(k.group)) starts.set(k.group, i + 1); });
  const keyRange = keys.filter(k => k.key).map(k => k.key);
  return <form className={styles.after} aria-label="After the call" onSubmit={event => { event.preventDefault(); props.onSubmit(); }}>
    <div className={styles.wrapHead}>
      <div className={styles.wrapWho}>
        <p className={styles.callKicker} data-tone="wrap"><Dot />Call ended</p>
        <h2 className={styles.wrapTitle}>After the call</h2>
        <div className={styles.wrapCaller}>{props.caller}</div>
        {props.facts && <p className={styles.secondary}>{props.facts}</p>}
        {props.sound && <p className={styles.secondary}>{props.sound}</p>}
      </div>
      <p className={styles.wrapLead}>{props.pendingOffline ? "Save or skip to finish your shift. No more calls will ring." : "Choose what happened, then save. Or skip if there is nothing to note."}</p>
      {props.wrapNote && <Alert tone="info" size="sm" role="note" live="off" className={styles.wrapNote} data-wrap-note>{props.wrapNote}</Alert>}
    </div>

    {/* An outbound call's own set not read yet draws placeholders, never keys from a guess. */}
    {!set ? <div className={styles.outcomes} aria-busy="true" data-outcomes-loading><span className={styles.srOnly}>Loading what can happen on this call…</span>
      {[0, 1, 2, 3, 4].map(i => <Skeleton key={i} className={styles.outcomeSkel} />)}</div>
      : <RadioCards className={styles.outcomes} disabled={saving} data-set={kind} data-wrap={kind === "custom" && keys.length > 7 || undefined}
        style={kind === "custom" ? { "--keys": Math.min(keys.length, 7) } as CSSProperties : undefined} name="outcome"
        legend={<>What happened{keyRange.length > 1 && <span className={styles.legendHint}> (keys {keyRange[0]} to {keyRange[keyRange.length - 1]})</span>}</>}
        value={props.outcome} onValueChange={props.onOutcome}>
        {keys.map(k => <OutcomeKey key={k.code} k={k} start={starts.get(k.group)!} span={keys.filter(x => x.group === k.group).length} />)}
      </RadioCards>}

    <div className={styles.afterSection}>
      {props.draft ? <div className={aiDraftStyles.noteRow}>
        <div className={aiDraftStyles.noteCol}>
          <div className={aiDraftStyles.noteHead}><label className="fx-label" htmlFor="wrapup-note">Notes (optional)</label>{props.summaryKey}</div>
          <Textarea id="wrapup-note" maxLength={500} rows={3} showCount value={props.note} disabled={saving} onValueChange={props.onNote} />
        </div>
        {props.draft}
      </div>
      : <Field label="Notes (optional)" className={styles.note}>
        <Textarea maxLength={500} rows={3} showCount value={props.note} disabled={saving} onValueChange={props.onNote} /></Field>}
    </div>

    {props.followUp && <section className={styles.afterSection} aria-labelledby="after-follow-up">
      <h3 id="after-follow-up" className={styles.afterHead}>Follow-up</h3>
      {props.followUp}
    </section>}


    <div className={styles.wrapActions}>
      {props.saveBlocked && !saving && <p className={styles.secondary}>{props.outcome ? "Fix the callback time above to save." : "Choose what happened to save."}</p>}
      <span className={styles.wrapButtons}>
        {props.onDiscard && <Button type="button" size="touch" disabled={saving} onClick={props.onDiscard}>Discard these notes</Button>}
        {!props.onDiscard && <Button type="button" size="touch" disabled={saving} onClick={props.onSkip} data-skip>
          {props.skipping ? "Skipping…" : props.pendingOffline ? "Skip and go offline" : "Skip"}</Button>}
        <Button variant="primary" size="touch" type="submit" className={styles.saveKey} disabled={props.saveBlocked || saving}>
          {saving && !props.skipping ? "Saving…" : props.pendingOffline ? "Save and go offline" : "Save and take the next call"}</Button>
      </span>
    </div>
  </form>;
}
