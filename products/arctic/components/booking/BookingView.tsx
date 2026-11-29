"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarPlus, ExternalLink, MoreHorizontal, Pencil, Trash2, Video } from "lucide-react";
import { withBasePath } from "@codefox/shared/http/base-path";
import { Avatar } from "@brand/react/Avatar";
import { Switch } from "@brand/react/Choice";
import { CardBody } from "@brand/react/Card";
import { Button, Card, Chip, IconButton, Select, buttonClass } from "@brand/react/controls";
import { CopyButton } from "@brand/react/copy";
import { TimeInput } from "@brand/react/DateField";
import { Drawer, DrawerHeader, useConfirm } from "@brand/react/Dialog";
import { EmptyState } from "@brand/react/feedback";
import { Field } from "@brand/react/Form";
import { SettingsRow } from "@brand/react/Frame";
import { Segmented } from "@brand/react/Filter";
import { ToggleGroup } from "@brand/react/Toggle";
import { Input, Textarea } from "@brand/react/inputs";
import { List, ListItem } from "@brand/react/List";
import { Alert } from "@brand/react/Notice";
import { useSettingsHomes } from "@/components/Providers";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@brand/react/Popover";
import { SkeletonCard } from "@brand/react/Skeleton";
import { toast, toastError } from "@brand/react/Toaster";
import { PLAYGROUND_OFF } from "@/lib/playground-copy";
import { WEEKDAYS, summariseHours, type Weekday, type WeeklyHours } from "@/lib/booking-slots";

/**
 * The Booking view: a person's booking links (lib/booking.ts) and the meetings
 * people have booked with them. One of the main pane's views, beside the
 * calendar, because it is something people do (make a link, copy it, see who
 * is coming), not a preference they set once.
 *
 * It is laid out as the two things a person comes here for. The links are
 * cards, each with its address and the one action that matters, copying it.
 * What is booked is an agenda, day by day, soonest first. The line under the
 * title counts both and says who is next.
 *
 * Booking writes to the person's calendar, which the ordinary connection may
 * not do, so a calendar that cannot take bookings is said first, with the one
 * button that fixes it. A composition of library parts.
 */

type Blocker = "no_calendar" | "ics" | "org_calendar" | "needs_reconnect" | "needs_consent" | null;

interface BookingTypeView {
  id: string;
  slug: string;
  title: string;
  description: string;
  durationMin: number;
  timeZone: string;
  hours: WeeklyHours;
  bufferMin: number;
  noticeMin: number;
  horizonDays: number;
  crmLead: boolean;
  active: boolean;
  url: string;
}

interface BookingView {
  id: string;
  typeId: string | null;
  title: string;
  startsAt: string;
  endsAt: string;
  guestName: string;
  guestEmail: string;
  guestNote: string;
  meetingUrl: string | null;
}

interface State {
  available: boolean;
  reason?: "no_database" | "playground";
  blocker: Blocker;
  /** Whether this server can take bookings at all (`bookingLinksOffered`, lib/calendar-booking.ts). */
  offered: boolean;
  provider: "google" | "microsoft" | "ics" | null;
  providers: { google: boolean; microsoft: boolean };
  crmPaired: boolean;
  types: BookingTypeView[];
  bookings: BookingView[];
}

const UNAVAILABLE: Record<NonNullable<State["reason"]>, string> = {
  no_database: "Booking links need the install's database, and this one runs without it.",
  playground: "Booking links are public, and nothing on the playground is.",
};

const PROVIDER_NAME = { google: "Google Calendar", microsoft: "Microsoft 365" } as const;

const BLOCKED: Record<NonNullable<Blocker>, string> = {
  no_calendar: "Connect the calendar people will book into. Booking needs permission to add events to it.",
  ics: "A calendar connected by its link is read-only, so nothing can be booked into it. Connect the calendar itself to take bookings.",
  org_calendar:
    "Your calendar is connected through your organization, which lets Arctic read it but not add to it. Connect it yourself to take bookings.",
  needs_reconnect: "Your calendar connection has lapsed. Reconnect it to take bookings again.",
  needs_consent:
    "Your calendar is connected for reading only. Booking needs one more permission: adding the meetings people book, and removing them when they cancel.",
};

