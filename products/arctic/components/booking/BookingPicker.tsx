"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Globe } from "lucide-react";
import { withBasePath } from "@codefox/shared/http/base-path";
import { Calendar } from "@brand/react/Calendar";
import { Button } from "@brand/react/controls";
import { EmptyState } from "@brand/react/feedback";
import { Field } from "@brand/react/Form";
import { Fox } from "@brand/react/Fox";
import { Link } from "@brand/react/Link";
import { Facts } from "@brand/react/Frame";
import { Input, Textarea } from "@brand/react/inputs";
import { Alert } from "@brand/react/Notice";
import { SkeletonCard } from "@brand/react/Skeleton";
import { ToggleGroup } from "@brand/react/Toggle";
import { toastError } from "@brand/react/Toaster";

/**
 * The guest's side of a booking link, in three steps that each show one
 * thing: pick a day and a time, say who you are, see that it is booked.
 * Choosing a time moves straight on (there is nothing else to do on that
 * step), and the chosen time stays in view with a way back.
 *
 * Times are shown in the visitor's own zone (the browser's), which is named,
 * because the host's working day is somebody else's evening. A composition of
 * library parts; it draws nothing of its own.
 */

interface Props {
  slug: string;
  durationMin: number;
  horizonDays: number;
  hostName: string;
  /**
   * The link was made for somebody the host knows, or who has just answered a `form`: nothing to type. Never who, which
   * the page does not know either.
   */
  known?: boolean | "form";
}

interface Booked {
  startsAt: string;
  endsAt: string;
  meetingUrl: string | null;
  cancelUrl: string;
}

const DAY_MS = 86_400_000;

function dayKey(iso: string, timeZone: string): string {
  // en-CA writes a date as YYYY-MM-DD, which is the form the calendar speaks.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

const time = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(iso));

const dayName = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(undefined, { timeZone, weekday: "long", day: "numeric", month: "long" }).format(new Date(iso));

