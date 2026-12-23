"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PressButton, answerOf } from "@/components/shell/answers";
import { Button } from "@/packages/brand/react/controls";
import { Drawer } from "@/packages/brand/react/Dialog";
import { Field } from "@/packages/brand/react/Form";
import { Icon } from "@/packages/brand/react/icons";
import { Textarea } from "@/packages/brand/react/inputs";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { ReviewPanel, useReviewKeys } from "@/packages/brand/react/ReviewQueue";
import { toast } from "@/packages/brand/react/Toaster";
import { NetworkMarks } from "@/components/moments/NetworkMarks";
import { PreviewTabs } from "@/components/social/PreviewTabs";
import { wallOf } from "@/components/calendar/entry";
import type { DraftGapState, GapDraft } from "@/app/(app)/calendar/actions";
import { seriesGaps } from "@/lib/social/series-gaps";
import type { NetworkId } from "@/lib/social/networks/types";
import { renderTarget } from "@/lib/social/render";
import type { PickItem } from "@/app/(app)/studio/actions";
import { askItem } from "./batch-ask";
import { ItemAttempts } from "./item-attempts";
import { MaterialPicker, type PickTab } from "./press/MaterialPicker";
import { PRESS_ICON, type PressLimits, type PressSource } from "./press/sources";
import { sightAdmin } from "./sighting";

/** Material only: the series' own line and posts are already read, and a quote is the composer's. */
const GAP_LIMITS: PressLimits = { material: 5, growth: 0, quotes: 0 };
import "@/components/studio/press/press.css";

export interface GapAccount {
  id: string;
  network: NetworkId;
  networkLabel: string;
  handle: string;
  displayName: string;
  practice: boolean;
  whose: "company" | "mine" | "someone";
  limits: Record<string, unknown>;
}

type Item = { day: string; week: number } & ({ state: "idle" } | { state: "drafting" } | { state: "ready"; draft: GapDraft } | { state: "failed"; error: string } | { state: "used"; postId: string });

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayShort = (day: string) => {
  const d = new Date(`${day}T12:00:00Z`);
  return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};

/**
 * One ask per gap, one after another, each with its own request id. Use it makes a draft post on the
 * series' day, never scheduled. Closing loses nothing: the drafts are in Studio and on their weeks.
 */
