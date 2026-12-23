"use client";

import NextLink from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Link } from "@/packages/brand/react/Link";
import { request } from "../admin/ui";
import type { ContactRef } from "@/lib/contacts/contacts";
import { ContactDialog, onContactSaved } from "./ContactDialog";
import { useContactHref, useOwnContacts } from "./own-contacts";
import styles from "./Contacts.module.css";

/** Who each number is saved as (`POST /api/contacts/lookup`): a contact, or null for a number nobody saved. */
export type ContactLookup = Record<string, ContactRef | null>;

/**
 * The numbers go in the request's body, never its address. `matches` is null until the answer is in, and on a
 * failure.
 */
export function useContactLookup(numbers: readonly (string | null | undefined)[], clientId?: string): { matches: ContactLookup | null; refresh: () => void } {
  const wanted = useMemo(() => [...new Set(numbers.filter((n): n is string => !!n?.trim()))].sort(), [numbers]);
  const key = wanted.join("\n");
  const [matches, setMatches] = useState<ContactLookup | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => onContactSaved(() => setVersion(v => v + 1)), []);
  useEffect(() => {
    if (!key) { setMatches({}); return; }
    const controller = new AbortController();
    const list = key.split("\n");
    const chunks = Array.from({ length: Math.ceil(list.length / 200) }, (_, i) => list.slice(i * 200, i * 200 + 200));
    Promise.all(chunks.map(chunk => request<{ matches: ContactLookup }>("/api/contacts/lookup", "POST", { numbers: chunk, ...(clientId ? { clientId } : {}) }, controller.signal)))
      .then(answers => { if (!controller.signal.aborted) setMatches(Object.assign({}, ...answers.map(a => a.matches))); })
      .catch(() => { if (!controller.signal.aborted) setMatches(null); });
    return () => controller.abort();
  }, [key, clientId, version]);
  return { matches, refresh: useCallback(() => setVersion(v => v + 1), []) };
}

/** Pass `lookup` in a list, so a page asks once for all its rows. */
export function ContactName({ number, lookup, clientId, onSaved }: {
  number: string; lookup?: ContactLookup | null; clientId?: string; onSaved?: (id: string) => void;
}) {
  const own = useContactLookup(lookup === undefined ? [number] : [], clientId);
  const [saved, setSaved] = useState<ContactRef | null>(null);
  const found = saved ?? (lookup === undefined ? own.matches?.[number] : lookup?.[number]) ?? null;
  const known = (lookup === undefined ? own.matches : lookup) !== null;
  const href = useContactHref()(found?.id ?? "");
  if (found) return <span className={styles.name} data-contact={found.id}>
    {href ? <Link asChild><NextLink href={href}>{found.name}</NextLink></Link> : found.name}
    {found.company && <span className={styles.muted}>{found.company}</span>}
  </span>;
  return <span className={styles.name}>
    <span className={styles.mono}>{number}</span>
    {known && <SaveContactButton number={number} clientId={clientId} onSaved={(id, c) => { setSaved({ id, ...c, clientId: clientId ?? "" }); onSaved?.(id); }} />}
  </span>;
}

export function SaveContactButton({ number, clientId, onSaved }: { number: string; clientId?: string; onSaved?: (id: string, saved: { name: string; company: string | null }) => void }) {
  const [open, setOpen] = useState(false), own = useOwnContacts();
  if (!own) return null;
  // A row that opens on click must not take the dialog's clicks (React bubbles them out of the portal).
  return <span onClick={event => { if (!event.currentTarget.contains(event.target as Node)) event.stopPropagation(); }}>
    <Button size="xs" variant="ghost" leading={<Icon name="user-plus" />} aria-label={`Save ${number} as a contact`} onClick={() => setOpen(true)}>Save as contact</Button>
    <ContactDialog open={open} onOpenChange={setOpen} prefill={{ number, clientId }} onSaved={onSaved} />
  </span>;
}
