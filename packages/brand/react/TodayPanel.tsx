"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Checkbox } from "./Choice";
import { Button, buttonClass, Chip } from "./controls";
import { EmptyState } from "./feedback";
import { SectionHead } from "./Frame";
import { List, ListItem } from "./List";
import { Alert } from "./Notice";
import { SkeletonRows } from "./Skeleton";
import { dismissToast, toast } from "./toast-store";
import { clockTime, shortDate } from "../../shared/src/format/index";
import type { TodayLook, TodayMarked, TodayRow, TodaySource } from "../../shared/src/contracts/today";

type Answer = TodayLook & { waiting: { count: number; href: string } };

/**
 * A ticked row keeps its place until the next look, so nothing moves under the pointer. `undo` is null while
 * the tick is being saved.
 */
type Ticks = Record<string, { undo: string[] | null }>;

const UNDO_MS = 8_000;

const names = (list: readonly string[]) => new Intl.ListFormat("en-GB").format(list);

/**
 * A person's day across the products they use: today's meetings, then what is due, ticked off where it lives. Read
 * when it is drawn and again whenever the tab comes back. The app needs a Toaster.
 */
export function TodayPanel({ source, empty = "You have no meetings today and nothing is due." }: {
  /** Admin's `/api/today` and its sign-in, decided on the server (`todaySourceFromEnv`). */
  source: TodaySource;
  /** The sentence for a day with nothing on it. */
  empty?: string;
}) {
  const { url, signIn } = source;
  const [answer, setAnswer] = useState<Answer | "failed" | "signed-out" | null>(null);
  const [ticks, setTicks] = useState<Ticks>({});
  const latest = useRef(ticks);
  latest.current = ticks;
  const read = useCallback(async () => {
    const before = latest.current;
    try {
      const response = await fetch(`${url}${url.includes("?") ? "&" : "?"}zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, { cache: "no-store", credentials: "include" });
      if (response.status === 401) return setAnswer("signed-out");
      if (!response.ok) throw new Error(String(response.status));
      setAnswer((await response.json()) as Answer);
      // A tick saved before this look is in it; one made since is not, and stays drawn.
      setTicks((all) => Object.fromEntries(Object.entries(all).filter(([id, tick]) => !tick.undo || before[id] !== tick)));
    } catch {
      // A failed look again is not an empty day, so what is on screen stays.
      setAnswer((before) => before ?? "failed");
    }
  }, [url]);
  useEffect(() => {
    void read();
    const back = () => document.visibilityState === "visible" && void read();
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [read]);

  const save = async (ids: string[], done: boolean): Promise<TodayMarked | null> => {
    try {
      const response = await fetch(url, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids, done }) });
      if (response.status === 401) setAnswer("signed-out");
      return response.ok ? ((await response.json()) as TodayMarked) : null;
    } catch {
      return null;
    }
  };
  const untick = (id: string) => setTicks(({ [id]: _, ...rest }) => rest);
  const tick = async (row: TodayRow) => {
    setTicks((all) => ({ ...all, [row.id]: { undo: null } }));
    const said = await save([row.id], true);
    if (!said || said.refused) {
      untick(row.id);
      toast(`Not ticked off: ${row.title}`, { id: row.id, tone: "danger", description: whyNot(said) });
      return void read();
    }
    const undo = said.changed.length ? said.changed : [row.id];
    setTicks((all) => ({ ...all, [row.id]: { undo } }));
    toast(`Done: ${row.title}`, {
      id: row.id, tone: "success", duration: UNDO_MS, action: { label: "Undo", onClick: () => void takeBack(row, undo) },
      description: said.left ? `${said.left} did not answer, so it may still be open there.` : undefined,
    });
  };
  const takeBack = async (row: TodayRow, ids: string[]) => {
    dismissToast(row.id);
    untick(row.id);
    const said = await save(ids, false);
    if (!said || said.refused) toast(`Still ticked off: ${row.title}`, { id: row.id, tone: "danger", description: whyNot(said) });
    void read();
  };
  const press = (row: TodayRow) => {
    const now = latest.current[row.id];
    if (!now) void tick(row);
    else if (now.undo) void takeBack(row, now.undo);
  };

  if (answer === null) return <div role="status" aria-label="Loading your day"><SkeletonRows rows={3} /></div>;
  if (answer === "signed-out") return <Alert tone="info" title="Sign in again to see your day." action={<a className={buttonClass({ size: "sm" })} href={signIn}>Sign in</a>} />;
  if (answer === "failed") {
    return <Alert tone="danger" title="Your day could not be loaded." action={<Button size="sm" onClick={() => { setAnswer(null); void read(); }}>Try again</Button>} />;
  }
  const { day, meetings, due, more, silent, waiting } = answer;
  const nothing = meetings.length === 0 && due.length === 0 && more.length === 0 && waiting.count === 0;
  return (
    <div className="fx-today">
      {silent.length > 0 && <Alert tone="warning" title={`${names(silent)} did not answer`}>Anything from there is missing here. Look again in a moment.</Alert>}
      {nothing && silent.length === 0 && <EmptyState bare>{empty}</EmptyState>}
      {meetings.length > 0 && <Section title="Meetings today" rows={meetings} day={day} ticks={ticks} press={press} />}
      {due.length > 0 && <Section title="Due" rows={due} day={day} ticks={ticks} press={press} />}
      {more.length > 0 && <p className="fx-hint fx-today-more">{more.map(({ place, count, href }) => <a key={place} href={href}>{count} more in {place}</a>)}</p>}
      {waiting.count > 0 && (
        <section>
          <SectionHead title="Waiting for your OK" count={waiting.count} />
          <List><ListItem href={waiting.href} title={waiting.count === 1 ? "One thing to approve or decline" : `${waiting.count} things to approve or decline`} sub="Asked by an assistant" /></List>
        </section>
      )}
    </div>
  );
}

function whyNot(said: TodayMarked | null): string {
  if (!said?.refused) return "Foxden did not answer. Try again in a moment.";
  const { place, why } = said.refused;
  return why === "silent" ? `${place} did not answer. Try again in a moment.` : `${place} did not allow it. Open it there to see why.`;
}

interface SectionProps {
  title: string;
  rows: readonly TodayRow[];
  day: TodayLook["day"];
  ticks: Ticks;
  press: (row: TodayRow) => void;
}

function Section({ title, rows, day, ticks, press }: SectionProps) {
  const ticked = (row: TodayRow) => row.id in ticks;
  const some = rows.some((row) => row.tick);
  return (
    <section>
      <SectionHead title={title} count={rows.filter((row) => !ticked(row)).length} />
      <List>
        {rows.map((row) => (
          <ListItem key={row.id} href={row.href} wrap done={ticked(row)}
            lead={some ? <Checkbox round checked={ticked(row)} onChange={() => press(row)} aria-label={`Done: ${row.title}`} className={row.tick ? undefined : "fx-today-untickable"} /> : undefined}
            title={row.title} sub={[row.detail, row.place].filter(Boolean).join(", ")}
            meta={<>{when(row, day)}{row.overdue && !ticked(row) && <Chip size="sm" tone="danger">Overdue</Chip>}</>} />
        ))}
      </List>
    </section>
  );
}

function when({ at, due, since }: Pick<TodayRow, "at" | "due" | "since">, day: TodayLook["day"]): string {
  if (since) return `Since ${when({ at: since, due: null }, day)}`;
  const value = (at ?? due)!;
  // A day with no time is that day everywhere, so it is never moved to a zone.
  if (value.length === 10) return value === day.date ? "Today" : shortDate(value, { timeZone: "UTC" });
  return Date.parse(value) >= Date.parse(day.start) ? clockTime(value) : shortDate(value);
}