const NO_PROVIDER =
  "A booking is added to the host's calendar, so it needs a Google or Microsoft calendar, and this server has neither connected. A calendar connected by its iCal address is read-only. Whoever runs the server can connect Google or Microsoft to it; until then, booking links cannot be made here.";

const DAY_NAME: Record<Weekday, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

const DURATIONS = [15, 20, 30, 45, 60, 90];

function connectHref(provider: "google" | "microsoft"): string {
  return withBasePath(`/api/calendar/connect?provider=${provider}&extras=booking`);
}

function zones(current: string): string[] {
  const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return all.includes(current) ? all : [current, ...all];
}

/** A zone as its city: "Europe/London" is London. */
const city = (timeZone: string) => (timeZone.split("/").pop() ?? timeZone).replace(/_/g, " ");

const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA");
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** "Today", "Tomorrow", then the day by name: how far off a meeting is, read at a glance. */
function dayHeading(iso: string, now: Date): string {
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (dayKey(iso) === dayKey(now.toISOString())) return "Today";
  if (dayKey(iso) === dayKey(tomorrow.toISOString())) return "Tomorrow";
  return new Date(iso).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
}

/** The page's one sentence under its title: what is live and who is next, or what to do first. */
function sentence(state: State, now: Date, live: number): string {
  if (state.types.length === 0) return "Give people a link and they pick a time that is free in your calendar.";
  const links = `${live} of ${state.types.length} ${state.types.length === 1 ? "link" : "links"} live`;
  const next = state.bookings[0];
  if (!next) return `${links}. Nobody is booked yet: copy a link and send it to someone.`;
  const booked = `${state.bookings.length} ${state.bookings.length === 1 ? "meeting" : "meetings"} booked`;
  return `${links}, ${booked}. Next: ${next.guestName}, ${dayHeading(next.startsAt, now).toLowerCase()} at ${clock(next.startsAt)}.`;
}

