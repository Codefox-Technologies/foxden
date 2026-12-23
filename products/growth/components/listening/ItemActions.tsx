"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, useHeld } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { ConfirmDialog } from "@/packages/brand/react/Dialog";
import { Icon } from "@/packages/brand/react/icons";
import { Menu, MenuButton, MenuContent, MenuItem, MenuSeparator } from "@/packages/brand/react/Popover";
import { Picker } from "@/packages/brand/react/Picker";
import { toast } from "@/packages/brand/react/Toaster";
import { assignInboxItemAction, forgetAuthorAction, moveToInboxAction, setInboxStatusAction } from "@/app/(app)/inbox/actions";
import { markQuoteAction, saveIdeaAction } from "@/app/(app)/inbox/studio-actions";
import { IDEA_COPY } from "@/lib/listening/idea-words";
import { forgetWords, INBOX_COPY } from "@/lib/listening/inbox-words";
import { IdeaDialog } from "./IdeaDialog";
import { inboxKey, inOtherDialog } from "./inbox-keys";
import { useFennecActions, type FennecItem } from "./FennecActions";
import { useSupportActions, type SupportItem } from "./SupportActions";

/**
 * What a person does with an inbox item (listening's DESIGN 3.3, step 4): Mark done (or Open again), Assign, and More
 * (Move to the inbox for a heard mention outside it, Not for us, Forget this author). The drawer's foot and the item's
 * own page draw it. In the drawer it binds D (mark done), A (assign), J and K (next, previous) while the focus is in
 * the panel, never in a field or a menu. Make a lead and Add a note to a contact join More with Fennec (step 10,
 * `./FennecActions.tsx`; L opens Make a lead), Hand to support with Culpeo (`./SupportActions.tsx`), and Make it an idea
 * with the studio (step 11).
 */

export interface ItemActionsItem {
  id: string;
  status: "open" | "done" | "dismissed";
  inInbox: boolean;
  assigneeId: string | null;
  /** "@builder.bsky.social on Bluesky", or null for an outlet (nothing to forget). */
  forgetAs: string | null;
  /** Make a lead and Add a note to a contact (step 10): the lead's name to start from, or null while Growth runs alone. */
  fennec?: FennecItem;
  /** Hand to support: the person's name to start from, or null while Culpeo is not linked or the item is with support. */
  support?: SupportItem;
  /** Kept as an idea for the studio (step 11): More offers to take it off the ideas instead. */
  idea?: boolean;
  /** Marked "quote it, with a link" for the studio. */
  quote?: boolean;
  /** Its words may go to the studio (never Reddit's, a provider's only when ticked): Make it an idea is drawn. */
  toStudio?: boolean;
  /** It may be marked to quote (not for a source whose terms keep words short). */
  quotable?: boolean;
}

const say = (done: ActionState) => toast(done.error ?? done.notice ?? "Saved.", { tone: done.error ? "danger" : "success" });