export function GapsDrawer({
  series,
  past,
  accounts,
  ready,
  days,
  focus,
  onClose,
  draft,
  use,
  discard,
  saveAbout,
  material,
}: {
  series: { id: string; name: string; weekday: number | null; about: string; dated: string[] };
  past: Array<{ text: string; networks: NetworkId[] }>;
  accounts: GapAccount[];
  ready: GapDraft[];
  days: string[];
  focus?: string | null;
  onClose: () => void;
  draft: (input: { seriesId: string; day: string; brief: string; materialIds: string[]; timeZone: string; againOf?: string | null; attempt?: string }) => Promise<DraftGapState>;
  use: (draftId: string) => Promise<{ error?: string; postId?: string }>;
  discard: (draftId: string) => Promise<{ error?: string }>;
  saveAbout: (seriesId: string, about: string) => Promise<{ error?: string; notice?: string }>;
  /** Calls, meetings and pages, while material is on. */
  material?: { tabs: PickTab[]; pick: (tab: PickTab, q: string) => Promise<{ items: PickItem[]; unavailable: string[] }>; inbox?: string };
}) {
  const [zone, setZone] = useState("UTC");
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => {
    const z = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    setZone(z);
    setToday(wallOf(new Date().toISOString(), z).day);
  }, []);
  // On this clock; a week with a ready draft of this person's is one too.
  const gaps = useMemo(() => (today === null ? [] : seriesGaps([series], days, today, () => series.dated.map((at) => wallOf(at, zone).day)).filter((g) => !focus || g.day === focus)), [series, days, today, zone, focus]);
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    setItems(gaps.map((g) => {
      const has = ready.find((r) => r.day === g.day);
      return has ? { day: g.day, week: g.week, state: "ready", draft: has } : { day: g.day, week: g.week, state: "idle" };
    }));
  }, [gaps, ready]);
  const [at, setAt] = useState(0);
  const [dir, setDir] = useState<1 | -1>(1);
  const [about, setAbout] = useState(series.about);
  const [picked, setPicked] = useState<PressSource[]>([]);
  const [picking, setPicking] = useState(false);
  const [running, setRunning] = useState(false);
  // One request id per week, kept only while its answer is unknown.
  const attempts = useRef(new ItemAttempts());
  // What the weeks should cover changed: every next ask is a new one.
  useEffect(() => attempts.current.renewAll(), [about, picked]);
  const panel = useRef<HTMLDivElement>(null);
  const step = useCallback((by: 1 | -1) => {
    setDir(by);
    setAt((i) => Math.min(Math.max(0, i + by), Math.max(0, items.length - 1)));
  }, [items.length]);
  useReviewKeys(panel, { onNext: () => step(1), onPrevious: () => step(-1) }, items.length > 1);

  const set = (day: string, next: Partial<Item> & { state: Item["state"] }) => setItems((all) => all.map((i) => (i.day === day ? ({ ...i, ...next } as Item) : i)));
  const one = async (item: Pick<Item, "day">, againOf?: string) => {
    set(item.day, { state: "drafting" });
    // Foxden Admin sees the person first when material is read, on every week's ask.
    const inbox = picked.length ? material?.inbox : undefined;
    const answer = await askItem(attempts.current, item.day, (attempt) => draft({ seriesId: series.id, day: item.day, brief: about, materialIds: picked.map((p) => p.id), timeZone: zone, againOf: againOf ?? null, attempt }), { again: Boolean(againOf), sight: inbox ? () => sightAdmin(inbox) : null });
    if ("thrown" in answer || answer.error || !answer.draft) set(item.day, { state: "failed", error: ("thrown" in answer ? null : answer.error) ?? "The draft could not be made just now. Try again in a minute." });
    else set(item.day, { state: "ready", draft: answer.draft });
  };
  const draftAll = async () => {
    setRunning(true);
    for (const item of items) if (item.state === "idle" || item.state === "failed") await one(item);
    setRunning(false);
  };
  const useOne = async (item: Item) => {
    if (item.state !== "ready") return false;
    const done = await answerOf(use(item.draft.draftId));
    if (done.error) {
      toast(done.error, { tone: "danger" });
      return false;
    }
    set(item.day, { state: "used", postId: done.postId! });
    return true;
  };
  const useAll = async () => {
    let n = 0;
    for (const item of items) if (await useOne(item)) n += 1;
    if (n) toast(`${n === 1 ? "A draft post is" : `${n} draft posts are`} on the calendar. Nothing goes until someone schedules ${n === 1 ? "it" : "them"}.`, { tone: "success" });
  };
  const current = items[at];
  const readyCount = items.filter((i) => i.state === "ready").length;
  const idle = items.filter((i) => i.state === "idle" || i.state === "failed").length;
  const previewsOf = (d: GapDraft) =>
    accounts.map((a) => ({
      accountId: a.id,
      network: a.network,
      networkLabel: a.networkLabel,
      handle: a.handle,
      displayName: a.displayName,
      practice: a.practice,
      whose: a.whose,
      went: false,
      rendition: renderTarget({ text: d.text, versions: Object.fromEntries(Object.entries(d.versions).map(([k, v]) => [k, { text: v }])), link: d.link ? { url: d.link, title: "", description: "", image: null, fetch: "ok" } : null, media: [] }, a).rendition,
    }));

  return (
    <Drawer open onClose={onClose} aria-label={`${series.name}: empty weeks`}>
      <div ref={panel} className="growth-gaps">
        <ReviewPanel
          heading={`${series.name}: ${gaps.length === 1 ? "1 empty week" : `${gaps.length} empty weeks`}`}
          mark={<NetworkMarks channels={[...new Set(accounts.map((a) => a.network))]} size="sm" />}
          position={items.length > 1 ? { index: at + 1, total: items.length } : undefined}
          progress={items.length ? items.filter((i) => i.state === "ready" || i.state === "used").length / items.length : undefined}
          onPrevious={items.length > 1 ? () => step(-1) : undefined}
          onNext={items.length > 1 ? () => step(1) : undefined}
          onClose={onClose}
          itemKey={current?.day}
          direction={dir}
          foot={
            <div className="growth-gaps-foot">
              <span className="growth-gaps-note">Each becomes a draft post in the series on its day. Nothing goes until someone schedules it.</span>
              {readyCount > 1 ? (
                <PressButton variant="primary" onPress={useAll} disabled={running}>
                  {readyCount === 2 ? "Use both" : "Use all"}
                </PressButton>
              ) : null}
            </div>
          }
        >
          <div className="growth-gaps-body">
            <Field label="What should these weeks cover?" hint="It follows the series' last three posts, below.">
              <Textarea value={about} onValueChange={setAbout} rows={2} autoGrow maxLength={600} />
            </Field>
            {material?.tabs.length ? (
              <div className="growth-press-from">
                <span className="growth-press-from-label">From</span>
                <ul className="growth-press-chips" aria-label="What the weeks are written from">
                  {picked.map((src) => (
                    <li key={src.id} className="growth-press-chip" data-kind={src.kind}>
                      <span className="growth-press-chip-mark" aria-hidden="true">
                        <Icon name={PRESS_ICON[src.kind]} size={14} />
                      </span>
                      <span className="growth-press-chip-text">
                        <span className="growth-press-chip-title">{src.title}</span>
                      </span>
                      <Button type="button" size="sm" variant="ghost" className="fx-btn-icon" aria-label={`Remove ${src.title}`} onClick={() => setPicked((l) => l.filter((x) => x.id !== src.id))}>
                        <Icon name="x" size={14} />
                      </Button>
                    </li>
                  ))}
                  <li>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setPicking(true)}>
                      <Icon name="plus" size={14} /> Add
                    </Button>
                  </li>
                </ul>
                <MaterialPicker open={picking} onClose={() => setPicking(false)} tabs={material.tabs} picked={picked} limits={GAP_LIMITS} pick={material.pick} onAdd={(src) => setPicked((l) => (l.some((x) => x.id === src.id) ? l : [...l, src]))} />
              </div>
            ) : null}
            <div className="growth-actions">
              <Button
                size="sm"
                variant="ghost"
                disabled={about.trim() === series.about.trim()}
                onClick={async () => {
                  const done = await answerOf(saveAbout(series.id, about));
                  toast(done.error ?? done.notice ?? "Kept for the series.", { tone: done.error ? "danger" : "success" });
                }}
              >
                Keep this for the series
              </Button>
              {idle ? (
                <Button size="sm" variant="secondary" onClick={() => void draftAll()} loading={running} leading={<Icon name="sparkles" size={14} />}>
                  {running ? "Drafting…" : idle === 1 ? "Draft it" : "Draft them"}
                </Button>
              ) : null}
            </div>
            {past.length ? (
              <div className="growth-stack-tight">
                <span className="growth-press-from-label">It follows the series&apos; last three posts</span>
                <ul className="growth-gaps-past">
                  {past.map((p, i) => (
                    <li key={i}>
                      <NetworkMarks channels={p.networks} size="sm" />
                      <span>{p.text}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {current ? (
              <section className="growth-gaps-item" aria-label={`Week ${current.week}, ${dayShort(current.day)}`}>
                <h3 className="growth-gaps-item-title">
                  Week {current.week}, {dayShort(current.day)}
                  {current.state === "ready" && current.draft.at ? <span className="growth-muted">, {wallOf(current.draft.at, zone).time} on your clock</span> : null}
                </h3>
                {current.state === "drafting" ? <Progress indeterminate size="sm" label="Drafting, about twenty seconds" /> : null}
                {current.state === "idle" ? <p className="growth-gaps-note">Not drafted yet.</p> : null}
                {current.state === "failed" ? (
                  <Alert tone="warning" size="sm" title="Not drafted">
                    {current.error}{" "}
                    <Button size="sm" variant="ghost" onClick={() => void one(current)}>
                      Try again
                    </Button>
                  </Alert>
                ) : null}
                {current.state === "used" ? <Alert tone="success" size="sm">A draft post is on the calendar for this week.</Alert> : null}
                {current.state === "ready" ? (
                  <>
                    <PreviewTabs previews={previewsOf(current.draft)} pictures={{}} />
                    {current.draft.notes.map((n) => (
                      <Alert key={n} tone="info" size="sm">
                        {n}
                      </Alert>
                    ))}
                    <div className="growth-actions">
                      <PressButton size="sm" variant="primary" onPress={() => useOne(current).then((ok) => ok && toast("A draft post is on the calendar for this week.", { tone: "success" }))}>
                        Use it
                      </PressButton>
                      <Button size="sm" variant="ghost" onClick={() => void one(current, current.draft.draftId)}>
                        Draft again
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          const done = await answerOf(discard(current.draft.draftId));
                          if (done.error) toast(done.error, { tone: "danger" });
                          else {
                            attempts.current.renew(current.day);
                            set(current.day, { state: "idle" });
                          }
                        }}
                      >
                        Discard
                      </Button>
                    </div>
                  </>
                ) : null}
              </section>
            ) : (
              <p className="growth-gaps-note">This series has no empty week in the month shown.</p>
            )}
          </div>
        </ReviewPanel>
      </div>
    </Drawer>
  );
}

export function GapsDrawerHost({ closeHref, ...props }: Omit<Parameters<typeof GapsDrawer>[0], "onClose"> & { closeHref: string }) {
  const router = useRouter();
  return (
    <GapsDrawer
      {...props}
      onClose={() => {
        router.push(closeHref);
        router.refresh();
      }}
    />
  );
}