export function BookingView() {
  const settingsHomes = useSettingsHomes();
  const [state, setState] = useState<State | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<BookingTypeView | "new" | null>(null);
  const confirm = useConfirm();
  const now = useMemo(() => new Date(), [state]);

  const load = useCallback(async () => {
    try {
      const r = await fetch(withBasePath("/api/booking"), { cache: "no-store" });
      setState(r.ok ? ((await r.json()) as State) : null);
    } catch {
      setState(null);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setActive = async (type: BookingTypeView, active: boolean) => {
    setState((s) => s && { ...s, types: s.types.map((t) => (t.id === type.id ? { ...t, active } : t)) });
    const r = await fetch(withBasePath(`/api/booking/types/${type.id}`), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active }),
    }).catch(() => null);
    if (!r?.ok) {
      toast("Couldn't change that link. Try again.", { tone: "danger" });
      void load();
    }
  };

  const remove = async (type: BookingTypeView) => {
    const yes = await confirm({
      title: `Delete "${type.title}"?`,
      message: "Its address stops working. Meetings already booked through it stay in your calendar.",
      confirmLabel: "Delete link",
      tone: "danger",
    });
    if (!yes) return;
    const r = await fetch(withBasePath(`/api/booking/types/${type.id}`), { method: "DELETE" }).catch(() => null);
    if (!r?.ok) toast("Couldn't delete that link. Try again.", { tone: "danger" });
    void load();
  };

  const cancel = async (booking: BookingView) => {
    const yes = await confirm({
      title: `Cancel the meeting with ${booking.guestName}?`,
      message: "It is removed from your calendar and they are told.",
      confirmLabel: "Cancel meeting",
      tone: "danger",
    });
    if (!yes) return;
    const r = await fetch(withBasePath(`/api/booking/bookings/${booking.id}/cancel`), { method: "POST" }).catch(() => null);
    const data = r?.ok ? ((await r.json().catch(() => ({}))) as { calendarUpdated?: boolean }) : null;
    if (data?.calendarUpdated === false) {
      toast(`Cancelled here, but ${booking.guestName} has not been told.`, {
        tone: "danger",
        description: "The calendar it was booked into is no longer connected. Let them know yourself.",
      });
    } else if (r?.ok) toast("Meeting cancelled.", { tone: "success" });
    else toast("Couldn't cancel that meeting. Try again.", { tone: "danger" });
    void load();
  };

  const ready = loaded && state?.available === true;
  const types = ready ? state.types : [];
  const bookings = ready ? state.bookings : [];
  const days = useMemo(() => {
    const byDay = new Map<string, BookingView[]>();
    for (const b of bookings) byDay.set(dayKey(b.startsAt), [...(byDay.get(dayKey(b.startsAt)) ?? []), b]);
    return [...byDay.values()];
  }, [bookings]);
  const live = types.filter((t) => t.active).length;
  const offered = ready ? (["google", "microsoft"] as const).filter((p) => state.providers[p]) : [];
  // Somebody already connected keeps their provider; anyone else picks from what this install offers.
  const grantFrom = ready && (state.provider === "google" || state.provider === "microsoft") ? [state.provider] : offered;
  // A server with no Google or Microsoft connection (a standalone install, where iCal is the only calendar) can never
  // take a booking, so no link is offered there. The server decides (`bookingLinksOffered`); its API refuses too.
  const canMake = ready && state.offered;

  return (
    // The frame the Meetings and People pages wear (components/MeetingsPage.tsx): the title and the
    // page's one action on a line, then the page, all on one left edge.
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1280px] flex-col gap-8 px-4 pb-16 pt-6 sm:px-6 sm:pt-8 lg:px-10">
        <header className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="mr-auto font-display text-xl font-semibold text-foreground">Booking</h1>
            {canMake && (
              <Button variant="primary" size="sm" onClick={() => setEditing("new")}>
                <CalendarPlus className="h-4 w-4" />
                New link
              </Button>
            )}
          </div>
          {ready && (canMake || types.length > 0) && <p className="text-sm text-muted-foreground">{sentence(state, now, live)}</p>}
        </header>

        {!loaded ? (
          <SkeletonCard lines={4} />
        ) : !state?.available ? (
          <Alert tone="warning" title={state?.reason === "playground" ? PLAYGROUND_OFF : "Booking links are not available here"}>
            {state?.reason ? UNAVAILABLE[state.reason] : "Couldn't load your booking links. Reload to try again."}
          </Alert>
        ) : (
          <>
            {!canMake ? (
              <Alert
                tone="warning"
                title="This server cannot take bookings"
                action={
                  settingsHomes.serverUrl ? (
                    <Button size="sm" variant="primary" onClick={() => (window.location.href = settingsHomes.serverUrl ?? "")}>
                      Open server setup
                    </Button>
                  ) : undefined
                }
              >
                {NO_PROVIDER}
              </Alert>
            ) : state.blocker && (
              <Alert
                tone="warning"
                title="Your calendar cannot take bookings yet"
                action={
                  grantFrom.length > 0 ? (
                    grantFrom.map((p) => (
                      <Button key={p} size="sm" variant="primary" onClick={() => (window.location.href = connectHref(p))}>
                        Allow with {PROVIDER_NAME[p]}
                      </Button>
                    ))
                  ) : (
                    <Button size="sm" variant="primary" onClick={() => (window.location.href = withBasePath("/settings/calendar"))}>
                      Open calendar settings
                    </Button>
                  )
                }
              >
                {BLOCKED[state.blocker]}
              </Alert>
            )}

            {types.length === 0 ? (
              canMake && (
                <EmptyState
                  title="Make your first booking link"
                  hint="One for each kind of meeting you offer: a quick intro, a longer working session. People pick a time that is free in your calendar."
                  action={
                    <Button variant="primary" onClick={() => setEditing("new")}>
                      <CalendarPlus className="h-4 w-4" />
                      New link
                    </Button>
                  }
                />
              )
            ) : (
              <section aria-labelledby="booking-links" className="flex flex-col gap-3">
                <h2 id="booking-links" className="font-display text-base font-semibold">
                  Your links
                </h2>
                <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
                  {types.map((type) => {
                    const booked = bookings.filter((b) => b.typeId === type.id).length;
                    return (
                      <Card
                        key={type.id}
                        title={type.title}
                        subtitle={`${type.durationMin} minutes. ${summariseHours(type.hours)}, ${city(type.timeZone)} time`}
                        footer={
                          <div className="flex flex-wrap items-center gap-2">
                            <CopyButton value={type.url} label="Copy link" className={buttonClass({ variant: "primary", size: "sm" })} />
                            <a href={type.url} target="_blank" rel="noreferrer" className={buttonClass({ variant: "ghost", size: "sm" })}>
                              Open
                              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            </a>
                            <span className="ml-auto flex items-center gap-2">
                              {type.crmLead && state.crmPaired && <Chip size="sm">Creates a lead</Chip>}
                              {!type.active && <Chip size="sm" tone="warning">Off</Chip>}
                              <span className="text-sm text-muted-foreground">
                                {booked === 0 ? "None booked" : `${booked} booked`}
                              </span>
                              <Switch
                              checked={type.active}
                              aria-label={`${type.title} (${type.slug}) takes bookings`}
                              onCheckedChange={(next: boolean) => void setActive(type, next)}
                            />
                            <Menu>
                              <MenuTrigger asChild>
                                <IconButton aria-label={`More for ${type.title} (${type.slug})`}>
                                  <MoreHorizontal className="h-4 w-4" />
                                </IconButton>
                              </MenuTrigger>
                              <MenuContent align="end" aria-label={type.title}>
                                <MenuItem onSelect={() => setEditing(type)}>
                                  <Pencil className="h-4 w-4" aria-hidden="true" />
                                  Edit
                                </MenuItem>
                                <MenuItem onSelect={() => void remove(type)}>
                                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                                  Delete
                                </MenuItem>
                              </MenuContent>
                            </Menu>
                            </span>
                          </div>
                        }
                      >
                        <CardBody>
                          {type.description && <p className="line-clamp-2">{type.description}</p>}
                          <p className="truncate font-mono text-sm text-muted-foreground" title={type.url}>
                            {type.url.replace(/^https?:\/\//, "")}
                          </p>
                        </CardBody>
                      </Card>
                    );
                  })}
                </div>
              </section>
            )}

            {types.length > 0 && (
              <section aria-labelledby="booking-upcoming" className="flex flex-col gap-3">
                <h2 id="booking-upcoming" className="font-display text-base font-semibold">
                  Booked with you
                </h2>
                {days.length === 0 ? (
                  <EmptyState bare title="Nobody has booked yet" hint="Send someone a link. Their meeting shows here the moment they pick a time." />
                ) : (
                  days.map((day) => (
                    <Card key={dayKey(day[0]!.startsAt)} title={dayHeading(day[0]!.startsAt, now)} count={day.length} ruled>
                      <CardBody>
                      <List label={`Booked ${dayHeading(day[0]!.startsAt, now)}`}>
                        {day.map((b) => (
                          <ListItem
                            key={b.id}
                            wrap
                            lead={
                              <span className="flex items-center gap-3">
                                <span className="w-20 text-sm font-semibold tabular-nums">{clock(b.startsAt)}</span>
                                <Avatar name={b.guestName} />
                              </span>
                            }
                            title={b.guestName}
                            sub={
                              <>
                                {b.title}, {b.guestEmail}
                                {b.guestNote && <span className="block">&ldquo;{b.guestNote}&rdquo;</span>}
                              </>
                            }
                            trail={
                              <span className="flex items-center gap-1">
                                {b.meetingUrl && (
                                  <a href={b.meetingUrl} target="_blank" rel="noreferrer" className={buttonClass({ size: "sm" })}>
                                    <Video className="h-3.5 w-3.5" aria-hidden="true" />
                                    Join
                                  </a>
                                )}
                                <Button size="sm" variant="ghost" onClick={() => void cancel(b)}>
                                  Cancel
                                </Button>
                              </span>
                            }
                          />
                        ))}
                      </List>
                      </CardBody>
                    </Card>
                  ))
                )}
              </section>
            )}
          </>
        )}
      </div>

      {editing && ready && (
        <BookingTypeDialog
          type={editing === "new" ? null : editing}
          crmPaired={state.crmPaired}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
          }}
        />
      )}
    </main>
  );
}

