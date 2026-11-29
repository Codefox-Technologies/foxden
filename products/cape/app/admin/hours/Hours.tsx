"use client";
import { useEffect, useState } from "react";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { Editor, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import AdminPage from "../AdminPage";
import { SettingsGroup, SettingsRow } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Alert } from "@/packages/brand/react/Notice";
import { Checkbox } from "@/packages/brand/react/Choice";
import { SpanLanes } from "@/packages/brand/react/SpanLanes";
import { EmptyState } from "../../components/States";
import { Readout } from "../Instruments";
import { closingWords, dayBlocks, hoursNow } from "./tape";
import { holidaySetInfo, suggestedHolidaySet } from "@/lib/routing/holiday-sets";
import styles from "../Admin.module.css";
type Weekly = { day: number; open: string; close: string };
type Day = { id: string; date: string; kind: "open" | "closed"; reason: string | null };
type HolidaySet = { id: string; name: string; from: string; until: string };
type HoursConfig = { timeZone: string; weekly: Weekly[]; days: Day[]; holidays: { date: string; observed: string; name: string }[]; set?: boolean;
  holidaySet?: string | null; holidaySets?: HolidaySet[] };
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const span = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
const dateWords = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const fullDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const daysUntil = (date: string, today: string) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
/** The admin's own zone, which a first save drafts (0080): a guess at a country would be wrong for most installs. */
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } };

/**
 * The week on a 24-hour ruler (the library's SpanLanes, a lane a day, its minutes as the scale), drawn from the draft as
 * it is edited, with "now" at this time of day; when a dated override or holiday decides today, a line says so. Drawn
 * for the eye; the rows under it are the controls.
 */
