"use client";

import { addressWith } from "@/lib/guest-label";
import { useState } from "react";
import { Avatar } from "@/packages/brand/react/Avatar";
import { SubHead } from "@/packages/brand/react/Card";
import { IconButton } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { SearchInput } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import type { PersonHue } from "@/packages/brand/react/person-hues";

export interface Contact {
  id: string;
  name: string;
  email: string;
}

/**
 * The sender's address book (0014), standing open in the Signers pane.
 *
 * It was a five-row suggestion list hidden inside the add form, which meant
 * the one thing a returning sender wants — the person they sent to last week —
 * only existed once they had already started typing them in by hand. Out here
 * it is a click.
 *
 * Anyone already on the document is absent rather than disabled: they are
 * listed just above, and a greyed duplicate of a row already on screen reads
 * as a fault.
 */
export default function ContactBook({
  contacts,
  onDocEmails,
  hueOf,
  onAdd,
  onForget,
}: {
  contacts: Contact[];
  /** Lowercased emails already on this document. */
  onDocEmails: Set<string>;
  /** The hue this person wears on the builder's surface. */
  hueOf: (email: string) => PersonHue | undefined;
  /** Add as a signer — the overwhelmingly common case; CC goes through the
   *  add form, where the role is an explicit choice. */
  onAdd: (c: Contact) => Promise<void>;
  onForget: (id: string) => void;
}) {
  const [filter, setFilter] = useState("");
  const [addingId, setAddingId] = useState<string | null>(null);

  const available = contacts.filter((c) => !onDocEmails.has(c.email.toLowerCase()));
  const term = filter.trim().toLowerCase();
  const shown = term
    ? available.filter((c) => `${c.name} ${c.email}`.toLowerCase().includes(term))
    : available;

  async function add(c: Contact) {
    setAddingId(c.id);
    await onAdd(c);
    setAddingId(null);
  }

  return (
    <>
      <SubHead>Address book</SubHead>
      {contacts.length === 0 ? (
        <p className="fx-hint">Everyone you send to is saved here, so the next document takes one click.</p>
      ) : (
        <>
          {/* A filter earns its line only once the list outgrows a glance. */}
          {available.length > 6 && (
            <SearchInput
              aria-label="Filter the address book"
              placeholder="Filter by name or email"
              value={filter}
              onValueChange={setFilter}
            />
          )}
          {available.length === 0 ? (
            <p className="fx-hint">Everyone you have sent to is already on this document.</p>
          ) : shown.length === 0 ? (
            <p className="fx-hint">Nobody matches “{filter.trim()}”.</p>
          ) : (
            <List variant="dense" label="Address book">
              {shown.map((c) => (
                <ListItem
                  key={c.id}
                  title={c.name}
                  sub={addressWith(c.email)}
                  lead={<Avatar name={c.name} size="md" hue={hueOf(c.email)} />}
                  trail={
                    <>
                      <IconButton
                        aria-label={`Add ${c.name} as a signer`}
                        loading={addingId === c.id}
                        disabled={addingId !== null}
                        onClick={() => void add(c)}
                      >
                        <Icon name="plus" />
                      </IconButton>
                      <IconButton
                        aria-label={`Forget ${c.name}`}
                        title="Remove from the address book"
                        onClick={() => onForget(c.id)}
                      >
                        <Icon name="x" />
                      </IconButton>
                    </>
                  }
                />
              ))}
            </List>
          )}
        </>
      )}
    </>
  );
}