/** One day of the weekly pattern as the form holds it: open or not, and one stretch. */
interface DayDraft {
  open: boolean;
  from: string;
  to: string;
}

function toDrafts(hours: WeeklyHours | null): Record<Weekday, DayDraft> {
  const out = {} as Record<Weekday, DayDraft>;
  for (const day of WEEKDAYS) {
    const stretches = hours?.[day] ?? (day === "sat" || day === "sun" ? [] : [["09:00", "17:00"]]);
    // A day split by the API (a lunch break) shows as its outer edges; saving the form joins it.
    out[day] = { open: stretches.length > 0, from: stretches[0]?.[0] ?? "09:00", to: stretches.at(-1)?.[1] ?? "17:00" };
  }
  return out;
}

/** Whether every open day keeps the same hours, so the form can show one pair of times for the lot. */
function sameHours(days: Record<Weekday, DayDraft>): boolean {
  const open = WEEKDAYS.filter((d) => days[d].open);
  return open.every((d) => days[d].from === days[open[0]!].from && days[d].to === days[open[0]!].to);
}

const DAY_SHORT: Record<Weekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

/** The four lengths most meetings are; anything else is offered by the select beside them. */
const QUICK_LENGTHS = [15, 30, 45, 60];

/** Each limit as the few values people pick, in its stored unit; a value set another way joins the list. */
const NOTICE_CHOICES: Array<[number, string]> = [
  [0, "None"],
  [60, "1 hour"],
  [120, "2 hours"],
  [240, "4 hours"],
  [1440, "1 day"],
  [2880, "2 days"],
  [10080, "1 week"],
];
const GAP_CHOICES: Array<[number, string]> = [
  [0, "None"],
  [5, "5 minutes"],
  [10, "10 minutes"],
  [15, "15 minutes"],
  [30, "30 minutes"],
  [60, "1 hour"],
];
const WINDOW_CHOICES: Array<[number, string]> = [
  [7, "1 week"],
  [14, "2 weeks"],
  [30, "30 days"],
  [60, "60 days"],
];

