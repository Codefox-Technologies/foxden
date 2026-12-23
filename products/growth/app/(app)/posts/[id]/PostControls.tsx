"use client";

import { useEffect, useState, useTransition } from "react";
import { answerOf, useHeld } from "@/components/shell/answers";
import { HEAD } from "@/lib/brand/head";
import { useRouter } from "next/navigation";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Segmented } from "@/packages/brand/react/Filter";
import { Button, Card } from "@/packages/brand/react/controls";
import { WallTime } from "@/components/social/WallTime";
import { SplitButton } from "@/packages/brand/react/ButtonGroup";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle, useConfirm } from "@/packages/brand/react/Dialog";
import { MenuItem } from "@/packages/brand/react/Popover";
import { Link } from "@/packages/brand/react/Link";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { RepeatDialog, type RepeatRun } from "@/components/social/RepeatDialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Input, Textarea } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import { goesWords } from "@/lib/social/goes-words";
import { POST_LIMITS } from "@/lib/social/words";
import { RELEASE_SAYS } from "@/lib/outward/release-words";
import { ReleaseCard } from "@/components/review/ReleaseCard";
import { wallIn } from "@/lib/time/wall";

type Answer = { error?: string; notice?: string };

const instant = (wall: string) => (wall && !Number.isNaN(new Date(wall).getTime()) ? new Date(wall).toISOString() : "");
const words = (wall: string, zone: string) => {
  const d = new Date(wall);
  if (Number.isNaN(d.getTime())) return "";
  const day = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][d.getDay()];
  const month = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"][d.getMonth()];
  return `on ${day} ${d.getDate()} ${month} at ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}, ${zone}`;
};

const CANNOT_CALL_BACK = "Once people have seen a post it cannot be called back: deleting it later on the network does not undo what was read, shared or copied.";

