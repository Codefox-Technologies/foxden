"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ActionState } from "@codefox/shared/http/action.ts";
import { answerOf, useHeld } from "@/components/shell/answers";
import { HBars } from "@/packages/brand/react/Charts";
import { EmptyState } from "@/packages/brand/react/feedback";
import { Button } from "@/packages/brand/react/controls";
import { TimeInput } from "@/packages/brand/react/DateField";
import { DialogFooter, Drawer, DrawerHeader } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Alert } from "@/packages/brand/react/Notice";
import { Picker } from "@/packages/brand/react/Picker";
import { MultiSelect } from "@/packages/brand/react/TagInput";
import { ToggleGroup } from "@/packages/brand/react/Toggle";
import { toast } from "@/packages/brand/react/Toaster";
import { AccountFace } from "@/components/social/AccountFace";
import type { PostingTime, SocialAccountKind } from "@/lib/db/schema/social";
import { bestHour, type Sample } from "@/lib/social/best-hours";
import { hhmm, minutesOf, nextFreeTimes } from "@/lib/social/free-times";
import type { NetworkId } from "@/lib/social/networks/types";
import { QUEUE_LIMITS } from "@/lib/social/words";
import { HEAD } from "@/lib/brand/head";

export interface PostingTimesInfo {
  accountId: string;
  network: NetworkId;
  networkLabel: string;
  handle: string;
  displayName: string;
  whose: "company" | "mine" | "someone";
  kind: SocialAccountKind;
  zone: string | null;
  times: PostingTime[];
  /** In the next 60 days (ISO). */
  taken: string[];
  /** Read on the viewer's clock here. */
  samples: Sample[];
  mayChange: boolean;
  /** A new connection of an account that had posting times before it was disconnected: those, offered once. */
  earlier: { zone: string; times: PostingTime[] } | null;
  /** The other accounts of the same voice. */
  siblings: Array<{ id: string; label: string }>;
}

/** Answers the queued posts it left off a posting time, each with its time then: what Move them moves. */
type Save = (input: { account: string; zone: string; times: PostingTime[]; copyTo: string[] }) => Promise<ActionState & { stranded?: Record<string, string> }>;

const DAYS = [
  { value: "1", label: "Mon" },
  { value: "2", label: "Tue" },
  { value: "3", label: "Wed" },
  { value: "4", label: "Thu" },
  { value: "5", label: "Fri" },
  { value: "6", label: "Sat" },
  { value: "7", label: "Sun" },
];
const WEEKDAYS = ["1", "2", "3", "4", "5"];

interface Row {
  key: number;
  time: string;
  days: string[];
}

function rowsOf(times: readonly PostingTime[]): Row[] {
  const byMinute = new Map<number, string[]>();
  for (const t of times) byMinute.set(t.m, [...(byMinute.get(t.m) ?? []), String(t.d)]);
  return [...byMinute].sort((a, b) => a[0] - b[0]).map(([m, days], i) => ({ key: i, time: hhmm(m), days }));
}

/** A row with no time or no day says nothing. */
function timesOf(rows: readonly Row[]): PostingTime[] {
  const seen = new Map<string, PostingTime>();
  for (const r of rows) {
    const m = minutesOf(r.time);
    if (m === null) continue;
    for (const d of r.days) seen.set(`${d}:${m}`, { d: Number(d), m });
  }
  return [...seen.values()].sort((a, b) => a.d - b.d || a.m - b.m);
}

