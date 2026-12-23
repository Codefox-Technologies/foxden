"use client";

import { PhoneIncoming, Users, VolumeX } from "lucide-react";
import { useEffect, useState } from "react";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { clockText } from "./HoldDial";
import { OfferHistory, type LoadHistory } from "./CallerHistory";
import FennecContact from "../components/FennecContact";
import CallerName from "./CallerName";
import { WorthKnowing } from "../components/FennecLead";
import { returnedWords } from "./refusals";
import type { ContactView } from "@/lib/fennec/contact-view";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Kbd } from "@/packages/brand/react/Kbd";
import styles from "./Softphone.module.css";

/** `label` is the client's name; `callerNumber` the caller's number as people read it, null when there is none to show
 * (withheld), absent on a call the console made itself (the dial pad's, whose `label` is the number dialled). */
export type Offer = { interactionId: string; label: string | null; waitingSince: string; reattach: boolean; numberLabel: string | null; greeting: string | null;
  transfer: { fromName: string; note: string | null } | null; returned: { cause: "no-answer" | "refused" | "setup"; refused?: string | null } | null; callerNumber?: string | null;
  assignment?: { kind: "assign" | "pull"; byName: string } | null; priority?: number;
  consult?: { fromName: string; note: string | null } | null;
  /** No people when Fennec answered nobody; null while there is no answer. */
  contact?: ContactView | null };

function Waited({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return <span className={styles.waited} aria-live="off">waiting <b>{clockText(seconds)}</b></span>;
}

const acceptName = (offer: Offer) => `Answer ${offer.numberLabel || offer.label || "waiting caller"}`;
export const callerText = (offer: Offer, fallback: string) =>
  offer.callerNumber !== undefined ? offer.callerNumber ?? "Number withheld" : offer.label || fallback;
export const rangWords = (offer: Pick<Offer, "numberLabel">) => offer.numberLabel ? `Rang your ${offer.numberLabel} number` : "Rang one of your numbers";

/**
 * Draws only: the sound and `data-ring` are `useRinger`'s, from one clock. Reduced motion (`calm`): the mark changes state,
 * with no shake, ripple or wash.
 */
export default function OfferBand({ offers, declining, calm, audible, soundOff, loadHistory, onAccept, onDecline }: {
  offers: Offer[];
  declining: string | null;
  calm: boolean;
  audible: boolean;
  /** No running audio to ring with (an automatic reconnect, no click yet). */
  soundOff: boolean;
  loadHistory: LoadHistory;
  onAccept: (offer: Offer) => void;
  onDecline: (offer: Offer) => void;
}) {
  const [first, ...rest] = offers;
  return <div className={styles.offerBand} data-ringer data-calm={calm || undefined}>
    <div className={styles.flash} aria-hidden />
    <div aria-live="assertive" aria-relevant="additions removals"><ul className={styles.offers}>
      <li className={styles.offer} key={first.interactionId}>
        <div className={styles.offerTop}>
          <div className={styles.ringer} aria-hidden>
            <span className={styles.ripple} data-ripple /><span className={styles.ripple} data-ripple />
            <span className={styles.disc} data-shake><ProductMark app="cape" size={84} /></span>
          </div>
          <div className={styles.offerWho}>
            <p className={styles.incoming}>{first.consult ? <><Users size={17} aria-hidden /><span>A colleague is asking for you</span></>
              : <><PhoneIncoming size={17} aria-hidden /><span>Someone is calling</span><Waited since={first.waitingSince} /></>}</p>
            {first.consult ? <h2 className={styles.callerBig}>{first.consult.fromName}</h2>
              : <CallerName number={first.callerNumber !== undefined ? first.callerNumber : first.label} fennec={first.contact} fallback="Waiting caller" />}
            <p className={styles.rang}>{first.consult ? "About a caller of theirs, who is on hold" : rangWords(first)}</p>
            {(first.transfer || first.returned || first.assignment || !!first.priority || first.consult) && <p className={styles.handover} data-consult-offer={first.consult ? "" : undefined}>
              {first.consult && <Chip tone="info">{first.consult.fromName} wants to talk to you about a caller</Chip>}
              {first.assignment?.kind === "assign" && <Chip tone="info">{first.assignment.byName} sent this caller to you</Chip>}
              {!!first.priority && <Chip tone={first.priority >= 100 ? "danger" : "warning"}>{first.priority >= 100 ? "Urgent" : "High priority"}</Chip>}
              {first.transfer && <Chip>Transferred by {first.transfer.fromName}</Chip>}
              {first.returned && <Chip tone="info">{returnedWords(first.returned)}</Chip>}
              {first.transfer?.note && <q className={styles.handNote}>{first.transfer.note}</q>}
              {first.consult?.note && <q className={styles.handNote}>{first.consult.note}</q>}
            </p>}
          </div>
        </div>
        {first.consult ? <div className={styles.say}><small>First</small><p className={styles.greeting}>You talk to {first.consult.fromName}. Their caller is on hold and can’t hear you.</p></div>
          : first.greeting && <div className={styles.say}><small>Say</small><p className={styles.greeting}>{first.greeting}</p></div>}
        {!first.consult && <div className={styles.historySlot} data-history-slot><OfferHistory interactionId={first.interactionId} load={loadHistory} calm={calm} /></div>}
        <div className={styles.offerActions}>
          <Button variant="primary" size="touch" className={styles.acceptKey} disabled={declining !== null} onClick={() => onAccept(first)} aria-label={acceptName(first)}
            leading={<PhoneIncoming aria-hidden />} trailing={<Kbd aria-hidden>A</Kbd>}>Answer</Button>
          <Button size="touch" className={styles.declineKey} disabled={declining !== null} onClick={() => onDecline(first)}>Decline</Button>
        </div>
        <p className={styles.ringLabel} data-sound={audible ? "on" : soundOff ? "off" : undefined}>{soundOff
          ? <><VolumeX size={15} aria-hidden />The ring sound is off until you click anywhere on this page</> : "Ringing in your headset"}</p>
        {/* Under the keys, because it arrives after them: nothing may move Answer from under her pointer. */}
        {!first.consult && first.contact?.people.length === 1 && <div className={styles.offerKnow}><WorthKnowing callId={first.interactionId} /></div>}
      </li>
      {rest.map(offer => <li className={styles.offerMore} key={offer.interactionId}>
        <span className={styles.moreWho}><b>{offer.consult ? offer.consult.fromName : callerText(offer, "Waiting caller")}</b><FennecContact contact={offer.contact} compact />
          <span>{offer.consult ? "wants to talk to you" : rangWords(offer)}</span>
          {offer.transfer && <Chip>Transferred by {offer.transfer.fromName}</Chip>}</span>
        <Waited since={offer.waitingSince} />
        <Button variant="primary" disabled={declining !== null} onClick={() => onAccept(offer)} aria-label={acceptName(offer)}>Answer</Button>
        <Button disabled={declining !== null} onClick={() => onDecline(offer)}>Decline</Button>
      </li>)}
    </ul></div>
  </div>;
}
