"use client";

import NextLink from "next/link";
import { useEffect, useState } from "react";
import { Card } from "@/packages/brand/react/controls";
import { Figure } from "@/packages/brand/react/Figures";
import { Skeleton } from "@/packages/brand/react/Skeleton";
import { useCallbackCount } from "../worklist/callback-count";
import { useWorklistCounts } from "../worklist/worklist-count";
import { waitingWords } from "../worklist/follow-words";
import styles from "./Waiting.module.css";

/** Unknown draws a placeholder, never a stale or made-up number. */
export default function WaitingForYou() {
  const open = useWorklistCounts();
  const due = useCallbackCount();
  const [slow, setSlow] = useState(false);
  const unknown = open === null || due === null;
  useEffect(() => {
    if (!unknown) { setSlow(false); return; }
    const timer = setTimeout(() => setSlow(true), 15_000);
    return () => clearTimeout(timer);
  }, [unknown]);
  return <Card role="region" aria-label="Waiting for you" className={styles.day} title="Waiting for you"
    subtitle={open && due !== null ? waitingWords(open.missed, open.voicemail, due) : "Calls to return, from Follow-ups."}>
    <div className={styles.figures}>
      {open === null ? !slow && <><Placeholder name={150} /><Placeholder name={110} /></>
        : <>
          <Figure name="Missed calls" value={open.missed} unit="to return" href="/worklist?tab=missed"
            tone={open.missed ? "attention" : "plain"} detail="Callers who didn’t reach anyone, oldest first." />
          <Figure name="Voicemails" value={open.voicemail} unit="to listen to" href="/worklist?tab=voicemail"
            tone={open.voicemail ? "attention" : "plain"} detail="Messages callers left, oldest first." />
        </>}
      {due === null ? !slow && <Placeholder name={110} />
        : <Figure name="Callbacks due" value={due} unit="to make" href="/worklist?tab=callbacks" tone={due ? "attention" : "plain"}
          detail="Calls you or your team promised, due now." />}
    </div>
    {unknown && slow && <p className={styles.failed} role="note">Couldn’t count them just now: this is tried again by itself. <NextLink href="/worklist">Open Follow-ups</NextLink></p>}
  </Card>;
}

const Placeholder = ({ name }: { name: number }) =>
  <div className={styles.skel} aria-hidden><Skeleton width={name} height={12} /><Skeleton width={40} height={24} /></div>;