/** A manager changes the company's, the owner their own. */
export function PostingTimesDrawer({ info, open, onClose, save, moveStranded }: { info: PostingTimesInfo; open: boolean; onClose: () => void; save: Save; moveStranded: (account: string, seen: Record<string, string>) => Promise<ActionState> }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const held = useHeld(pending);
  const [viewerZone, setViewerZone] = useState("UTC");
  const [zone, setZone] = useState(info.zone ?? "");
  const [rows, setRows] = useState<Row[]>(() => rowsOf(info.times));
  const [copyTo, setCopyTo] = useState<string[]>([]);
  const [now, setNow] = useState<Date | null>(null);
  const [seen, setSeen] = useState<Record<string, string>>({});
  const stranded = Object.keys(seen).length;
  useEffect(() => {
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    setViewerZone(own);
    setNow(new Date());
    if (!info.zone) setZone(own);
  }, [info.zone]);
  useEffect(() => {
    if (!open) return;
    setRows(rowsOf(info.times));
    setZone(info.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    setCopyTo([]);
  }, [open, info.times, info.zone]);
  useEffect(() => {
    if (!open) setSeen({});
  }, [open]);

  const zones = useMemo(() => {
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    const first = [viewerZone, ...(info.zone && info.zone !== viewerZone ? [info.zone] : [])];
    return [...first, ...all.filter((z) => !first.includes(z))].map((z) => ({ value: z, label: z.replace(/_/g, " "), ...(z === viewerZone ? { hint: "Your clock" } : {}) }));
  }, [viewerZone, info.zone]);

  const times = timesOf(rows);
  const best = bestHour(info.samples, viewerZone, { network: info.network, kind: info.kind });
  const free = now && zone && times.length ? nextFreeTimes({ schedules: [{ accountId: info.accountId, label: info.networkLabel, zone, times }], taken: { [info.accountId]: info.taken }, from: now, count: 5 }) : null;
  const perDayOver = DAYS.some((d) => times.filter((t) => String(t.d) === d.value).length > QUEUE_LIMITS.perDay);
  const tooMany = times.length > QUEUE_LIMITS.total || perDayOver;
  const ro = !info.mayChange;

  const addBest = (hour: string) =>
    setRows((list) => {
      const at = list.find((r) => r.time === hour);
      if (at) return list.map((r) => (r === at ? { ...r, days: [...new Set([...r.days, ...WEEKDAYS])] } : r));
      return [...list, { key: Math.max(-1, ...list.map((r) => r.key)) + 1, time: hour, days: WEEKDAYS }];
    });

  const onSave = () =>
    start(async () => {
      const done = await answerOf(save({ account: info.accountId, zone, times, copyTo }));
      if (done.error) {
        toast(done.error, { tone: "danger" });
        return;
      }
      toast(done.notice ?? "Saved.", { tone: "success" });
      router.refresh();
      // Nothing moves by itself: posts left off a posting time are said here, for a person to move.
      if (done.stranded) setSeen(done.stranded);
      else onClose();
    });
  const onMove = () =>
    start(async () => {
      const done = await answerOf(moveStranded(info.accountId, seen));
      if (done.error) toast(done.error, { tone: "danger" });
      else toast(done.notice ?? "Moved.", { tone: "success" });
      setSeen({});
      router.refresh();
    });

  return (
    <Drawer open={open} onClose={onClose} size="md">
      <DrawerHeader
        title={
          <span className="growth-pt-title">
            <AccountFace network={info.network} name={info.displayName || info.handle} whose={info.whose} logo={null} />
            Posting times
          </span>
        }
        subtitle={`${info.networkLabel}, ${info.handle}`}
      />
      <div className="growth-pt">
        {stranded ? (
          <Alert tone="warning" title={`${stranded === 1 ? "A post in the queue sits at a time that is" : `${stranded} posts in the queue sit at times that are`} no longer a posting time`} size="sm">
            <span>{stranded === 1 ? "It still goes then." : "They still go then."} </span>
            <Button size="sm" variant="secondary" {...held("move", onMove)}>
              Move {stranded === 1 ? "it to the next free time" : "them to the next free times"}
            </Button>
          </Alert>
        ) : null}
        {ro ? <p className="growth-muted">{info.whose === "company" ? `A person who can manage ${HEAD.place} changes them.` : "Only its owner changes them."}</p> : null}
        {info.earlier && !times.length && !ro ? (
          <Alert tone="info" title="It had posting times before" size="sm">
            <span>When this account was last connected it had {info.earlier.times.length} posting times on {info.earlier.zone}. </span>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setRows(rowsOf(info.earlier!.times));
                setZone(info.earlier!.zone);
              }}
            >
              Use its earlier posting times
            </Button>
          </Alert>
        ) : null}
        <Field label="Clock" hint="Posting times are on this clock, whatever the clock of the person adding to the queue.">
          <Picker value={zone} onValueChange={setZone} options={zones} search disabled={ro} />
        </Field>
        <section className="growth-pt-times" aria-label="Times">
          <span className="growth-pt-label">Times</span>
          {rows.length === 0 ? <EmptyState bare headingLevel={3} title="No posting times" hint="Add to queue is off for this account; Schedule still works." /> : null}
          {rows.map((r, i) => (
            <div key={r.key} className="growth-pt-row">
              <TimeInput label={`Time ${i + 1}`} value={r.time} step={5} size="sm" disabled={ro} onValueChange={(t) => setRows((list) => list.map((x) => (x.key === r.key ? { ...x, time: t } : x)))} />
              <ToggleGroup type="multiple" size="sm" label={`Days for ${r.time || `time ${i + 1}`}`} items={DAYS} value={r.days} readOnly={ro} onValueChange={(days) => setRows((list) => list.map((x) => (x.key === r.key ? { ...x, days } : x)))} className="growth-pt-days" />
              {ro ? null : (
                <Button type="button" size="sm" variant="ghost" className="fx-btn-icon" aria-label={`Remove ${r.time || `time ${i + 1}`}`} onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}>
                  <Icon name="trash" />
                </Button>
              )}
            </div>
          ))}
          {ro ? null : (
            <span>
              <Button type="button" size="sm" variant="ghost" disabled={rows.length >= QUEUE_LIMITS.perDay} onClick={() => setRows((list) => [...list, { key: Math.max(-1, ...list.map((x) => x.key)) + 1, time: "12:00", days: WEEKDAYS }])}>
                <Icon name="plus" /> Add a time
              </Button>
            </span>
          )}
          {tooMany ? <p className="growth-pt-over">At most {QUEUE_LIMITS.perDay} times a day and {QUEUE_LIMITS.total} in all.</p> : null}
        </section>
        <section className="growth-pt-best" aria-label="Its best hour">
          <span className="growth-pt-label">Its best hour, from its own figures</span>
          {"hour" in best ? (
            <>
              <p>{best.sentence}</p>
              <HBars label={`Median ${best.unit} by the hour posts went out (on your clock)`} rows={best.top.map((h) => ({ label: `${h.hour} (${h.count} posts)`, value: h.median }))} ordered tableView="hidden" />
              {ro || WEEKDAYS.every((d) => times.some((t) => String(t.d) === d && hhmm(t.m) === best.hour)) ? null : (
                <span>
                  <Button type="button" size="sm" variant="secondary" onClick={() => addBest(best.hour)}>
                    Add {best.hour} on weekdays
                  </Button>
                </span>
              )}
              <p className="growth-muted">Hours only: weekdays are not told apart, there would be too few posts in each.</p>
            </>
          ) : (
            <p className="growth-muted">{best.words}</p>
          )}
        </section>
        <section className="growth-pt-next" aria-label="Next free times">
          <span className="growth-pt-label">Next free times</span>
          {free && "times" in free ? (
            <ul className="growth-pt-next-list">
              {free.times.map((t) => (
                <li key={t.toISOString()}>
                  <LocalTime at={t} format="datetime" tz={zone} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="growth-muted">{free && "error" in free ? free.error : "None until it has posting times."}</p>
          )}
        </section>
        {!ro && info.siblings.length ? (
          <Field label="Use these times for" hint="On save, these accounts get the same times and clock.">
            <MultiSelect label="Use these times for" options={info.siblings.map((s) => ({ value: s.id, label: s.label }))} value={copyTo} onValueChange={setCopyTo} />
          </Field>
        ) : null}
      </div>
      {ro ? null : (
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loadingLabel="Saving…" {...held("save", onSave)} disabled={pending || tooMany || !zone}>
            Save
          </Button>
        </DialogFooter>
      )}
    </Drawer>
  );
}