function withCurrent(choices: Array<[number, string]>, value: number, label: (v: number) => string): Array<[number, string]> {
  return choices.some(([v]) => v === value) ? choices : [...choices, [value, label(value)] as [number, string]].sort((a, b) => a[0] - b[0]);
}

function minutesWords(min: number): string {
  if (min === 0) return "no notice";
  if (min % 1440 === 0) return `${min / 1440} ${min === 1440 ? "day" : "days"}`;
  if (min % 60 === 0) return `${min / 60} ${min === 60 ? "hour" : "hours"}`;
  return `${min} minutes`;
}

/**
 * The editor for one booking link, a drawer beside the page rather than a long
 * modal. It reads top to bottom as the three things a link is: the meeting
 * (name and length), when people can book (the days, then their hours), and
 * the limits around it. The line under the title says the whole link back in
 * one sentence while it is edited, so what the guest will be offered is read,
 * not worked out from the fields.
 *
 * Hours are one pair of times for every chosen day, the common case; a week
 * whose days differ opens with a row per day, and either way is one press.
 */
function BookingTypeDialog({
  type,
  crmPaired,
  onClose,
  onSaved,
}: {
  type: BookingTypeView | null;
  crmPaired: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const browserZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", []);
  const [title, setTitle] = useState(type?.title ?? "");
  const [slug, setSlug] = useState(type?.slug ?? "");
  const [description, setDescription] = useState(type?.description ?? "");
  const [durationMin, setDurationMin] = useState(type?.durationMin ?? 30);
  const [timeZone, setTimeZone] = useState(type?.timeZone ?? browserZone);
  const [days, setDays] = useState(() => toDrafts(type?.hours ?? null));
  const [perDay, setPerDay] = useState(() => !sameHours(toDrafts(type?.hours ?? null)));
  const [hoursTouched, setHoursTouched] = useState(false);
  const [bufferMin, setBufferMin] = useState(type?.bufferMin ?? 0);
  const [noticeMin, setNoticeMin] = useState(type?.noticeMin ?? 240);
  const [horizonDays, setHorizonDays] = useState(type?.horizonDays ?? 30);
  const [crmLead, setCrmLead] = useState(type?.crmLead ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openDays = WEEKDAYS.filter((d) => days[d].open);
  const first = openDays[0] ? days[openDays[0]] : { from: "09:00", to: "17:00" };
  const hours = useMemo(
    () => Object.fromEntries(WEEKDAYS.map((d) => [d, days[d].open ? [[days[d].from, days[d].to]] : []])) as WeeklyHours,
    [days],
  );
  const badDay = openDays.find((d) => days[d].from >= days[d].to);

  const setDay = (day: Weekday, change: Partial<DayDraft>) => {
    setHoursTouched(true);
    setDays((d) => ({ ...d, [day]: { ...d[day], ...change } }));
  };
  /** The one pair of times, written to every day so a day switched on later starts with them. */
  const setAll = (change: Partial<DayDraft>) => {
    setHoursTouched(true);
    setDays((d) => Object.fromEntries(WEEKDAYS.map((w) => [w, { ...d[w], ...change }])) as Record<Weekday, DayDraft>);
  };
  const pickDays = (chosen: string[]) => {
    setHoursTouched(true);
    setDays((d) =>
      Object.fromEntries(
        WEEKDAYS.map((w) => [w, { ...d[w], open: chosen.includes(w), ...(!perDay && !d[w].open ? { from: first.from, to: first.to } : {}) }]),
      ) as Record<Weekday, DayDraft>,
    );
  };
  const oneSetOfHours = () => {
    setPerDay(false);
    setAll({ from: first.from, to: first.to });
  };

  const summary =
    openDays.length === 0
      ? "No days chosen yet, so nobody can book."
      : `${durationMin} minutes, ${summariseHours(hours)}, ${city(timeZone)} time. Bookable from ${minutesWords(noticeMin)} ahead, up to ${horizonDays} days out.`;

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (badDay) return setError(`${DAY_NAME[badDay]} ends before it starts.`);
    setSaving(true);
    setError(null);
    const body = {
      title,
      description,
      durationMin,
      timeZone,
      bufferMin,
      noticeMin,
      horizonDays,
      crmLead,
      // An edit sends the hours only when they were changed here, so a pattern set another way is kept.
      ...(type && !hoursTouched ? {} : { hours }),
      ...(type && slug !== type.slug ? { slug } : {}),
    };
    try {
      const r = await fetch(withBasePath(type ? `/api/booking/types/${type.id}` : "/api/booking/types"), {
        method: type ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (r.ok) {
        toast(type ? "Booking link saved." : "Booking link created.", { tone: "success" });
        return onSaved();
      }
      const data = (await r.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Couldn't save the link. Try again.");
      toastError("Couldn't save the link", data.error ?? r.statusText);
    } catch (e) {
      setError("Couldn't save the link. Check your connection and try again.");
      toastError("Couldn't save the link", e);
    } finally {
      setSaving(false);
    }
  };

  const lengthIsQuick = QUICK_LENGTHS.includes(durationMin);

  return (
    <Drawer open onClose={onClose} size="lg" aria-label={type ? `Edit ${type.title}` : "New booking link"}>
      <DrawerHeader title={type ? "Edit booking link" : "New booking link"} closeLabel="Close" />
      {/* The link in one sentence, following every edit. Not the header's subtitle: that line is cut to one row, and on
          a phone it hid the end of the sentence, which is the part that changes. It stays put while the form scrolls. */}
      <p className="border-b border-border px-6 py-2.5 text-xs leading-relaxed text-muted-foreground" aria-live="polite">
        {summary}
      </p>
      <form onSubmit={save} className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto px-6 py-6">
          <section aria-labelledby="bk-meeting" className="flex flex-col gap-4">
            <h3 id="bk-meeting" className="font-display text-base font-semibold">
              The meeting
            </h3>
            <Field label="Name" hint="What the guest sees, and the meeting's title in both calendars." required>
              <Input value={title} onValueChange={setTitle} maxLength={120} placeholder="Intro call" autoFocus={!type} />
            </Field>
            <Field label="Length">
              <div className="flex flex-wrap items-center gap-3">
                <Segmented
                  label="Length"
                  value={String(durationMin)}
                  options={(lengthIsQuick ? QUICK_LENGTHS : [...QUICK_LENGTHS, durationMin].sort((a, b) => a - b)).map((m) => ({
                    value: String(m),
                    label: `${m} min`,
                  }))}
                  onValueChange={(v) => setDurationMin(Number(v))}
                />
                <Select
                  aria-label="Another length"
                  value=""
                  onChange={(e) => e.target.value && setDurationMin(Number(e.target.value))}
                  search={false}
                  className="w-40"
                >
                  <option value="">Other length</option>
                  {[...new Set([...DURATIONS, 120, durationMin])]
                    .filter((m) => !QUICK_LENGTHS.includes(m) && m !== durationMin)
                    .sort((a, b) => a - b)
                    .map((m) => (
                      <option key={m} value={m}>
                        {m} minutes
                      </option>
                    ))}
                </Select>
              </div>
            </Field>
            <Field label="Description" optional hint="Shown on the booking page, above the times.">
              <Textarea value={description} onValueChange={setDescription} maxLength={1000} rows={3} />
            </Field>
            {type && (
              <Field label="Address" hint="The last part of the link. Changing it breaks the old address.">
                <Input value={slug} onValueChange={setSlug} maxLength={60} />
              </Field>
            )}
          </section>

          <section aria-labelledby="bk-when" className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h3 id="bk-when" className="font-display text-base font-semibold">
                When people can book
              </h3>
              <p className="text-sm text-muted-foreground">Anything already in your calendar is left out.</p>
            </div>
            <Field label="Days">
              <ToggleGroup
                type="multiple"
                label="Days people can book"
                value={openDays}
                onValueChange={pickDays}
                items={WEEKDAYS.map((d) => ({ value: d, label: DAY_SHORT[d] }))}
              />
            </Field>
            {openDays.length > 0 &&
              (perDay ? (
                <div className="flex flex-col gap-2">
                  <span className="text-sm font-medium">Hours</span>
                  <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
                    {openDays.map((day) => (
                      <li key={day} className="flex flex-wrap items-center gap-3 px-4 py-2">
                        <span className="w-24 text-sm font-medium">{DAY_NAME[day]}</span>
                        <div className="w-32"><TimeInput aria-label={`${DAY_NAME[day]} from`} value={days[day].from} onValueChange={(v: string) => v && setDay(day, { from: v })} size="sm" /></div>
                        <span className="text-sm text-muted-foreground">to</span>
                        <div className="w-32"><TimeInput aria-label={`${DAY_NAME[day]} to`} value={days[day].to} onValueChange={(v: string) => v && setDay(day, { to: v })} size="sm" /></div>
                      </li>
                    ))}
                  </ul>
                  <Button type="button" variant="ghost" size="sm" className="self-start" onClick={oneSetOfHours}>
                    Same hours every day
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  <span className="text-sm font-medium">Hours</span>
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="w-32"><TimeInput aria-label="From" value={first.from} onValueChange={(v: string) => v && setAll({ from: v })} /></div>
                    <span className="text-sm text-muted-foreground">to</span>
                    <div className="w-32"><TimeInput aria-label="To" value={first.to} onValueChange={(v: string) => v && setAll({ to: v })} /></div>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setPerDay(true)}>
                      Different hours per day
                    </Button>
                  </div>
                </div>
              ))}
            <Field label="Time zone" hint="The hours above are read in this zone. Guests see times in their own.">
              <Select value={timeZone} onChange={(e) => setTimeZone(e.target.value)}>
                {zones(timeZone).map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, " ")}
                  </option>
                ))}
              </Select>
            </Field>
          </section>

          <section aria-labelledby="bk-limits" className="flex flex-col gap-4">
            <h3 id="bk-limits" className="font-display text-base font-semibold">
              Limits
            </h3>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Notice you need" hint="The soonest someone can book.">
                <Select value={String(noticeMin)} onChange={(e) => setNoticeMin(Number(e.target.value))} search={false}>
                  {withCurrent(NOTICE_CHOICES, noticeMin, minutesWords).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Booking window" hint="How far ahead someone can book.">
                <Select value={String(horizonDays)} onChange={(e) => setHorizonDays(Number(e.target.value))} search={false}>
                  {withCurrent(WINDOW_CHOICES, horizonDays, (v) => `${v} days`).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Gap around meetings" hint="Kept free before and after.">
                <Select value={String(bufferMin)} onChange={(e) => setBufferMin(Number(e.target.value))} search={false}>
                  {withCurrent(GAP_CHOICES, bufferMin, (v) => `${v} minutes`).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            {crmPaired && (
              <SettingsRow
                label="Create a lead in your CRM"
                hint="Each person who books through this link is filed as an inbound lead, with what they wrote. Off for links your existing contacts use."
              >
                <Switch checked={crmLead} aria-label="Create a lead in your CRM" onCheckedChange={(next: boolean) => setCrmLead(next)} />
              </SettingsRow>
            )}
          </section>
        </div>

        <div className="flex flex-col gap-3 border-t border-border px-6 py-4">
          {error && (
            <Alert tone="danger" live="assertive">
              {error}
            </Alert>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={saving} loadingLabel="Saving…" disabled={!title.trim()}>
              {type ? "Save" : "Create link"}
            </Button>
          </div>
        </div>
      </form>
    </Drawer>
  );
}
