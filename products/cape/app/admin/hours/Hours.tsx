"use client";
import { useEffect, useState } from "react";
import { EditorDialog, Editor, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import AdminPage from "../AdminPage";
import Waiting from "./Waiting";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Alert } from "@/packages/brand/react/Notice";
import { Checkbox } from "@/packages/brand/react/Choice";
import { Chip } from "@/packages/brand/react/controls";
import { Table, THead, TBody, Tr, Th, Td, TableEmpty } from "@/packages/brand/react/Table";
import { RowActions } from "@/packages/brand/react/RowActions";
import { Readout } from "../Instruments";
import { closingWords, hoursNow } from "./tape";
import { holidaySetInfo, suggestedHolidaySet } from "@/lib/routing/holiday-sets";
import styles from "../Admin.module.css";
import { PHONE } from "@/lib/place-names";
type Weekly = { day: number; open: string; close: string };
type Day = { id: string; date: string; kind: "open" | "closed"; reason: string | null };
type HolidaySet = { id: string; name: string; from: string; until: string };
type HoursConfig = { timeZone: string; weekly: Weekly[]; days: Day[]; holidays: { date: string; observed: string; name: string }[]; set?: boolean;
  holidaySet?: string | null; holidaySets?: HolidaySet[] };
const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const dateWords = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const fullDate = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const daysUntil = (date: string, today: string) => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
const inDays = (n: number) => n === 0 ? "Today" : n === 1 ? "Tomorrow" : `In ${n} days`;
/** The admin's own zone, which a first save drafts: a guess at a country would be wrong for most installs. */
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } };
const zones = (() => { try { return (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? null; } catch { return null; } })();

export default function Hours() {
  const resource = useResource<HoursConfig>("/api/admin/hours");
  const [adding, setAdding] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 30_000); return () => clearInterval(timer); }, []);
  const now = resource.data ? hoursNow(resource.data, new Date(clock)) : null;
  // Closed hours are decided before any number's own menu (`lib/engine/inbound.ts`).
  const head = { title: "Opening hours", description: "When callers are answered. Outside these hours every number plays its closed message and callers can leave a voicemail.",
    scope: now && resource.data?.set !== false && <Readout value={now.open ? "Open now" : "Closed now"} label={now.change ? closingWords(now.open, now.change) : ""} detail={now.detail ?? undefined} /> };
  if (!resource.data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  const data = resource.data;
  const notSet = data.set === false;
  // The centre's date, not UTC's. A zone the browser does not know falls back to UTC's date.
  const today = (() => { try { return new Intl.DateTimeFormat("en-CA", { timeZone: data.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(clock)); }
    catch { return new Date(clock).toISOString().slice(0, 10); } })();
  const end = new Date(`${today}T12:00:00Z`); end.setUTCFullYear(end.getUTCFullYear() + 1);
  const holidays = data.holidays.filter(holiday => (holiday.observed || holiday.date) >= today && (holiday.observed || holiday.date) < end.toISOString().slice(0, 10))
    .sort((a, b) => (a.observed || a.date).localeCompare(b.observed || b.date));
  // The zone and holidays are the admin's. Before the first save the draft is her own zone and the set it suggests.
  const sets = data.holidaySets ?? [];
  const draftZone = notSet ? browserZone() ?? data.timeZone : data.timeZone;
  const firstSet = notSet ? suggestedHolidaySet(draftZone, sets.map(s => s.id)) : null;
  const chosen = sets.find(s => s.id === data.holidaySet) ?? null;
  const runsOut = chosen && chosen.until < end.toISOString().slice(0, 10);
  // One PUT carries the zone, the week and the holiday list: each card sends its own part and the saved rest.
  const put = async (body: { timeZone: string; weekly: Weekly[]; holidaySet: string | null }) => {
    const saved = await request<HoursConfig>("/api/admin/hours", "PUT", body);
    // Days off have their own requests and can finish while this PUT is in flight.
    resource.setData(current => current ? { ...current, timeZone: saved.timeZone, weekly: saved.weekly, holidays: saved.holidays, set: saved.set,
      holidaySet: saved.holidaySet ?? null, holidaySets: saved.holidaySets ?? current.holidaySets } : current);
    return saved;
  };
  async function remove(day: Day) {
    try {
      await request(`/api/admin/hours/days/${encodeURIComponent(day.id)}`, "DELETE");
      resource.setData(current => current ? { ...current, days: current.days.filter(item => item.id !== day.id) } : current);
      toast("Day removed", { tone: "success", description: `${dateWords(day.date)} follows the weekly hours again.` });
    } catch (failure) { toastFailure(`${dateWords(day.date)} wasn’t removed`, failure); }
  }
  const days = [...data.days].sort((a, b) => a.date.localeCompare(b.date));
  return <AdminPage {...head}>
    {/* No calendar yet (`set: false`): callers are answered at any time until the week is saved. */}
    {notSet && <Alert tone="warning" title="Opening hours aren’t set yet">Until you save them, {PHONE} answers calls at any time of day. Choose your week below and press Save.</Alert>}

    <Editor title="When are you open?" description="Your weekly hours. A day with no hours is closed. Add a second time range for a split shift, such as a lunch break."
      initial={{ timeZone: draftZone, weekly: data.weekly }}
      save={async draft => { const saved = await put({ ...draft, holidaySet: notSet ? firstSet : data.holidaySet ?? null }); return { timeZone: saved.timeZone, weekly: saved.weekly }; }}>{(draft, set) => <>
      <Field name="timeZone" label="Time zone" width="medium" hint={notSet && browserZone() ? `Filled in from this computer (${browserZone()}). Change it if your team works in another time zone.` : "The hours below are in this time zone."}>{props => zones
        ? <select {...props} className="fx-select" required value={draft.timeZone} onChange={e => set({ ...draft, timeZone: e.target.value })}>
          {!zones.includes(draft.timeZone) && <option value={draft.timeZone}>{draft.timeZone}</option>}
          {zones.map(zone => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}</select>
        : <input {...props} className="fx-input" required value={draft.timeZone} onChange={e => set({ ...draft, timeZone: e.target.value })} />}</Field>
      <Field name="weekly" label="Weekly hours">{props => <div id={props.id} aria-describedby={props["aria-describedby"]} className={styles.week}>
        {weekdays.map((name, dayIndex) => <section className={styles.day} key={name} aria-label={name}><h3>{name}</h3>
          <div className={styles.dayBody}>
          {!draft.weekly.some(item => item.day === dayIndex + 1) && <span className={styles.closed}>Closed</span>}
          {draft.weekly.map((interval, index) => interval.day !== dayIndex + 1 ? null : <div className={styles.interval} key={index}>
            {(["open", "close"] as const).map(bound => <Field key={bound} name={`weekly.${index}.${bound}`} hiddenPrefix={name} label={bound === "open" ? "opens" : "closes"}>{props => <div>
              <input {...props} className="fx-input" type="time" required disabled={bound === "close" && interval.close === "24:00"} value={interval[bound] === "24:00" ? "" : interval[bound]} onChange={e => set({ ...draft, weekly: draft.weekly.map((value, i) => i === index ? { ...value, [bound]: e.target.value } : value) })} />
              {bound === "close" && <Checkbox id={`${props.id}-end`} size="sm" className={styles.endOfDay} label="Until midnight" checked={interval.close === "24:00"} onChange={e => set({ ...draft, weekly: draft.weekly.map((value, i) => i === index ? { ...value, close: e.target.checked ? "24:00" : "17:00" } : value) })} />}
            </div>}</Field>)}
            <button className="fx-btn fx-btn-sm fx-btn-ghost" type="button" aria-label={`Remove ${name} ${interval.open} to ${interval.close}`} onClick={() => set({ ...draft, weekly: draft.weekly.filter((_, i) => i !== index) })}>Remove</button>
          </div>)}
          <button className={`fx-btn fx-btn-sm ${styles.addOption}`} type="button" aria-label={`Add hours on ${name}`} onClick={() => set({ ...draft, weekly: [...draft.weekly, { day: dayIndex + 1, open: "09:00", close: "17:00" }] })}>Add hours</button>
          </div>
        </section>)}
      </div>}</Field>
    </>}</Editor>

    {/* A dated day changes a schedule; with none saved the server refuses it (`hours_not_set`), so the action waits for the week. */}
    <SettingsSection title="Days off and special hours" description="Dates that don’t follow the weekly hours: a day you close, or a day you open all day."
      actions={<button type="button" className="fx-btn fx-btn-sm" disabled={notSet} title={notSet ? "Save your weekly hours first" : undefined} onClick={() => setAdding(true)}>Add a day</button>}>
      {notSet && <p className={styles.muted}>Save your weekly hours first: a day off changes a schedule, and there isn’t one yet.</p>}
      <Table embedded stack caption="Days off and special hours">
        <THead><Tr><Th>Date</Th><Th>Open or closed</Th><Th>Reason</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
        <TBody>{!days.length ? <TableEmpty columns={4} bare headingLevel={3} title="No days off or special hours yet." hint="Add a day you close for a training, or open on a holiday." />
          : days.map(day => { const until = now ? daysUntil(day.date, now.local.date) : -1;
            return <Tr key={day.id}>
              <Td>{dateWords(day.date)}{until >= 0 && <span className={styles.muted}> · {inDays(until)}</span>}{until < 0 && <span className={styles.muted}> · Past</span>}</Td>
              <Td><Chip tone={day.kind === "open" ? "success" : "quiet"}>{day.kind === "open" ? "Open all day" : "Closed all day"}</Chip></Td>
              <Td>{day.reason || <span className={styles.muted}>No reason given</span>}</Td>
              <Td align="end"><RowActions label={`Actions for ${dateWords(day.date)}`} actions={[{ label: "Remove", tone: "danger", run: () => remove(day),
                confirm: { title: `Remove ${dateWords(day.date)}?`, message: `That day follows the weekly hours again${day.reason ? `, and the reason “${day.reason}” is deleted` : ""}.`, confirmLabel: "Remove", tone: "danger" } }]} /></Td>
            </Tr>; })}</TBody>
      </Table>
    </SettingsSection>
    <EditorDialog open={adding} onClose={() => setAdding(false)} title="Add a day off or special hours" description="Close or open all day on one date, whatever the weekly hours say."
      submitLabel="Add day" savedLabel="Day added." initial={{ date: "", kind: "closed" as "open" | "closed", reason: "" }} save={async draft => {
        const { day } = await request<{ day: Day }>("/api/admin/hours/days", "POST", draft);
        resource.setData(current => current ? { ...current, days: [...current.days.filter(item => item.date !== day.date), day] } : current);
        return draft;
      }}>{(draft, set) => <>
      <div className={styles.grid}><Field name="date" label="Date">{props => <input {...props} className="fx-input" type="date" required min={today} value={draft.date} onChange={e => set({ ...draft, date: e.target.value })} />}</Field>
      <Field name="kind" label="On that day">{props => <select {...props} className="fx-select" value={draft.kind} onChange={e => set({ ...draft, kind: e.target.value as "open" | "closed" })}><option value="closed">Closed all day</option><option value="open">Open all day</option></select>}</Field></div>
      <Field name="reason" label="Reason (optional)" hint="For your team, for example “Staff training”.">{props => <input {...props} className="fx-input" maxLength={200} value={draft.reason} onChange={e => set({ ...draft, reason: e.target.value })} />}</Field>
    </>}</EditorDialog>

    <Editor key={`${notSet}-${data.holidaySet ?? ""}`} title="Public holidays" description={`${PHONE} closes on the public holidays of the list you choose. A day you close at short notice goes under Days off and special hours.`}
      initial={{ holidaySet: data.holidaySet ?? null }}
      save={async draft => { const saved = await put({ timeZone: data.timeZone, weekly: data.weekly, holidaySet: draft.holidaySet }); return { holidaySet: saved.holidaySet ?? null }; }}>{(draft, set) => <>
      <Field name="holidaySet" label="Holiday list" width="medium" hint={notSet ? "Save your weekly hours first." : undefined}>{props =>
        <select {...props} className="fx-select" disabled={notSet} value={draft.holidaySet ?? ""} onChange={e => set({ holidaySet: e.target.value || null })}>
          <option value="">None: closed only on the days you add</option>
          {sets.map(s => <option key={s.id} value={s.id}>{s.name} (listed until {s.until.slice(0, 4)})</option>)}
        </select>}</Field>
      {runsOut && <Alert tone="warning" live="polite">{PHONE}’s {chosen.name} list ends on {fullDate(chosen.until)}. Add later holidays as days off, or update {PHONE}.</Alert>}
      {chosen && <Table embedded stack="line" caption={`${chosen.name} public holidays in the next 12 months`}>
        <THead><Tr><Th>Date</Th><Th>Holiday</Th><Th>When</Th></Tr></THead>
        <TBody>{!holidays.length ? <TableEmpty columns={3} bare headingLevel={3} title="No public holidays in the next 12 months." />
          : holidays.map(holiday => { const date = holiday.observed || holiday.date; return <Tr key={`${holiday.date}-${holiday.name}`}>
            <Td>{dateWords(date)}{holiday.observed && holiday.observed !== holiday.date && <span className={styles.muted}> · moved from {dateWords(holiday.date)}</span>}</Td>
            <Td>{holiday.name}</Td><Td>{now ? inDays(daysUntil(date, now.local.date)) : ""}</Td></Tr>; })}</TBody>
      </Table>}
      {chosen && holidaySetInfo(chosen.id).rule === "sunday-to-monday" && <p className={styles.muted}>A holiday on a Sunday is taken on the Monday.</p>}
    </>}</Editor>
    <Waiting />
  </AdminPage>;
}