export function BookingPicker({ slug, durationMin, horizonDays, hostName, known = false }: Props) {
  const timeZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", []);
  const zoneName = timeZone.replace(/_/g, " ");
  const [slots, setSlots] = useState<string[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [day, setDay] = useState("");
  const [start, setStart] = useState("");
  const [asks, setAsks] = useState(!known);
  const address = known === "form" ? "the address you gave in the form" : `the address ${hostName} has for you`;
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [booked, setBooked] = useState<Booked | null>(null);
  // Where the focus lands when a step replaces the one that held it; without it, it falls to the top of the page.
  const step = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const from = new Date();
    const to = new Date(from.getTime() + (horizonDays + 1) * DAY_MS);
    try {
      const res = await fetch(
        withBasePath(`/api/b/${slug}/slots?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`),
        { cache: "no-store" },
      );
      const data = (await res.json()) as { slots?: string[]; unavailable?: boolean };
      setSlots(res.ok ? (data.slots ?? []) : []);
      setUnavailable(!res.ok || data.unavailable === true);
    } catch {
      setSlots([]);
      setUnavailable(true);
    }
  }, [slug, horizonDays]);

  useEffect(() => {
    void load();
  }, [load]);

  const byDay = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const iso of slots ?? []) {
      const key = dayKey(iso, timeZone);
      map.set(key, [...(map.get(key) ?? []), iso]);
    }
    return map;
  }, [slots, timeZone]);
  const days = useMemo(() => [...byDay.keys()].sort(), [byDay]);

  // Land on the first day with a time, rather than on a month of greyed-out days.
  useEffect(() => {
    if (days.length > 0 && !byDay.has(day)) {
      setDay(days[0]!);
      setStart("");
    }
  }, [days, byDay, day]);

  const stage = booked ? "done" : start ? "details" : "pick";
  const first = useRef(true);
  useEffect(() => {
    // Not on the first paint: a page that takes the focus on load scrolls a phone past its own heading.
    if (first.current) first.current = false;
    else step.current?.focus();
  }, [stage]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!start || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await fetch(withBasePath(`/api/b/${slug}/book`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The reference the link carried (`?ref=`, another product's), passed on untouched for the booking to keep.
        body: JSON.stringify({ start, ...(asks ? { name, email } : {}), note, timeZone, ref: new URLSearchParams(window.location.search).get("ref") }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<Booked> & { error?: string; reason?: string };
      if (res.ok && data.startsAt && data.endsAt && data.cancelUrl) {
        setBooked({ startsAt: data.startsAt, endsAt: data.endsAt, meetingUrl: data.meetingUrl ?? null, cancelUrl: data.cancelUrl });
        return;
      }
      // The host no longer knows whom the link was for: ask, as any booking link does.
      if (data.reason === "who") setAsks(true);
      setError(data.error ?? "The booking did not go through. Try again.");
      toastError("The booking did not go through", data.error ?? res.statusText);
      // Somebody else got there first: back to the times, with what is left.
      if (res.status === 409) {
        setStart("");
        void load();
      }
    } catch (e) {
      setError("The booking did not go through. Check your connection and try again.");
      toastError("The booking did not go through", e);
    } finally {
      setSending(false);
    }
  };

  if (booked) {
    return (
      <div ref={step} tabIndex={-1} className="flex flex-col items-start gap-4 outline-none" aria-live="assertive">
        <Fox moment="success" initiallyVisible />
        <h2 className="font-display text-xl font-semibold">You are booked</h2>
        <p className="text-muted-foreground">An invitation is on its way to {asks ? email : address}.</p>
        <Facts
          items={[
            { label: "When", value: `${dayName(booked.startsAt, timeZone)}, ${time(booked.startsAt, timeZone)} to ${time(booked.endsAt, timeZone)}` },
            { label: "Time zone", value: zoneName },
            { label: "With", value: hostName },
            ...(booked.meetingUrl ? [{ label: "Where", value: <Link href={booked.meetingUrl} external>{booked.meetingUrl}</Link> }] : []),
          ]}
        />
        <p className="text-sm text-muted-foreground">
          Plans changed? <Link href={booked.cancelUrl}>Cancel this booking</Link>
        </p>
      </div>
    );
  }

  if (slots === null) return <SkeletonCard lines={5} />;

  if (days.length === 0) {
    return (
      <EmptyState
        bare
        title={unavailable ? "This link is not taking bookings right now" : "No times are open"}
        hint={
          unavailable
            ? `Ask ${hostName} for another way to find a time.`
            : `${hostName} has nothing free in the next ${horizonDays} days. Try again later.`
        }
      />
    );
  }

  if (start) {
    const end = new Date(Date.parse(start) + durationMin * 60_000).toISOString();
    return (
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div ref={step} tabIndex={-1} className="flex flex-col gap-1 outline-none">
          <h2 className="font-display text-xl font-semibold">{dayName(start, timeZone)}</h2>
          <p className="text-muted-foreground">
            {time(start, timeZone)} to {time(end, timeZone)}, {zoneName} time
          </p>
          <div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setStart("");
                setError(null);
              }}
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Choose another time
            </Button>
          </div>
        </div>
        {asks ? (
          <>
            <Field label="Your name" required>
              <Input name="name" autoComplete="name" value={name} onValueChange={setName} maxLength={120} />
            </Field>
            <Field label="Email" hint="The invitation goes here." required>
              <Input name="email" type="email" autoComplete="email" value={email} onValueChange={setEmail} maxLength={254} />
            </Field>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-muted-foreground">The invitation goes to {address}.</p>
            <Button type="button" variant="ghost" size="sm" onClick={() => setAsks(true)}>
              Use another
            </Button>
          </div>
        )}
        <Field label="Anything to share before the meeting?" optional>
          <Textarea name="note" value={note} onValueChange={setNote} maxLength={2000} />
        </Field>
        {error && (
          <Alert tone="danger" live="assertive">
            {error}
          </Alert>
        )}
        <div>
          <Button variant="primary" type="submit" loading={sending} loadingLabel="Booking…">
            Confirm booking
          </Button>
        </div>
      </form>
    );
  }

  const times = byDay.get(day) ?? [];
  return (
    <div ref={step} tabIndex={-1} className="flex flex-col gap-4 outline-none">
      <h2 className="font-display text-xl font-semibold">Pick a time</h2>
      {error && (
        <Alert tone="danger" live="assertive">
          {error}
        </Alert>
      )}
      <div className="flex flex-col gap-6 lg:flex-row">
      <div className="w-full max-w-xs shrink-0">
        <Calendar
          aria-label="Choose a day"
          value={day}
          onValueChange={(next: string) => setDay(next)}
          min={days[0]}
          max={days.at(-1)}
          disabledDates={(iso: string) => !byDay.has(iso)}
          timeZone={timeZone}
        />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <h3 className="font-semibold">{times[0] ? dayName(times[0], timeZone) : "No times this day"}</h3>
        <ToggleGroup
          type="single"
          label="Choose a time"
          items={times.map((iso) => ({ value: iso, label: time(iso, timeZone) }))}
          value={start}
          onValueChange={(next: string) => {
            setError(null);
            setStart(next);
          }}
        />
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Globe className="h-3.5 w-3.5" aria-hidden="true" />
          Times are in {zoneName} time
        </p>
      </div>
      </div>
    </div>
  );
}
