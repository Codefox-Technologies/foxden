"use client";

import { useState, useTransition } from "react";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle, DialogTrigger } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Alert } from "@/packages/brand/react/Notice";
import { toastError } from "@/packages/brand/react/toast-store";
import { caught } from "./failed";
import type { RoomAccessMode } from "@/lib/rooms/rooms";
import { publishRoomAction } from "@/app/(app)/rooms/[id]/publish-actions";
import { useRoomSide } from "./editor/RoomWork";
import { AccessChoice, type AccessFacts } from "./WhoCanOpen";

/**
 * Publish, for a room a person made: the one moment a room goes out, and the bar's one filled button
 * until it has. It asks who can open it, as three plain choices, and publishes. What comes next (the room's link to
 * copy, or, for a room only named people may open, the way on to adding them) is drawn by `RoomSideProvider`, which
 * outlives this button: the bar swaps it for Copy link the moment the room is published.
 * `again` is a room unpublished or closed, which publishing opens again with every link as it was. While something
 * is missing, the button is off and says what.
 */
export function PublishRoomDialog({ facts, roomName, contents, blocked, again = false, warnings = [] }: { facts: AccessFacts; roomName: string; contents: string; /** Why it cannot be published yet. */ blocked: string | null; again?: boolean; /** What a step says needs the owner first (starter terms nobody read, a code with no email to send it): said before it goes out. */ warnings?: string[] }) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const side = useRoomSide();
  const [access, setAccess] = useState<RoomAccessMode>(facts.access);
  const [domain, setDomain] = useState("");
  const publish = () =>
    start(async () => {
      const answer = await caught("The room was not published", publishRoomAction(facts.roomId, access, domain));
      if (!answer) return;
      if (!answer.ok) return void toastError("The room was not published", new Error(answer.error));
      setOpen(false);
      side?.published({ access, link: answer.link });
    });
  const label = again ? "Publish again" : "Publish";
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className="fx-btn fx-btn-primary" disabled={!!blocked} title={blocked ?? undefined}>
        <Icon name="globe" />
        <span>{label}</span>
      </DialogTrigger>
      <DialogContent size="md" closeLabel="Close" dismissible={!busy}>
            <DialogTitle>{again ? `Publish ${roomName} again?` : "Who can open it?"}</DialogTitle>
            <DialogDescription>
              {again ? "Every link to it opens again as it did. " : ""}They will open {contents}. Nothing is sent by publishing.
            </DialogDescription>
            {warnings.length > 0 && (
              <Alert tone="warning" size="sm" live="off" title="Before you publish">
                {warnings.map((w) => (
                  <p key={w}>{w}</p>
                ))}
              </Alert>
            )}
            <AccessChoice facts={facts} value={access} onValueChange={setAccess} domain={domain} onDomain={setDomain} suggested={null} disabled={busy} />
            <DialogFooter>
              <DialogClose className="fx-btn" disabled={busy}>
                Cancel
              </DialogClose>
              <button type="button" className="fx-btn fx-btn-primary" disabled={busy || (access === "domain" && !facts.allowed.length && !domain.trim())} onClick={publish}>
                {label}
              </button>
            </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
