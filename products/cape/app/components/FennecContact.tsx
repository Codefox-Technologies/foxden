"use client";
import type { ReactNode } from "react";
import type { ContactView } from "@/lib/fennec/contact-view";
import { FENNEC_CONTACT_WINDOW } from "@/lib/fennec/contact-view";
import { Chip } from "@/packages/brand/react/controls";
import { AppRecord, FromApp } from "@/packages/brand/react/OtherApp";
import styles from "./FennecContact.module.css";

/**
 * Plan 06 P3: who Fennec has on the number. One contact: their record there, with the company, the kind and stage of
 * what the link opens and its owner; two or more: how many, and a picker of the names (never a guess between them); no
 * answer: nothing, the number stays the caller's name. An answer of nobody says "Not in Customers", and beside it what a
 * call offers then (`lead`: "Add as a lead", `FennecLead.tsx`). Fennec opens in one named window so repeated pops reuse
 * its tab. The company's client space in Library is beside it when the contact has a company; the picker lists names
 * only. `named`: the screen already gives the one person's name, so the record is called by its company. `compact`: a
 * row that opens the call itself, so nothing here is a link.
 */
export default function FennecContact({ contact, compact = false, named = false, lead }: { contact: ContactView | null | undefined; compact?: boolean; named?: boolean; lead?: ReactNode }) {
  if (!contact) return null;
  // Bastian: Fennec answered and nobody has the number (a ringing or live call only; lists pass null).
  if (!contact.people.length) return <span className={styles.contact} data-fennec-contact="none">
    {lead ? <span className={styles.none}>Not in Customers</span> : <FromApp app="fennec">Not in Customers</FromApp>}{lead}</span>;
  const [one] = contact.people;
  const standing = [one.kind, one.stage].filter(Boolean).join(" · ");
  if (contact.people.length === 1) return <span className={styles.contact} data-fennec-contact>
    <AppRecord app="fennec" size="sm" place={false} name={named ? one.company ?? one.kind ?? "In Customers" : one.name}
      detail={[named ? null : one.company, one.owner && `Owner ${one.owner}`].filter(Boolean).join(" · ")}
      state={standing && !(named && !one.company && !one.stage) ? <Chip size="sm" data-fennec-standing>{standing}</Chip> : undefined}
      href={compact ? null : one.url} target={FENNEC_CONTACT_WINDOW} />
    {!compact && one.libraryUrl && <AppRecord app="library" size="sm" place={false} name="Client space" href={one.libraryUrl} />}
  </span>;
  return <details className={styles.picker} data-fennec-contact>
    <summary>{contact.people.length} contacts in Customers</summary>
    <ul>{contact.people.map(p => <li key={p.url}>
      <AppRecord app="fennec" size="sm" place={false} name={p.name} detail={p.company} href={p.url} target={FENNEC_CONTACT_WINDOW} /></li>)}</ul>
  </details>;
}