export function ItemActions({
  item,
  people,
  viewerId,
  panel,
  onNext,
  onPrevious,
  onClosed,
  forgottenHref,
}: {
  item: ItemActionsItem;
  people: ReadonlyArray<{ id: string; name: string }>;
  viewerId: string;
  /** The drawer's panel: the keys answer only while the focus is inside it. */
  panel?: RefObject<HTMLElement | null>;
  onNext?: () => void;
  onPrevious?: () => void;
  /** After it is marked done or put aside: the drawer moves on. */
  onClosed?: (id: string) => void;
  /** Where to go once the author is forgotten, when the item's own page is gone with them (`/inbox`). */
  forgottenHref?: string;
}) {
  const router = useRouter();
  const [forgetting, setForgetting] = useState(false);
  const [ideaOpen, setIdeaOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const held = useHeld(busy);
  const assignId = `inbox-assign-${item.id}`;
  const fennec = useFennecActions(item.id, item.fennec ?? null);
  const support = useSupportActions(item.id, item.support ?? null);

  const run = async (call: () => Promise<ActionState>, after?: (done: ActionState) => void) => {
    setBusy(true);
    try {
      const done = await answerOf(call());
      after ? after(done) : say(done);
      if (!done.error) router.refresh();
      return done;
    } finally {
      setBusy(false);
    }
  };

  const close = (status: "done" | "dismissed") =>
    run(
      () => setInboxStatusAction(item.id, status),
      (done) => {
        if (done.error) return say(done);
        toast(done.notice ?? INBOX_COPY.markedDone, {
          tone: "success",
          action: { label: "Undo", onClick: async () => void run(() => setInboxStatusAction(item.id, "open")) },
        });
        onClosed?.(item.id);
      },
    );

  const latest = useRef({ onNext, onPrevious, close, open: item.status === "open", lead: fennec.openLead, idea: !!item.idea, toStudio: item.toStudio !== false });
  latest.current = { onNext, onPrevious, close, open: item.status === "open", lead: fennec.openLead, idea: !!item.idea, toStudio: item.toStudio !== false };
  useEffect(() => {
    if (!panel) return;
    const onKey = (event: KeyboardEvent) => {
      const root = panel.current;
      const focus = document.activeElement;
      const a = latest.current;
      const what = inboxKey(event, { inside: !!root && !!focus && root.contains(focus), open: a.open, otherDialog: inOtherDialog(focus, root) });
      const act =
        what === "next"
          ? a.onNext
          : what === "previous"
            ? a.onPrevious
            : what === "done"
              ? () => a.close("done")
              : what === "assign"
                ? () => document.getElementById(assignId)?.click()
                : what === "lead"
                  ? (a.lead ?? undefined)
                  : what === "idea" && !a.idea && a.toStudio
                    ? () => setIdeaOpen(true)
                    : undefined;
      if (!act) return;
      event.preventDefault();
      act();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [panel, assignId]);

  const options = [
    { value: viewerId, label: INBOX_COPY.me },
    ...people.filter((p) => p.id !== viewerId).map((p) => ({ value: p.id, label: p.name })),
  ];

  return (
    <div className="growth-inbox-actions">
      <span className="growth-inbox-assign">
      <Picker
        id={assignId}
        aria-label={INBOX_COPY.assign}
        value={item.assigneeId ?? ""}
        clearLabel={INBOX_COPY.nobody}
        placeholder={INBOX_COPY.assign}
        search={options.length > 8}
        options={options}
        onValueChange={(to) => void (busy || run(() => assignInboxItemAction(item.id, to || null)))}
      />
      </span>
      <Menu>
        <MenuButton label={INBOX_COPY.moreMenu} />
        <MenuContent align="end">
          {!item.inInbox || item.status !== "open" ? (
            <MenuItem onSelect={() => void run(() => moveToInboxAction(item.id))}>
              <Icon name="inbox" size={16} /> {INBOX_COPY.moveIn}
            </MenuItem>
          ) : null}
          {item.status === "open" ? (
            <MenuItem onSelect={() => void close("dismissed")}>
              <Icon name="x" size={16} /> {INBOX_COPY.dismiss}
            </MenuItem>
          ) : null}
          {/* Fennec's Make a lead and Add a note to a contact (step 10), then Make it an idea (step 11). */}
          {fennec.items}
          {support.items}
          {item.toStudio === false && !item.idea ? null : item.idea ? (
            <MenuItem onSelect={() => void run(() => saveIdeaAction(item.id, { clear: true }))}>
              <Icon name="bookmark" size={16} /> {IDEA_COPY.clear}
            </MenuItem>
          ) : (
            <MenuItem onSelect={() => setIdeaOpen(true)}>
              <Icon name="bookmark" size={16} /> {IDEA_COPY.make}
            </MenuItem>
          )}
          {item.quote || item.quotable !== false ? (
            <MenuItem onSelect={() => void run(() => markQuoteAction(item.id, !item.quote))}>
              <Icon name="text-quote" size={16} /> {item.quote ? IDEA_COPY.unquote : IDEA_COPY.quote}
            </MenuItem>
          ) : null}
          {item.forgetAs ? (
            <>
              <MenuSeparator />
              <MenuItem tone="danger" onSelect={() => setForgetting(true)}>
                <Icon name="trash-2" size={16} /> {INBOX_COPY.forget}
              </MenuItem>
            </>
          ) : null}
        </MenuContent>
      </Menu>
      <span className="growth-inbox-actions-grow" />
      {item.status === "open" ? (
        <Button variant="secondary" {...held("done", () => void close("done"))} leading={<Icon name="check" size={16} />}>
          {INBOX_COPY.markDone}
        </Button>
      ) : (
        <Button variant="secondary" {...held("open", () => void run(() => setInboxStatusAction(item.id, "open")))}>
          {INBOX_COPY.openAgain}
        </Button>
      )}
      {fennec.dialogs}
      {support.dialogs}
      <IdeaDialog
        open={ideaOpen}
        onClose={() => setIdeaOpen(false)}
        onSave={async (note) => {
          // A refusal stays in the dialog as well as in the toast.
          const done = await run(() => saveIdeaAction(item.id, { note }));
          return done.error ?? null;
        }}
      />
      {item.forgetAs ? (
        <ConfirmDialog
          open={forgetting}
          busy={busy}
          {...(({ title, message, confirm }) => ({ title, message, confirmLabel: confirm }))(forgetWords(item.forgetAs))}
          onCancel={() => setForgetting(false)}
          onConfirm={() =>
            void run(
              () => forgetAuthorAction(item.id),
              (done) => {
                say(done);
                setForgetting(false);
                if (done.error) return;
                if (forgottenHref) router.replace(forgottenHref);
                else onClosed?.(item.id);
              },
            )
          }
        />
      ) : null}
    </div>
  );
}
