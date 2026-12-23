"use client";

import { PhoneOutgoing, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { consultLine, consultOpen, type ConsultView } from "./consult";
import styles from "./Softphone.module.css";

/**
 * A polite live region with no role: the console keeps one `role=status` (the phase pill). The countdown to `ownerLostUntil`
 * ticks here only, and is not announced.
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
  const outside = view.targetKind === "external";
  return <div className={styles.consultBand} data-consult-state={view.state} data-consult-role={view.role} data-consult-kind={view.targetKind} data-tone={tone}
    data-alerting={outside && view.alerting ? "" : undefined}>
    <span className={styles.consultMark} aria-hidden>{outside ? <PhoneOutgoing /> : <Users />}</span>
    <p className={styles.consultLine} aria-live="polite">{words}{digits && <> <b className={styles.consultCount} aria-hidden>{digits}</b><span aria-hidden> left</span></>}</p>
    {consultOpen(view) && view.note && <q className={styles.consultNote}>{view.note}</q>}
  </div>;
}
