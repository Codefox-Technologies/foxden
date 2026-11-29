"use client";

import { PhoneIncoming, Users, VolumeX } from "lucide-react";
import { useEffect, useState } from "react";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { clockText } from "./HoldDial";
import { OfferHistory, type LoadHistory } from "./CallerHistory";
import FennecContact from "../components/FennecContact";
import type { ContactView } from "@/lib/fennec/contact-view";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Kbd } from "@/packages/brand/react/Kbd";
import styles from "./Softphone.module.css";

/** `label` is the client's name; `callerNumber` the caller's number as people read it, null when there is none to show
 * (withheld), absent on a call the console made itself (the dial pad's, whose `label` is the number dialled). */
export type Offer = { interactionId: string; label: string | null; waitingSince: string; reattach: boolean; numberLabel: string | null; greeting: string | null;
  transfer: { fromName: string; note: string | null } | null; returned: { cause: "no-answer" | "refused" | "setup"; refused?: string | null } | null; callerNumber?: string | null;
  /** Stage 5b: a lead offered this caller to you (`assign`) or pulled it to her own console (`pull`); the priority they set. */
  assignment?: { kind: "assign" | "pull"; byName: string } | null; priority?: number;
  /** Stage 5c: a colleague wants to talk to you about their caller, who is on hold (a consult; accepted and declined as any offer). */
  consult?: { fromName: string; note: string | null } | null;
  /** Stage 9 (plan 06 P3): who Fennec has on the caller's number: one name, or a picker for several; no people when Fennec answered
   * nobody ("Not in Fennec"); null while there is no answer. */
  contact?: ContactView | null };

/** The time a caller has waited, ticking once a second inside the band only. */
function Waited({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return <span className={styles.waited} aria-live="off">waiting <b>{clockText(seconds)}</b></span>;
}

const acceptName = (offer: Offer) => `Accept ${offer.numberLabel || offer.label || "waiting caller"}`;
/** Who is calling, as the number line says it: the caller's number, never the client's name (plan 02 P1). */
export const callerText = (offer: Offer, fallback: string) =>
  offer.callerNumber !== undefined ? offer.callerNumber ?? "Number withheld" : offer.label || fallback;

/**
 * The ringing offer (direction A, `console-offer.html`): the Cape mark rings on the South African cadence beside the
 * line's name, huge; who called and which line; the greeting as a "Say" line; a slot under it for the caller's
 * history (`OfferHistory`, read once per offer); the ring tape; and Accept as the big accent key. The ringing itself — the sound, and
 * `data-ring` on this band, the status pill and the tape, all from one clock — is `useRinger`'s; this only draws.
 * Calm display and reduced motion (`calm`): no shake, ripple, wash or scrolling; the LED and the mark change state.
 */
export default function OfferBand({ offers, declining, calm, audible, soundOff, loadHistory, onAccept, onDecline }: {
  offers: Offer[];
  declining: string | null;
  calm: boolean;
  /** The ring is playing in the headset. */
  audible: boolean;
  /** No running audio to ring with (an automatic reconnect, no click yet). */
  soundOff: boolean;
  loadHistory: LoadHistory;
  onAccept: (offer: Offer) => void;
  onDecline: (offer: Offer) => void;
}) {
  const [first, ...rest] = offers;
  const line = first.numberLabel || "Unlabelled number";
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
            <p className={styles.incoming}>{first.consult ? <><Users size={17} aria-hidden /><span>Colleague asking</span></>
              : <><PhoneIncoming size={17} aria-hidden /><span>Incoming call</span><Waited since={first.waitingSince} /></>}</p>
            <h2 className={styles.offerLine} data-long={line.length > 22 || undefined}>{line}</h2>
            <p className={styles.who}><FennecContact contact={first.contact} />
              <span className={styles.whoNum} data-caller-number title={first.label ?? undefined}>{callerText(first, "Waiting caller")}</span>
              <span className={styles.whoLine}>called your {first.numberLabel ? `${first.numberLabel} line` : "line"}</span></p>
            {(first.transfer || first.returned || first.assignment || !!first.priority || first.consult) && <p className={styles.handover} data-consult-offer={first.consult ? "" : undefined}>
              {first.consult && <Chip tone="info">{first.consult.fromName} wants to talk to you about a caller (on hold)</Chip>}
              {first.assignment?.kind === "assign" && <Chip tone="info">{first.assignment.byName} sent this caller to you</Chip>}
              {!!first.priority && <Chip tone={first.priority >= 100 ? "danger" : "warning"}>{first.priority >= 100 ? "Urgent" : "High priority"}</Chip>}
              {first.transfer && <Chip>Transferred by {first.transfer.fromName}</Chip>}
              {first.returned && <Chip tone="info">Transfer not answered: the caller is back with you</Chip>}
              {first.transfer?.note && <q className={styles.handNote}>{first.transfer.note}</q>}
              {first.consult?.note && <q className={styles.handNote}>{first.consult.note}</q>}
            </p>}
          </div>
        </div>
        {/* Stage 5c: on a consult she talks to her colleague first; the caller is on hold and hears none of it. */}
        {first.consult ? <div className={styles.say}><small>First</small><p className={styles.greeting}>You talk to {first.consult.fromName}. The caller is on hold and can’t hear you.</p></div>
          : <div className={styles.say}><small>Say</small><p className={styles.greeting}>{first.greeting ?? "No greeting set"}</p></div>}
        {/* The caller's history, under the greeting line; the band keeps room for it at 1366×768. */}
        <div className={styles.historySlot} data-history-slot><OfferHistory interactionId={first.interactionId} load={loadHistory} calm={calm} /></div>
        <div className={styles.ringtape} data-sound={audible ? "on" : soundOff ? "off" : undefined}>
          <p className={styles.ringLabel}>{soundOff ? <><VolumeX size={15} aria-hidden />Ring sound is off until you click the console</> : "Ringing in your headset"}</p>
          <div className={styles.tape} aria-hidden><span className={styles.tapeStrip} data-ringtape /><span className={styles.tapeHead} data-ringer /></div>
        </div>
        <div className={styles.offerActions}>
          <Button variant="primary" size="touch" className={styles.acceptKey} disabled={declining !== null} onClick={() => onAccept(first)} aria-label={acceptName(first)}
            leading={<PhoneIncoming aria-hidden />} trailing={<Kbd aria-hidden>A</Kbd>}>Accept</Button>
          <Button size="touch" className={styles.declineKey} disabled={declining !== null} onClick={() => onDecline(first)}>Decline</Button>
        </div>
      </li>
      {rest.map(offer => <li className={styles.offerMore} key={offer.interactionId}>
        <span className={styles.moreWho}><b>{offer.numberLabel || "Unlabelled number"}</b><FennecContact contact={offer.contact} compact /><span>{callerText(offer, "Waiting caller")}</span>
          {offer.transfer && <Chip>Transferred by {offer.transfer.fromName}</Chip>}
          {offer.consult && <Chip tone="info">{offer.consult.fromName} wants to talk</Chip>}</span>
        <Waited since={offer.waitingSince} />
        <Button variant="primary" disabled={declining !== null} onClick={() => onAccept(offer)} aria-label={acceptName(offer)}>Accept</Button>
        <Button disabled={declining !== null} onClick={() => onDecline(offer)}>Decline</Button>
      </li>)}
    </ul></div>
  </div>;
}
