"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { SHARE_GRANT_COPY } from "@codefox/shared/access";
import {
  shareDocumentAction,
  unshareDocumentAction,
} from "@/app/(dashboard)/documents/actions";
import { attempt } from "@/lib/attempt";
import type { MemberOption } from "@/lib/members/list";
import styles from "@/components/dashboard/dashboard.module.css";
import { Avatar } from "@/packages/brand/react/Avatar";
import { Button, IconButton } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import { Input } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";
import { Alert } from "@/packages/brand/react/Notice";
import { toast } from "@/packages/brand/react/Toaster";

/**
 * Share one document with named colleagues (0018), now with a member picker.
 *
 * A share is a READER, not a signer: it makes this document appear on that
 * person's dashboard and lets them open it, nothing more. Orthogonal to the
 * visibility ladder, its own card beside VisibilityControl, not a fourth rung.
 *
 * The picker is a native `<datalist>` over the org's active members: typing a
 * name completes to their address, and an outsider's email can still be typed
 * free, one field does both, with no autocomplete dependency. Members already
 * shared are dropped from the list so you cannot pick the same person twice.
 *
 * The list is the server's answer: `router.refresh()` after each grant/revoke
 * re-fetches it rather than mutating a local copy, so what the panel shows is
 * always what the next viewer's dashboard will honor.
 */
export default function ShareControl({
  docId,
  shares,
  members,
}: {
  docId: string;
  shares: { id: string; email: string }[];
  members: MemberOption[];
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const listId = useId();

  const shared = new Set(shares.map((s) => s.email.trim().toLowerCase()));
  const pickable = members.filter((m) => !shared.has(m.email.trim().toLowerCase()));

  function add(e: React.FormEvent) {
    e.preventDefault();
    const value = email.trim();
    if (!value) return;
    setError(null);
    startTransition(async () => {
      // A refused address is the field's to say; a failed request is toasted as well.
      const result = await attempt(`Could not share with ${value}`, () => shareDocumentAction(docId, value), {
        inline: true,
      });
      if (result.error) {
        setError(result.error);
        return;
      }
      setEmail("");
      toast(`Shared with ${value}`, { tone: "success" });
      router.refresh();
    });
  }

  function remove(address: string) {
    setError(null);
    startTransition(async () => {
      const result = await attempt(`Could not stop sharing with ${address}`, () => unshareDocumentAction(docId, address));
      if (result.error) return;
      // A share is put back by sharing again, so removing one asks nothing and offers Undo (G1).
      toast(`Stopped sharing with ${address}`, {
        action: { label: "Undo", onClick: () => void reshare(address) },
      });
      router.refresh();
    });
  }

  async function reshare(address: string) {
    const result = await attempt(`Could not share with ${address} again`, () => shareDocumentAction(docId, address));
    if (!result.error) toast(`Shared with ${address} again`, { tone: "success" });
    router.refresh();
  }

  return (
    <div className={styles.inlineControl}>
      {/* What a share is, before the field, so "share" is never mistaken for
          "send for signature". */}
      <p className="fx-form-hint">{SHARE_GRANT_COPY.readerNote.corsac}</p>

      {shares.length === 0 ? (
        <p className="fx-form-hint">{SHARE_GRANT_COPY.empty}</p>
      ) : (
        <List variant="dense" label={SHARE_GRANT_COPY.title}>
          {shares.map((s) => {
            // A colleague's face is picked by their name, so it matches the one
            // they wear on every other screen; an outsider has only the address.
            const name = members.find((m) => m.email.toLowerCase() === s.email.toLowerCase())?.name || s.email;
            return (
              <ListItem
                key={s.id}
                lead={<Avatar name={name} size="sm" />}
                title={s.email}
                trail={
                  <IconButton
                    variant="ghost"
                    aria-label={`${SHARE_GRANT_COPY.remove} ${s.email}`}
                    disabled={pending}
                    onClick={() => remove(s.email)}
                  >
                    <Icon name="x" />
                  </IconButton>
                }
              />
            );
          })}
        </List>
      )}

      <form className={styles.inlineRow} onSubmit={add}>
        <Input
          type="text"
          list={listId}
          value={email}
          disabled={pending}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={SHARE_GRANT_COPY.addPlaceholder}
          aria-label={SHARE_GRANT_COPY.addLabel}
          autoComplete="off"
        />
        <datalist id={listId}>
          {pickable.map((m) => (
            <option key={m.id} value={m.email}>
              {m.name ? `${m.name} (${m.email})` : m.email}
            </option>
          ))}
        </datalist>
        <Button type="submit" size="sm" loading={pending}>
          {SHARE_GRANT_COPY.add}
        </Button>
      </form>
      {/* A quiet nudge that outsiders work too, so nobody assumes the picker is
          the only path. */}
      <p className="fx-form-hint">{SHARE_GRANT_COPY.inviteHint}</p>

      {error && (
        <Alert tone="danger" size="sm" live="assertive">
          {error}
        </Alert>
      )}
    </div>
  );
}
