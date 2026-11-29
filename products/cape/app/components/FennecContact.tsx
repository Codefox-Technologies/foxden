"use client";
import type { ContactView } from "@/lib/fennec/contact-view";
import { FENNEC_CONTACT_WINDOW } from "@/lib/fennec/contact-view";
import { Chip } from "@/packages/brand/react/controls";
import styles from "./FennecContact.module.css";

/**
 * Plan 06 P3: who Fennec has on the number. One contact: the name, the company and "Open in Fennec"; two or more: how
 * many, and a picker of the names (never a guess between them); no answer: nothing, the number stays the caller's name.
 * One contact also says the record the link opens (lead, opportunity or contact), its stage and its owner; an answer of
 * nobody says "Not in Fennec".
 * Fennec opens in one named window so repeated pops reuse its tab. "Open in Vulpes" (the company's client space in
 * Library) is beside it when the contact has a company; the picker lists names only.
 */
export default function FennecContact({ contact, compact = false }: { contact: ContactView | null | undefined; compact?: boolean }) {
  if (!contact) return null;
  // Bastian: Fennec answered and nobody has the number (a ringing or live call only; lists pass null).
  if (!contact.people.length) return <span className={styles.contact} data-fennec-contact="none" data-compact={compact || undefined}>
    <span className={styles.none}>Not in Fennec</span></span>;
  const [one] = contact.people;
  const standing = [one.kind, one.stage].filter(Boolean).join(" · ");
  if (contact.people.length === 1) return <span className={styles.contact} data-fennec-contact data-compact={compact || undefined}>
    <b className={styles.name}>{one.name}</b>{one.company && <span className={styles.company}>{one.company}</span>}
    {standing && <Chip size="sm" data-fennec-standing>{standing}</Chip>}
    {one.owner && <span className={styles.company}>Owner {one.owner}</span>}
    <a className={styles.open} href={one.url} target={FENNEC_CONTACT_WINDOW} rel="noopener noreferrer">Open in Fennec</a>
    {one.libraryUrl && <a className={styles.open} href={one.libraryUrl} target="_blank" rel="noopener noreferrer">Open in Vulpes</a>}
  </span>;
  return <details className={styles.picker} data-fennec-contact data-compact={compact || undefined}>
    <summary>{contact.people.length} contacts in Fennec</summary>
    <ul>{contact.people.map(p => <li key={p.url}><a href={p.url} target={FENNEC_CONTACT_WINDOW} rel="noopener noreferrer">
      <b>{p.name}</b>{p.company && <span className={styles.company}>{p.company}</span>}</a></li>)}</ul>
  </details>;
}