function longAt(iso: string, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", hour12: false, ...(zone ? { timeZone: zone } : {}) }).formatToParts(new Date(iso));
  const v = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${v("weekday")} ${v("day")} ${v("month")}, ${v("hour")}:${v("minute")}`;
}

/** The next free posting time of every account, or why there is none. */
export type QueueOffer = { at: string } | { error: string; missing: string | null } | null;
type QueueRun = (id: string, input: { version: number; note?: string; atShown: string }) => Promise<Answer>;

function useRun() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = (task: () => Promise<Answer>, after?: () => void) =>
    start(async () => {
      const answer = await answerOf(task());
      if (answer.error) toast(answer.error, { tone: "danger" });
      else {
        toast(answer.notice ?? "Done.", { tone: "success" });
        after?.();
        router.refresh();
      }
    });
  return { pending, run };
}

/** Each carries the version the page drew: a post changed since is refused. */
export function ReleaseControls({
  postId,
  version,
  mayRelease,
  where,
  plannedAt,
  release,
  variant = "card",
  queue = null,
  addToQueue,
  repeat,
}: {
  postId: string;
  version: number;
  mayRelease: boolean;
  where: string;
  plannedAt: string | null;
  release: (id: string, input: { at?: string; version: number; note?: string }) => Promise<Answer>;
  variant?: "card" | "bar";
  queue?: QueueOffer;
  addToQueue?: QueueRun;
  repeat?: { run: RepeatRun; seriesWeekday: number | null; linkedin: boolean; busy: string[] };
}) {
  const [repeating, setRepeating] = useState(false);
  const { pending, run } = useRun();
  const held = useHeld(pending);
  const [open, setOpen] = useState<"now" | "schedule" | "ask" | "ask_at" | "queue" | null>(null);
  const [wall, setWall] = useState("");
  const [zone, setZone] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    if (plannedAt && new Date(plannedAt).getTime() > Date.now() + 60_000) {
      const d = new Date(plannedAt);
      const two = (n: number) => String(n).padStart(2, "0");
      setWall(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`);
    } else setWall(wallIn(60));
  }, [plannedAt]);
  const go = (at?: string) => run(() => release(postId, { at, version, note: note || undefined }), () => setOpen(null));
  const queueAt = queue && "at" in queue ? queue.at : null;
  const queueWords = queueAt ? `${longAt(queueAt, zone)}${zone ? ` on your clock (${zone})` : ""}` : "";
  const dialog = (
    <Dialog open={open !== null} onOpenChange={(v) => !v && setOpen(null)}>
      <DialogContent size="sm" closeLabel="Close">
        <DialogTitle>
          {open === "queue" ? (mayRelease ? "Add it to the queue?" : "Ask to add it to the queue?") : open === "ask" ? "Ask to publish?" : open === "ask_at" ? "Ask to schedule?" : open === "schedule" ? "Schedule this post?" : "Publish this post now?"}
        </DialogTitle>
        <DialogDescription>
          {open === "queue"
            ? mayRelease
              ? `It goes at the next free posting time: ${queueWords}, to ${where}. ${CANNOT_CALL_BACK}`
              : `It waits for a person who can manage ${HEAD.place}, asking for ${queueWords}, the next free posting time for ${where}.`
            : open === "ask"
              ? `It waits for a person who can manage ${HEAD.place}, who publishes it to ${where} or sends it back.`
              : open === "ask_at"
                ? `It waits for a person who can manage ${HEAD.place}, asking for it to go to ${where} ${words(wall, zone)}.`
                : `This goes to ${where} ${open === "schedule" ? words(wall, zone) : "now"}. ${CANNOT_CALL_BACK}`}
        </DialogDescription>
        {variant === "bar" && (open === "schedule" || open === "ask_at") ? (
          <WallTime value={wall} onValueChange={setWall} timeZone={zone || undefined} />
        ) : null}
        {variant === "bar" && (open === "ask" || open === "ask_at" || (open === "queue" && !mayRelease)) ? (
          <Field label="A note for the person who decides" hint="Optional.">
            <Textarea value={note} onValueChange={setNote} rows={2} maxLength={1000} />
          </Field>
        ) : null}
        <DialogFooter>
          <Button variant="secondary" onClick={() => setOpen(null)}>
            Cancel
          </Button>
          {open === "queue" ? (
            <Button variant="primary" loading={pending} disabled={!queueAt || !addToQueue} onClick={() => run(() => addToQueue!(postId, { version, note: note || undefined, atShown: queueAt! }), () => setOpen(null))}>
              {mayRelease ? "Add to queue" : "Ask"}
            </Button>
          ) : (
            <Button variant="primary" loading={pending} disabled={(open === "schedule" || open === "ask_at") && !instant(wall)} onClick={() => go(open === "schedule" || open === "ask_at" ? instant(wall) : undefined)}>
              {open === "ask" || open === "ask_at" ? "Ask" : open === "schedule" ? "Schedule" : "Publish now"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  if (variant === "bar") {
    const noTimes = queue && "error" in queue ? queue : null;
    const queueItem = queueAt ? null : noTimes ? (
      <MenuItem disabled title={noTimes.error}>
        {noTimes.missing ? `Add to queue (set posting times for ${noTimes.missing} first)` : "Add to queue (no free posting time)"}
      </MenuItem>
    ) : null;
    return (
      <>
        {mayRelease ? (
          queueAt ? (
            <SplitButton
              label="Add to queue"
              loading={pending}
              onClick={() => setOpen("queue")}
              menu={
                <>
                  <MenuItem onSelect={() => setOpen("schedule")}>Schedule at a time</MenuItem>
                  <MenuItem onSelect={() => setOpen("now")}>Publish now</MenuItem>
                  {repeat ? <MenuItem onSelect={() => setRepeating(true)}>Repeat it</MenuItem> : null}
                </>
              }
            />
          ) : (
            <SplitButton
              label="Schedule"
              loading={pending}
              onClick={() => setOpen("schedule")}
              menu={
                <>
                  <MenuItem onSelect={() => setOpen("now")}>Publish now</MenuItem>
                  {repeat ? <MenuItem onSelect={() => setRepeating(true)}>Repeat it</MenuItem> : null}
                  {queueItem}
                </>
              }
            />
          )
        ) : queueAt ? (
          <SplitButton
            label="Ask to add to queue"
            loading={pending}
            onClick={() => setOpen("queue")}
            menu={
              <>
                <MenuItem onSelect={() => setOpen("ask_at")}>Ask to schedule at a time</MenuItem>
                <MenuItem onSelect={() => setOpen("ask")}>Ask to publish now</MenuItem>
                {repeat ? <MenuItem onSelect={() => setRepeating(true)}>Ask to repeat it</MenuItem> : null}
              </>
            }
          />
        ) : (
          <SplitButton
            label="Ask to publish"
            loading={pending}
            onClick={() => setOpen("ask")}
            menu={
              <>
                <MenuItem onSelect={() => setOpen("ask_at")}>Ask to schedule at a time</MenuItem>
                {repeat ? <MenuItem onSelect={() => setRepeating(true)}>Ask to repeat it</MenuItem> : null}
                {queueItem}
              </>
            }
          />
        )}
        {dialog}
        {repeat ? <RepeatDialog open={repeating} onClose={() => setRepeating(false)} postId={postId} version={version} mayRelease={mayRelease} plannedAt={plannedAt} seriesWeekday={repeat.seriesWeekday} linkedin={repeat.linkedin} busy={repeat.busy} run={repeat.run} /> : null}
      </>
    );
  }
  return (
    <Card>
      <CardHeader title={mayRelease ? "Publish" : "Ask to publish"} subtitle={mayRelease ? "Now, or at a time. A post saved since you opened it is refused, so what goes is what you see." : `A person who can manage ${HEAD.place} releases a company post. Ask, with a note, and it waits for them.`} />
      <CardBody>
        <div className="growth-stack">
          {mayRelease ? (
            <>
              <WallTime value={wall} onValueChange={setWall} timeZone={zone || undefined} />
              <div className="growth-actions">
                <Button variant="primary" {...held("now", () => setOpen("now"))} leading={<Icon name="send" />}>
                  Publish now
                </Button>
                <Button variant="secondary" {...held("schedule", () => setOpen("schedule"))} disabled={pending || !instant(wall)} leading={<Icon name="calendar-clock" />}>
                  Schedule
                </Button>
              </div>
            </>
          ) : (
            <>
              <Field label="A note for the person who decides" hint="Optional.">
                <Textarea value={note} onValueChange={setNote} rows={2} maxLength={1000} />
              </Field>
              <span>
                <Button variant="primary" loading={pending} onClick={() => setOpen("ask")}>
                  Ask to publish
                </Button>
              </span>
            </>
          )}
        </div>
      </CardBody>
      {dialog}
    </Card>
  );
}

export function WaitingDecision({
  postId,
  version,
  asked,
  askedFor,
  askedBy,
  askedAt,
  note,
  queueNext = null,
  where,
  decide,
  waitingFor,
  release,
  sendBack,
}: {
  postId: string;
  version: number;
  asked: string;
  askedFor: string | null;
  askedBy: string | null;
  askedAt: string | null;
  note: string | null;
  /** Whether this viewer releases it; anyone else reads `waitingFor` in the pair's place. */
  decide: boolean;
  waitingFor: string;
  /** A queued ask whose time passed: the next free posting time it goes at, as asked. */
  queueNext?: string | null;
  where: string;
  release: (id: string, input: { at?: string; asAsked: boolean; version: number; asked: string; atShown?: string }) => Promise<Answer>;
  sendBack: (id: string, input: { reason: string; version: number; asked: string }) => Promise<Answer>;
}) {
  const [when, setWhen] = useState<"asked" | "now" | "later">("asked");
  const [wall, setWall] = useState("");
  const [zone, setZone] = useState("");
  useEffect(() => {
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    setWall(wallIn(60));
  }, []);
  const goes = when === "asked" && queueNext ? `at the next free posting time, ${longAt(queueNext, zone)}${zone ? ` on your clock (${zone})` : ""}` : goesWords({ when, askedFor, wall: words(wall, zone), zone });
  const later = when === "later" ? instant(wall) : "";
  const choice = { asAsked: when === "asked", at: later || undefined, version, asked, ...(when === "asked" && queueNext ? { atShown: queueNext } : {}) };
  return (
    <ReleaseCard
      // In brackets, so two times never run together ("...14:00 UTC 5 hours ago").
      asks={
        <>
          {askedFor ? (
            <>
              publish it on <LocalTime at={askedFor} format="datetime" />
            </>
          ) : (
            "publish it now"
          )}
          {askedAt ? (
            <span className="growth-review-ago">
              {" "}
              (asked <LocalTime at={askedAt} format="relative" />)
            </span>
          ) : null}
        </>
      }
      by={{ name: askedBy ?? "An assistant" }}
      at={null}
      note={note}
      release={
        decide
          ? {
              says: RELEASE_SAYS.post(where, goes),
              blocked: when === "later" && !later ? "Choose a day and a time it goes." : null,
              release: { shape: "input", act: ((input: typeof choice) => release(postId, input)) as (input: never) => Promise<Answer>, input: choice },
              sendBack: { shape: "input", act: ((input: { reason: string; version: number; asked: string }) => sendBack(postId, input)) as (input: never) => Promise<Answer>, input: { version, asked } },
              reasonMax: POST_LIMITS.reason,
              stays: "Nothing is posted.",
            }
          : null
      }
      waitingFor={waitingFor}
    >
      {decide ? (
        <>
          <div className="growth-review-when">
            <Segmented
              label="When it goes"
              size="sm"
              value={when}
              onValueChange={(v) => setWhen(v as "asked" | "now" | "later")}
              options={[
                { value: "asked", label: askedFor || queueNext ? "As asked" : "As asked: now" },
                { value: "now", label: "Now" },
                { value: "later", label: "Another time" },
              ]}
            />
          </div>
          {when === "asked" && queueNext ? <p className="growth-muted">{`The next free posting time, ${longAt(queueNext, zone)}.`}</p> : null}
          {when === "later" ? (
            <WallTime value={wall} onValueChange={setWall} timeZone={zone || undefined} />
          ) : null}
        </>
      ) : null}
    </ReleaseCard>
  );
}

/** Off the schedule: anyone who may edit it. Change its time: its decider. */
export function ScheduledControls({ postId, publishAt, mayChange, unschedule, changeTime }: { postId: string; publishAt: string; mayChange: boolean; unschedule: (id: string) => Promise<Answer>; changeTime: (id: string, at: string) => Promise<Answer> }) {
  const { pending, run } = useRun();
  const held = useHeld(pending);
  const confirm = useConfirm();
  const [wall, setWall] = useState("");
  const [zone, setZone] = useState("");
  useEffect(() => {
    setZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const d = new Date(publishAt);
    const two = (n: number) => String(n).padStart(2, "0");
    setWall(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`);
  }, [publishAt]);
  return (
    <div className="growth-stack">
      {mayChange ? <WallTime value={wall} onValueChange={setWall} timeZone={zone || undefined} /> : null}
      <div className="growth-actions">
        {mayChange ? (
          <Button variant="secondary" {...held("time", () => run(() => changeTime(postId, instant(wall))))} disabled={pending || !instant(wall)}>
            Change the time
          </Button>
        ) : null}
        <Button
          variant="ghost"
          {...held("off", async () => {
            if (!(await confirm({ title: "Take it off the schedule?", message: "It goes back to a draft and goes nowhere until someone schedules it again.", confirmLabel: "Take it off" }))) return;
            run(() => unschedule(postId));
          })}
          leading={<Icon name="calendar-x" />}
        >
          Take it off the schedule
        </Button>
      </div>
    </div>
  );
}

/**
 * Names exactly the lines it sends. A line "not known" is never among them: a person says first whether it is
 * there.
 */
export function PublishAgain({ postId, lines, again }: { postId: string; lines: string[]; again: (id: string) => Promise<Answer> }) {
  const { pending, run } = useRun();
  const [open, setOpen] = useState(false);
  if (!lines.length) return null;
  return (
    <>
      <span>
        <Button variant="secondary" loading={pending} onClick={() => setOpen(true)} leading={<Icon name="send" />}>
          Publish again where it did not go
        </Button>
      </span>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent size="sm" closeLabel="Close">
          <DialogTitle>Publish again where it did not go?</DialogTitle>
          <DialogDescription>{`This goes now to ${lines.join("; ")}, and nowhere else. ${CANNOT_CALL_BACK}`}</DialogDescription>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" loading={pending} onClick={() => run(() => again(postId), () => setOpen(false))}>
              Publish again
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function TargetActions({ postId, accountId, state, network, mayRelease, resolve }: { postId: string; accountId: string; state: string; network: string; mayRelease: boolean; resolve: (id: string, accountId: string, outcome: "published" | "not_published", url?: string) => Promise<Answer> }) {
  const { pending, run } = useRun();
  const held = useHeld(pending);
  const [url, setUrl] = useState("");
  if (!mayRelease) return null;
  if (state === "unknown") {
    return (
      <div className="growth-stack">
        <Field label={`Its address on ${network}, if it is there`} hint="Optional.">
          <Input type="url" value={url} onValueChange={setUrl} placeholder="https://" />
        </Field>
        <div className="growth-actions">
          <Button size="sm" variant="secondary" {...held("there", () => run(() => resolve(postId, accountId, "published", url || undefined)))}>
            It is there
          </Button>
          <Button size="sm" variant="secondary" {...held("not there", () => run(() => resolve(postId, accountId, "not_published")))}>
            It is not there
          </Button>
        </div>
      </div>
    );
  }
  return null;
}

/** At most once every ten minutes per post (the server says when it was too soon). */
export function ReadAgain({ postId, read }: { postId: string; read: (id: string) => Promise<Answer> }) {
  const { pending, run } = useRun();
  return (
    <Button size="sm" variant="secondary" loading={pending} onClick={() => run(() => read(postId))} leading={<Icon name="refresh-cw" />}>
      Read again
    </Button>
  );
}

/** Nothing goes until a person releases it. */
export function DraftFollowUp({ postId, draft }: { postId: string; draft: (id: string) => Promise<Answer & { id?: string }> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="secondary"
      loading={pending}
      onClick={() =>
        start(async () => {
          const answer = await answerOf(draft(postId));
          if (answer.id) router.push(`/posts/${answer.id}`);
          else toast(answer.error ?? "The follow-up could not be drafted. Try again.", { tone: "danger" });
        })
      }
      leading={<Icon name="pencil" />}
    >
      {pending ? "Drafting…" : "Draft a follow-up"}
    </Button>
  );
}

/** Stop the rest puts the copies not gone yet back to drafts at their times; never held. */
export function RepeatStrip({ postId, index, times, items, stopped, stop }: { postId: string; index: number; times: number; items: Array<{ id: string; index: number; at: string | null; state: string; words: string }>; stopped: boolean; stop: (id: string) => Promise<Answer> }) {
  const { pending, run } = useRun();
  const [asking, setAsking] = useState(false);
  const left = items.filter((i) => i.state === "scheduled" || i.state === "waiting").length;
  return (
    <Card>
      <CardHeader title={`Repeat ${index} of ${times}`} subtitle={stopped ? "The rest were stopped." : "Each is a post of its own: change one and the others stay as they are."} />
      <CardBody>
        <ol className="growth-repeat-dates" aria-label="The repeats">
          {items.map((i) => (
            <li key={i.id} data-current={i.id === postId || undefined}>
              <Link href={`/posts/${i.id}`}>
                {i.index}. {i.at ? <LocalTime at={i.at} format="datetime" /> : "No time"}
              </Link>
              <span className="growth-muted">{i.words}</span>
            </li>
          ))}
        </ol>
        {left ? (
          <span>
            <Button variant="ghost" loading={pending} onClick={() => setAsking(true)} leading={<Icon name="calendar-x" />}>
              Stop the rest
            </Button>
          </span>
        ) : null}
        <Dialog open={asking} onOpenChange={setAsking}>
          <DialogContent size="sm" closeLabel="Close">
            <DialogTitle>{left === 1 ? "Take the repeat still to come off the schedule?" : `Take the ${left} repeats still to come off the schedule?`}</DialogTitle>
            <DialogDescription>They become drafts at their times; nothing that went is touched.</DialogDescription>
            <DialogFooter>
              <Button variant="secondary" onClick={() => setAsking(false)}>
                Cancel
              </Button>
              <Button variant="primary" loading={pending} onClick={() => run(() => stop(postId), () => setAsking(false))}>
                Stop the rest
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </CardBody>
    </Card>
  );
}
