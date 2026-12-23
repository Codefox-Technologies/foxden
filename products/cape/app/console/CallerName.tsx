"use client";

import NextLink from "next/link";
import { useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { ContactDialog } from "../contacts/ContactDialog";
import { callerNameFrom, type ContactView } from "@/lib/fennec/contact-view";
import { useContactLookup } from "../contacts/ContactName";
import { useContactHref, useOwnContacts } from "../contacts/own-contacts";
import FennecContact from "../components/FennecContact";
import { AddLeadButton, useCallFennec, WorthKnowing } from "../components/FennecLead";
import styles from "./Softphone.module.css";

/**
 * Who is on the line, as large as the screen allows: the one person Fennec has on this number, else the contact saved
 * in Cape, else the number itself (or "Number withheld"). Under it, the number when a name took its place, and
 * Fennec's record when there is one. One lookup per number (`useContactLookup`); until it answers the number shows, so
 * the name never waits on it. `as` is the heading level the screen needs. With the call (`callId`), a caller Fennec has
 * nobody for can be added there as a lead, and a card with no answer of its own asks for the call's (`useCallFennec`).
 * `knowFor` (the call, while it is on) puts what is worth knowing of that one person under them.
 * `offerSave` (after the call) puts "Save as contact" beside it.
 */
export default function CallerName({ number, fennec: given, callId, fallback = "Number withheld", as: Heading = "h2", offerSave = false, knowFor, className }: {
  number: string | null | undefined;
  fennec?: ContactView | null;
  callId?: string;
  fallback?: string;
  as?: "h2" | "h3" | "p";
  offerSave?: boolean;
  knowFor?: string;
  className?: string;
}) {
  const { matches } = useContactLookup(number ? [number] : []);
  const saved = number ? matches?.[number] ?? null : null;
  const [fennec, added] = useCallFennec(callId, given);
  const known = fennec?.people.length === 1;
  const name = callerNameFrom(fennec, saved);
  const savedHref = useContactHref()(saved?.id ?? "");
  return <><div className={styles.callerName} data-named-by={known ? "fennec" : saved ? "contact" : undefined}>
    <Heading className={`${styles.callerBig} ${className ?? ""}`} data-caller-name data-caller-number={!name && number ? "" : undefined} data-long={(name ?? number ?? "").length > 22 || undefined}>
      {saved && savedHref ? <NextLink href={savedHref} target="cape-caller">{name}</NextLink> : name ?? number ?? fallback}</Heading>
    <p className={styles.callerSub}>
      {name && number && <span className={styles.callerNumber} data-caller-number>{number}</span>}
      {!known && saved?.company && <span>{saved.company}</span>}
      <FennecContact contact={fennec} named={known} compact={!known && !!saved} lead={callId && <AddLeadButton callId={callId} onAdded={added} />} />
    </p>
    {knowFor && known && <WorthKnowing callId={knowFor} />}
  </div>{offerSave && <SaveContactOffer number={number} fennec={fennec} />}</>;
}

/**
 * After the call, for a number nobody saved yet: "Save as contact", opening New contact with the number filled in. Draws
 * nothing for a saved number, one Fennec already has a person on (Cape shows theirs and keeps no copy), a withheld
 * one, or while the lookup has not answered.
 */
function SaveContactOffer({ number, fennec }: { number: string | null | undefined; fennec?: ContactView | null }) {
  const { matches } = useContactLookup(number ? [number] : []);
  const [open, setOpen] = useState(false), own = useOwnContacts();
  if (!own || !number || !matches || matches[number] || fennec?.people.length) return null;
  return <>
    <Button type="button" size="sm" leading={<Icon name="user-plus" />} onClick={() => setOpen(true)}>Save as contact</Button>
    <ContactDialog open={open} onOpenChange={setOpen} prefill={{ number }} />
  </>;
}
