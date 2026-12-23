"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { DateTimeField } from "@/packages/brand/react/DateField";
import { Segmented } from "@/packages/brand/react/Filter";
import { ReviewPanel } from "@/packages/brand/react/ReviewQueue";
import { StateShape } from "@/components/moments/StateMark";
import { wallIn } from "@/lib/time/wall";
import { heldNow, hold, useHeld } from "./held";
import { SendBackForm } from "./ReleasePair";
import { runCall, withChoices, type Decision, type WhenChoice } from "./types";
import { whenWords } from "./When";

/** Each writes its words into the reason the asker reads. */
const CHIPS = ["Wrong day or time", "Change the words", "Change the picture", "Not now"];

/**
 * The item's own action runs only after the Undo window (`./held.ts`). Moves use the router's replace,
 * so Close goes back to the page under the drawer in one step.
 */
export function ReviewDrawer({
  queue,
  current,
  heading,
  decision,
  readOnly,
  children,
}: {
  queue: ReadonlyArray<{ key: string; href: string }>;
  /** Null when the ask no longer waits. */
  current: string | null;
  heading: string;
  /** Null when it is not this person's to decide. */
  decision: Decision | null;
  readOnly?: ReactNode;
  children: ReactNode;
}) {
  const router = useRouter();
  const { held, done } = useHeld();
  const [released, setReleased] = useState(false);
  const [back, setBack] = useState(false);
  const [clear, setClear] = useState(false);
  const [when, setWhen] = useState<WhenChoice>({ pick: "asked", at: "" });
  const [changing, setChanging] = useState(false);
  const [wall, setWall] = useState("");
  const direction = useRef<1 | -1>(1);
  // A move or close that comes after the drawer closed, after the address left the review, or after J or K
  // moved on, is not made.
  const mounted = useRef(true);
  const showing = useRef(current);
  showing.current = current;
  const later = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    mounted.current = true;
    const pending = later.current;
    return () => {
      mounted.current = false;
      for (const t of pending) clearTimeout(t);
    };
  }, []);
  const stillOn = (key: string | null) => mounted.current && showing.current === key && window.location.pathname.startsWith("/review/");
  const soon = (ms: number, then: () => void) => {
    later.current.push(setTimeout(then, ms));
  };
  useEffect(() => {
    setReleased(false);
    setBack(false);
    setWhen({ pick: "asked", at: "" });
    setChanging(false);
    setWall(wallIn(60));
  }, [current]);

  const close = () => router.back();
  const visible = queue.filter((q) => !held.has(q.key) || q.key === current);
  const at = current ? visible.findIndex((q) => q.key === current) : -1;
  const go = (to: { href: string } | undefined, dir: 1 | -1) => {
    if (!to) return;
    direction.current = dir;
    router.replace(to.href, { scroll: false });
  };
  // The next ask still waiting, else the one before it, else the all-clear.
  const onward = () => {
    const left = queue.filter((q) => !heldNow().has(q.key));
    const after = queue.slice(queue.findIndex((q) => q.key === current) + 1).find((q) => !heldNow().has(q.key));
    const next = after ?? left.at(-1);
    if (next) return go(next, 1);
    setClear(true);
    const was = showing.current;
    soon(1800, () => {
      if (stillOn(was)) close();
    });
  };

  const timed = decision?.when;
  const choice: WhenChoice = when.pick === "later" ? { pick: "later", at: wall ? new Date(wall).toISOString() : "" } : when;
  const release = () => {
    if (!decision || decision.blocked || !current || released) return;
    if (choice.pick === "later" && !choice.at) return;
    const key = current;
    const call = withChoices(decision.release, { when: timed ? choice : undefined, kind: timed?.kind });
    const goesAt = choice.pick === "later" ? choice.at : choice.pick === "now" ? null : (decision.done.at ?? null);
    const words = goesAt ? `${decision.done.words} ${whenWords(new Date(goesAt), new Date())}.` : choice.pick === "now" && timed ? "Released. It goes now." : decision.done.words;
    setReleased(true);
    // The window starts with the press; only the move waits, so the green "Released" is seen first.
    hold(key, { words, failWords: "Not released", run: () => runCall(call), after: () => router.refresh() });
    soon(480, () => {
      if (stillOn(key)) onward();
    });
  };
  const sendBack = (said: string) => {
    if (!decision?.sendBack || !current) return;
    const key = current;
    const call = decision.reason ? withChoices(decision.sendBack, { reason: said }) : decision.sendBack;
    hold(key, { words: decision.sendBackDone, failWords: "Not sent back", run: () => runCall(call), after: () => router.refresh() });
    onward();
  };

  const footNote = decision ? (
    <div className="growth-review-confirm">
      {decision.blocked ? (
        <p className="growth-review-blocked">{decision.blocked}</p>
      ) : timed && when.pick === "now" ? (
        <p>{`${timed.reach} It goes now. ${timed.cannotCallBack}`}</p>
      ) : timed && when.pick === "later" ? (
        <p>{`${timed.reach} It goes ${choice.at ? whenWords(new Date(choice.at), new Date()) : "at the time you choose"}, and is checked again then.`}</p>
      ) : (
        <p>{decision.confirm}</p>
      )}
      {timed && !decision.blocked ? (
        changing ? (
          <div className="growth-review-when">
            <Segmented
              label="When it goes"
              size="sm"
              value={when.pick}
              onValueChange={(v) => setWhen({ pick: v as WhenChoice["pick"], at: "" })}
              options={[
                { value: "asked", label: timed.askedFor ? "As asked" : "As asked: now" },
                ...(timed.askedFor ? [{ value: "now", label: "Now" }] : []),
                { value: "later", label: "Another time" },
              ]}
            />
            {when.pick === "later" ? <DateTimeField label="Day it goes" timeLabel="Time" value={wall} min={wallIn(5)} onValueChange={setWall} timeZone={Intl.DateTimeFormat().resolvedOptions().timeZone} /> : null}
          </div>
        ) : (
          <button type="button" className="growth-review-change" onClick={() => setChanging(true)}>
            Release it now or at another time
          </button>
        )
      ) : null}
    </div>
  ) : readOnly ? (
    <div className="growth-review-confirm">{readOnly}</div>
  ) : undefined;

  const backFoot = back && decision?.sendBack ? (
    <SendBackForm max={decision.reasonMax} chips={CHIPS} reason={decision.reason} label={decision.sendBackLabel ?? "Send back"} sentence={decision.reason ? undefined : decision.sendBackDone} onSend={sendBack} onCancel={() => setBack(false)} />
  ) : undefined;

  return (
    <ReviewPanel
      heading={heading}
      mark={<StateShape state={clear ? "published" : "waiting"} />}
      position={at >= 0 ? { index: at + 1, total: visible.length } : undefined}
      progress={done + visible.length > 0 ? done / (done + visible.length) : undefined}
      onPrevious={at > 0 ? () => go(visible[at - 1], -1) : undefined}
      onNext={at >= 0 && at < visible.length - 1 ? () => go(visible[at + 1], 1) : undefined}
      onClose={close}
      itemKey={current ?? "gone"}
      direction={direction.current}
      onRelease={decision && !decision.blocked && !(choice.pick === "later" && !choice.at) ? release : undefined}
      released={released}
      onSendBack={decision?.sendBack ? () => setBack(true) : undefined}
      foot={backFoot}
      footNote={footNote}
      clear={clear}
      words={decision?.sendBackLabel ? { sendBack: decision.sendBackLabel } : {}}
    >
      {children}
    </ReviewPanel>
  );
}
