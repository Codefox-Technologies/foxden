"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Drawer } from "@/packages/brand/react/Dialog";
import { Button } from "@/packages/brand/react/controls";
import { Textarea } from "@/packages/brand/react/inputs";
import { ReviewPanel } from "@/packages/brand/react/ReviewQueue";
import { hold } from "@/components/review/held";
import { releaseReplyAction, sendBackReplyAction } from "@/app/(app)/inbox/reply-actions";
import { REPLY_COPY } from "@/lib/listening/reply-words";
import { INBOX_COPY } from "@/lib/listening/inbox-words";
import { ItemActions, type ItemActionsItem } from "./ItemActions";
import "@/components/review/review.css";

/** The open item rides the address (`open=<id>`), so a refresh, Back and a pasted link keep it. */
export function InboxDrawer({
  queue,
  item,
  base,
  people,
  viewerId,
  waiting = null,
  children,
}: {
  /** Its two queues, one after the other. */
  queue: readonly string[];
  item: ItemActionsItem;
  /** The list's own address (its filters), without `open`. */
  base: string;
  people: ReadonlyArray<{ id: string; name: string }>;
  viewerId: string;
  /** The panel's own Release and Send back (R, B) act on it. */
  waiting?: { replyId: string; version: number; decide: boolean; blocked: string | null; where: string; asker: string | null } | null;
  children: ReactNode;
}) {
  const [released, setReleased] = useState(false);
  const [back, setBack] = useState(false);
  const [reason, setReason] = useState("");
  // Another item, or another answer: the moment starts fresh.
  useEffect(() => {
    setReleased(false);
    setBack(false);
    setReason("");
  }, [item.id, waiting?.replyId]);
  const router = useRouter();
  const panel = useRef<HTMLDivElement>(null);
  const direction = useRef<1 | -1>(1);
  const at = queue.indexOf(item.id);
  const hrefOf = (id: string) => `${base}${base.includes("?") ? "&" : "?"}open=${encodeURIComponent(id)}`;
  const go = (id: string | undefined, dir: 1 | -1) => {
    if (!id) return;
    direction.current = dir;
    router.replace(hrefOf(id), { scroll: false });
  };
  const close = () => router.replace(base, { scroll: false });
  const previous = at > 0 ? () => go(queue[at - 1], -1) : undefined;
  const next = at >= 0 && at < queue.length - 1 ? () => go(queue[at + 1], 1) : undefined;
  // The next one still waiting, else the one before it, else the list.
  const onward = (id: string) => {
    const left = queue.filter((q) => q !== id);
    const after = queue.slice(queue.indexOf(id) + 1)[0];
    if (after) return go(after, 1);
    if (left.length && at > 0) return go(left.at(-1), -1);
    close();
  };
  const deciding = !!waiting?.decide && !released;
  // The moment folds at once, and the release itself runs after the few seconds Undo offers.
  const release = () => {
    if (!waiting || waiting.blocked || released) return;
    setReleased(true);
    hold(`reply:${waiting.replyId}`, { words: REPLY_COPY.released, failWords: "Not released", run: () => releaseReplyAction(waiting.replyId, { version: waiting.version }), after: () => router.refresh() });
  };
  const sendBack = () => {
    if (!waiting || !reason.trim()) return;
    const said = reason.trim();
    setBack(false);
    hold(`reply:${waiting.replyId}`, { words: REPLY_COPY.sentBack(waiting.asker ?? "the asker"), failWords: "Not sent back", run: () => sendBackReplyAction(waiting.replyId, { version: waiting.version, reason: said }), after: () => router.refresh() });
  };
  const actions = <ItemActions key={item.id} item={item} people={people} viewerId={viewerId} panel={panel} onNext={deciding ? undefined : next} onPrevious={deciding ? undefined : previous} onClosed={onward} />;
  return (
    <Drawer open onClose={close} aria-label={INBOX_COPY.title} size="lg">
      <div ref={panel} className="growth-inbox-panel">
        <ReviewPanel
          heading={INBOX_COPY.title}
          position={at >= 0 ? { index: at + 1, total: queue.length } : undefined}
          onPrevious={previous}
          onNext={next}
          onClose={close}
          itemKey={item.id}
          direction={direction.current}
          onRelease={deciding && !waiting?.blocked ? release : undefined}
          released={released}
          onSendBack={deciding ? () => setBack(true) : undefined}
          footNote={
            deciding ? (
              <div className="growth-review-confirm">
                <p>{waiting!.blocked ?? REPLY_COPY.confirm(waiting!.where)}</p>
                {actions}
              </div>
            ) : undefined
          }
          foot={
            deciding && !back ? undefined : deciding && back ? (
              <form
                className="growth-review-back"
                onSubmit={(event) => {
                  event.preventDefault();
                  sendBack();
                }}
              >
                <div className="growth-review-back-head">
                  <b>What should change?</b>
                  <span>Whoever asked reads this and tries again.</span>
                </div>
                <Textarea aria-label="Your reason" rows={2} autoGrow maxLength={300} value={reason} onValueChange={setReason} placeholder="Say what to change, such as: Give the lead time in weeks." autoFocus />
                <div className="growth-review-back-acts">
                  <Button type="button" variant="ghost" onClick={() => setBack(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" variant="primary" disabled={!reason.trim()}>
                    Send back
                  </Button>
                </div>
              </form>
            ) : (
            <div className="growth-inbox-foot">
              {actions}
              <p className="fx-review-keys" aria-hidden="true">
                <span>
                  <kbd className="fx-kbd">J</kbd>
                  <kbd className="fx-kbd">K</kbd> next
                </span>
                <span>
                  <kbd className="fx-kbd">D</kbd> done
                </span>
                <span>
                  <kbd className="fx-kbd">A</kbd> assign
                </span>
                {item.fennec ? (
                  <span>
                    <kbd className="fx-kbd">L</kbd> lead
                  </span>
                ) : null}
                <span>
                  <kbd className="fx-kbd">I</kbd> idea
                </span>
              </p>
            </div>
            )
          }
        >
          {children}
        </ReviewPanel>
      </div>
    </Drawer>
  );
}
