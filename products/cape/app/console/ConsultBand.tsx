"use client";

import { PhoneOutgoing, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { consultLine, consultOpen, type ConsultView } from "./consult";
import styles from "./Softphone.module.css";

/**
 * Stage 5c: the consult's line inside the call card, under who is calling (direction A: a slim band in the card, never a
 * dialog). Open: who this console is talking to and what the caller hears; the colleague's note. Over, while this console
 * is still on the call: how it ended ("Priya didn't answer. The caller is still on hold — press Resume"). A polite live
 * region with no role — the console keeps one `role=status` (the phase pill) and a healthy consult raises no alert. The
 * one countdown (the originator's line dropped: the call passes at `ownerLostUntil`) ticks here only, and is not announced.
 */
export default function ConsultBand({ view }: { view: ConsultView }) {
  const counting = consultOpen(view) && !!view.ownerLostUntil;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!counting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);
  const line = consultLine(view, now);
  if (!line) return null;
  const tone = consultOpen(view) ? (view.ownerLostUntil ? "warn" : view.state === "holding" ? "holding" : view.state === "conferenced" ? "three" : "open") : view.state === "failed" ? "failed" : "done";
  // The countdown's digits are drawn apart from the words, so the live region says the sentence once, not every second.
  const split = counting ? /^(.*) (\d+:\d\d) left\.$/.exec(line) : null;
  const [words, digits] = split ? [split[1], split[2]] : [line, ""];
  // Stage 5f: an outside number wears the phone mark, and says whether it is still calling or already ringing.
  const outside = view.targetKind === "external";
  return <div className={styles.consultBand} data-consult-state={view.state} data-consult-role={view.role} data-consult-kind={view.targetKind} data-tone={tone}
    data-alerting={outside && view.alerting ? "" : undefined}>
    <span className={styles.consultMark} aria-hidden>{outside ? <PhoneOutgoing /> : <Users />}</span>
    <p className={styles.consultLine} aria-live="polite">{words}{digits && <> <b className={styles.consultCount} aria-hidden>{digits}</b><span aria-hidden> left</span></>}</p>
    {consultOpen(view) && view.note && <q className={styles.consultNote}>{view.note}</q>}
  </div>;
}