function WeekTape({ weekly, now }: { weekly: Weekly[]; now: ReturnType<typeof hoursNow> }) {
  const total = weekly.reduce((sum, w) => sum + dayBlocks([w], w.day).reduce((m, b) => m + Math.round((b.to - b.from) * 1440), 0), 0);
  const todayRule = now && now.basis !== "weekly" ? (now.basis === "declared-open" ? `Open all day${now.detail ? ` · ${now.detail}` : ""}` : `Closed${now.detail ? ` · ${now.detail}` : ""}`) : null;
  return <div className={styles.stack}>
    <SpanLanes fit label="The week’s hours" duration={1440} words={{ laneIntervals: lane => `${lane}, open hours` }} now={now?.local.minutes} nowLabel={now ? span(now.local.minutes).padStart(5, "0") : undefined}
      lanes={weekdays.map((name, index) => {
        const blocks = dayBlocks(weekly, index + 1), minutes = blocks.reduce((m, b) => m + Math.round((b.to - b.from) * 1440), 0);
        return { id: name, name: `${name.slice(0, 3)} · ${minutes ? span(minutes) : "closed"}`, spans: blocks.map(b => ({ from: b.from * 1440, to: b.to * 1440, label: `${name} open` })) };
      })} />
    <p className={styles.muted}><b>{span(total)}</b> open a week{todayRule && <> · today: <span data-today-rule>{todayRule}</span></>}</p>
  </div>;
}
export default function Hours() {
  const confirm = useConfirm();
  const resource = useResource<HoursConfig>("/api/admin/hours");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  // "Now" reads the saved calendar, the way the engine will at the next call; the tape below draws the draft.
  const now = resource.data ? hoursNow(resource.data, new Date(clock)) : null;
  // Closed hours are decided before any number's own menu (`lib/engine/inbound.ts`), and refuse outbound calls too.
  const head = { title: "Hours", description: "When the centre is open. Outside these hours every number sends callers to voicemail, and outbound calls are refused.",
    scope: now && <Readout value={span(now.local.minutes).padStart(5, "0")} label={now.open ? "Open now" : "Closed now"} detail={now.change ? closingWords(now.open, now.change) : now.detail ?? undefined} /> };
  if (!resource.data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  const data = resource.data;
  // Review F5 (M8): the centre's date, not UTC's (a day behind from 00:00 to 02:00 SAST).
  // A zone the browser does not know (the server validates what it saves) falls back to UTC's date rather than breaking the page.
  const today = (() => { try { return new Intl.DateTimeFormat("en-CA", { timeZone: data.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(clock)); }
    catch { return new Date(clock).toISOString().slice(0, 10); } })();
  const end = new Date(`${today}T12:00:00Z`); end.setUTCFullYear(end.getUTCFullYear() + 1);
  const holidays = data.holidays.filter(holiday => (holiday.observed || holiday.date) >= today && (holiday.observed || holiday.date) < end.toISOString().slice(0, 10));
  // 0080: the zone and holidays are the admin's. Before the first save the draft is her own zone and the set it suggests.
  const sets = data.holidaySets ?? [];
  const draftZone = data.set === false ? browserZone() ?? data.timeZone : data.timeZone;
  const draftSet = data.set === false ? suggestedHolidaySet(draftZone, sets.map(s => s.id)) : data.holidaySet ?? null;
  const chosen = sets.find(s => s.id === data.holidaySet) ?? null;
  const runsOut = chosen && chosen.until < end.toISOString().slice(0, 10);
  return <AdminPage {...head}>
    {/* No calendar yet (`set: false`): the draft below is "always open", which is true for callers only — say so. */}
    {data.set === false && <Alert tone="warning" aria-label="Hours not set" title="Hours aren’t set yet">Until you save weekly hours, calls in are answered at any time, and outbound calling stays off: every dial is refused with “This line has no business hours set”. Choose the week below and save it.</Alert>}
    <Editor title="Weekly hours" description="A day without an interval is closed. Add a second interval for a split shift." initial={{ timeZone: draftZone, weekly: data.weekly, holidaySet: draftSet }} save={async draft => {
      const saved = await request<HoursConfig>("/api/admin/hours", "PUT", draft);
      // Overrides have their own mutations and can finish while this PUT is in flight.
      resource.setData(current => current ? { ...current, timeZone: saved.timeZone, weekly: saved.weekly, holidays: saved.holidays, set: saved.set,
        holidaySet: saved.holidaySet ?? null, holidaySets: saved.holidaySets ?? current.holidaySets } : current);
      return { timeZone: saved.timeZone, weekly: saved.weekly, holidaySet: saved.holidaySet ?? null };
    }}>{(draft, set) => <>
      <WeekTape weekly={draft.weekly} now={now} />
      <Field name="timeZone" label="Time zone" hint={data.set === false && browserZone() ? `Filled in from this browser’s zone (${browserZone()}): change it if the centre works in another. An IANA time zone, for example Europe/London or America/New_York.` : "An IANA time zone, for example Europe/London or America/New_York."} width="medium">{props => <input {...props} className="fx-input" required value={draft.timeZone} onChange={e => set({ ...draft, timeZone: e.target.value })} />}</Field>
      <Field name="holidaySet" label="Public holidays" hint="The line is closed on these holidays. A day declared at short notice is a closed date below." width="medium">{props =>
        <select {...props} className="fx-select" value={draft.holidaySet ?? ""} onChange={e => set({ ...draft, holidaySet: e.target.value || null })}>
          <option value="">None: closed only on the dates added below</option>
          {sets.map(s => <option key={s.id} value={s.id}>{s.name} (listed to {s.until.slice(0, 4)})</option>)}
        </select>}</Field>
      <Field name="weekly" label="Weekly schedule">{props => <div id={props.id} aria-describedby={props["aria-describedby"]} className={styles.week}>
        {weekdays.map((name, dayIndex) => <section className={styles.day} key={name} aria-label={name}><h3>{name}</h3>
          <div className={styles.dayBody}>
          {!draft.weekly.some(item => item.day === dayIndex + 1) && <span className={styles.closed}>Closed</span>}
          {draft.weekly.map((interval, index) => interval.day !== dayIndex + 1 ? null : <div className={styles.interval} key={index}>
            {(["open", "close"] as const).map(bound => <Field key={bound} name={`weekly.${index}.${bound}`} hiddenPrefix={name} label={bound === "open" ? "opens" : "closes"}>{props => <div>
              <input {...props} className="fx-input" type="time" required disabled={bound === "close" && interval.close === "24:00"} value={interval[bound] === "24:00" ? "" : interval[bound]} onChange={e => set({ ...draft, weekly: draft.weekly.map((value, i) => i === index ? { ...value, [bound]: e.target.value } : value) })} />
              {bound === "close" && <Checkbox id={`${props.id}-end`} size="sm" className={styles.endOfDay} label="End of day (24:00)" checked={interval.close === "24:00"} onChange={e => set({ ...draft, weekly: draft.weekly.map((value, i) => i === index ? { ...value, close: e.target.checked ? "24:00" : "17:00" } : value) })} />}
            </div>}</Field>)}
            <button className="fx-btn fx-btn-sm fx-btn-ghost" type="button" onClick={() => set({ ...draft, weekly: draft.weekly.filter((_, i) => i !== index) })}>Remove interval</button>
          </div>)}
          <button className={`fx-btn fx-btn-sm ${styles.addOption}`} type="button" onClick={() => set({ ...draft, weekly: [...draft.weekly, { day: dayIndex + 1, open: "09:00", close: "17:00" }] })}>Add {name} interval</button>
          </div>
        </section>)}
      </div>}</Field>
    </>}</Editor>
    {/* A dated override changes a schedule; with none saved yet, saving one used to create an always-open week behind the
        admin's back — which also switched outbound calling on around the clock. The server refuses it now (`hours_not_set`). */}
    {data.set === false ? <SettingsSection aria-label="Add dated override" title="Add dated override" description="Save the weekly hours above first: an override changes a schedule, and there isn’t one yet." />
    : <Editor title="Add dated override" savedLabel="Override added." description="Open or close on one date, whatever the weekly schedule says." initial={{ date: "", kind: "closed" as "open" | "closed", reason: "" }} save={async draft => {
      const { day } = await request<{ day: Day }>("/api/admin/hours/days", "POST", draft);
      resource.setData(current => current ? { ...current, days: [...current.days.filter(item => item.date !== day.date), day] } : current);
      return { date: "", kind: "closed" as const, reason: "" };
    }}>{(draft, set) => <>
      <div className={styles.grid}><Field name="date" label="Date">{props => <input {...props} className="fx-input" type="date" required value={draft.date} onChange={e => set({ ...draft, date: e.target.value })} />}</Field>
      <Field name="kind" label="Override">{props => <select {...props} className="fx-select" value={draft.kind} onChange={e => set({ ...draft, kind: e.target.value as "open" | "closed" })}><option value="closed">Closed</option><option value="open">Open</option></select>}</Field></div>
      <Field name="reason" label="Reason">{props => <input {...props} className="fx-input" value={draft.reason} onChange={e => set({ ...draft, reason: e.target.value })} />}</Field>
    </>}</Editor>}
    <SettingsGroup title="Dated overrides" description="Dates that do not follow the weekly schedule.">
      {!data.days.length ? <EmptyState bare headingLevel={3} title="No dated overrides." /> : [...data.days].sort((a, b) => a.date.localeCompare(b.date)).map(day => {
        const until = now ? daysUntil(day.date, now.local.date) : -1;
        return <SettingsRow key={day.id} label={<>{dateWords(day.date)}{until >= 0 && <span className={styles.muted}> {until === 0 ? "today" : `in ${until} d`}</span>}</>}
          hint={<><span className={styles.mono}>{day.date} · {day.kind === "open" ? "Open" : "Closed"}</span> · {day.reason || "No reason supplied"}</>}
          control={<button className="fx-btn fx-btn-sm" disabled={!!deleting} onClick={async () => {
            if (!(await confirm({ title: `Remove the override for ${day.date}?`, message: `${dateWords(day.date)} will follow the weekly schedule again${day.reason ? `, and “${day.reason}” is discarded` : ""}.`, confirmLabel: "Remove", tone: "danger" }))) return;
            setDeleting(day.id);
            try {
              await request(`/api/admin/hours/days/${encodeURIComponent(day.id)}`, "DELETE"); resource.setData(current => current ? { ...current, days: current.days.filter(item => item.id !== day.id) } : current);
              toast("Override removed.", { tone: "success", description: `${dateWords(day.date)} follows the weekly schedule again.` });
            } catch (failure) { toastFailure(`The override for ${day.date} wasn’t removed`, failure); } finally { setDeleting(null); }
          }}>Remove {day.date}</button>} />;
      })}
    </SettingsGroup>
    <SettingsGroup aria-label="Public holidays" title={chosen ? `Public holidays · ${chosen.name}` : "Public holidays"}
      description={!chosen ? "No public-holiday list is chosen, so the line closes only on the dates added above."
        : `The next 12 months, from the hours calendar.${holidaySetInfo(chosen.id).rule === "sunday-to-monday" ? " A Sunday holiday is observed on the Monday." : ""}`}>
      {runsOut && <div className={styles.groupNote}><Alert tone="warning" live="polite">Cape’s {chosen.name} list ends on {fullDate(chosen.until)}. Add later holidays as closed dates above, or update Cape.</Alert></div>}
      {!chosen ? null : !holidays.length ? <EmptyState bare headingLevel={3} title="No holidays returned for the next 12 months." /> : [...holidays].sort((a, b) => a.date.localeCompare(b.date)).map(holiday =>
        <SettingsRow key={`${holiday.date}-${holiday.name}`} label={<>{dateWords(holiday.observed || holiday.date)} · {holiday.name}{now && <span className={styles.muted}> in {daysUntil(holiday.observed || holiday.date, now.local.date)} d</span>}</>}
          hint={<span className={styles.mono}>{holiday.date}{holiday.observed && holiday.observed !== holiday.date && <> · Observed {holiday.observed}</>}</span>} />)}
    </SettingsGroup>
  </AdminPage>;
}
