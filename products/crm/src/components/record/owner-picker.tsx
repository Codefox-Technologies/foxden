"use client";

import { useOptimistic, useTransition } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Avatar, Person } from "@brand/react/Avatar";
import { personHue } from "@/common/person-hue";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { toastError } from "@brand/react/toast-store";
import { cx } from "@/components/ui";

/**
 * Who owns the record, as a face, and the menu that hands it to someone else or
 * leaves it with nobody. One pick saves through the record's own action (the
 * lead's assign, the opportunity's update) and shows the new owner at once; the
 * action's revalidation redraws the page in its answer, and a refusal puts the
 * old owner back with a message.
 */
export function OwnerPicker({
  assign,
  owner,
  people,
  label,
  unassigned,
}: {
  /** Saves the owner; an empty id is nobody. */
  assign: (ownerId: string) => Promise<{ error?: string }>;
  owner: { id: string; name: string; image?: string | null } | null;
  people: Array<{ id: string; name: string }>;
  /** "Owner": the menu's accessible name. */
  label: string;
  /** "Unassigned": the empty owner, and the item that empties it. */
  unassigned: string;
}) {
  const [pending, start] = useTransition();
  const [shown, show] = useOptimistic(owner);
  const pick = (ownerId: string) =>
    start(async () => {
      show(people.find((person) => person.id === ownerId) ?? null);
      try {
        const result = await assign(ownerId);
        if (result?.error) toastError("Could not change the owner", new Error(result.error));
      } catch (error) {
        toastError("Could not change the owner", error);
      }
    });
  return (
    <Menu>
      <MenuTrigger
        aria-label={`${label}: ${shown?.name ?? unassigned}`}
        className={cx(
          "inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs transition-colors hover:bg-secondary",
          pending && "opacity-60",
        )}
      >
        {shown ? <Person name={shown.name} image={shown.id === owner?.id ? owner?.image : null} hue={personHue(shown.id)} person={shown.id} size="xs" /> : <span>{unassigned}</span>}
        <ChevronDown size={13} aria-hidden className="text-muted-foreground" />
      </MenuTrigger>
      <MenuContent align="start" aria-label={label}>
        {people.map((person) => (
          <MenuItem key={person.id} onSelect={() => person.id !== shown?.id && pick(person.id)}>
            <Avatar name={person.name} hue={personHue(person.id)} person={person.id} size="xs" />
            <span>{person.name}</span>
            {person.id === shown?.id ? <Check size={14} className="ml-auto" aria-hidden /> : null}
          </MenuItem>
        ))}
        {shown ? <MenuItem onSelect={() => pick("")}>{unassigned}</MenuItem> : null}
      </MenuContent>
    </Menu>
  );
}
