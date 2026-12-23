import type { Actor } from "@/lib/access/actor";
import { calendarHolidaysFor, listCalendars, type CalendarView } from "@/lib/cfg/read";
import { REGION_CODES } from "@/lib/core/calendar/holidays";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { WEEKDAYS } from "@/lib/ui/cfg-forms";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ConfigForm, LifecycleButton } from "../ConfigForm";
import { CfgItem } from "@/components/config/CfgItem";
import { CalendarDays } from "lucide-react";
import { ChordTextarea } from "@/components/ui/ChordTextarea";
import { Field } from "@/packages/brand/react/Form";
import { Input } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";

const UK_PARTS: Record<string, string> = { "GB-EAW": "England and Wales", "GB-NIR": "Northern Ireland", "GB-SCT": "Scotland" };
const COUNTRY = new Intl.DisplayNames("en-GB", { type: "region" });
const regionName = (code: string) => UK_PARTS[code] ?? COUNTRY.of(code) ?? code;

function Fields({ c, zone }: { c?: CalendarView; zone: string }) {
  const d = c?.definition;
  return (<>
    {!c && <>
      <Field label="Name"><Input name="name" required maxLength={120} placeholder="UK office" /></Field>
      <Field label="Key" optional><Input name="key" pattern="[a-z][a-z0-9_]{0,62}" placeholder="made from the name" /></Field>
    </>}
    {c && <Field label="Name"><Input name="name" required maxLength={120} defaultValue={c.name} /></Field>}
    <Field label="Timezone"><Input name="timezone" required defaultValue={d?.timezone ?? zone} /></Field>
    <label className="wl-row"><input type="checkbox" name="isDefault" defaultChecked={c?.isDefault ?? false} /> The workspace default</label>
    <fieldset className="wl-form-set"><legend>Working hours (leave a day blank if it isn&apos;t worked)</legend>
      {WEEKDAYS.map(([day, label]) => {
        const ranges = d?.week[day]?.length ? d.week[day] : [!c && !["sat", "sun"].includes(day) ? ["09:00", "17:30"] : ["", ""]];
        return (
          <div key={day} className="wl-row" style={{ flexWrap: "wrap" }}>
            <span>{label}</span>
            {ranges.map(([s, e], i) => (
              <span key={i} className="wl-row">
                <input className="fx-input fx-input-sm" type="time" name={`${day}_start`} aria-label={`${label} start${i ? ` ${i + 1}` : ""}`} defaultValue={s} />
                <span aria-hidden>–</span>
                <input className="fx-input fx-input-sm" type="time" name={`${day}_end`} aria-label={`${label} end${i ? ` ${i + 1}` : ""}`} defaultValue={e} />
              </span>
            ))}
          </div>
        );
      })}
    </fieldset>
    <fieldset className="wl-form-set"><legend>Public holidays</legend>
      <div className="wl-row" style={{ flexWrap: "wrap" }}>
        {[...REGION_CODES].sort((a, b) => regionName(a).localeCompare(regionName(b))).map((r) => <label key={r} className="wl-row"><input type="checkbox" name="regions" value={r} defaultChecked={d?.regions.includes(r) ?? false} /> {regionName(r)}</label>)}
      </div>
    </fieldset>
    <label className="wl-form-q">Extra days off (one per line: date and name)
      <ChordTextarea className="fx-input" name="customDays" rows={3} defaultValue={d?.customDays.map((x) => `${x.date} ${x.name}`).join("\n") ?? ""} placeholder="2026-12-24 Christmas Eve" />
    </label>
    <label className="wl-form-q">Public holidays worked anyway (one date per line)
      <ChordTextarea className="fx-input" name="excludedDays" rows={2} defaultValue={d?.excludedDays.join("\n") ?? ""} placeholder="2026-08-31" />
    </label>
  </>);
}

/**
 * Managers only: nothing is drawn for anyone else. Every save is a change set and a new version; running SLA
 * clocks keep the version they started with.
 */
export async function Calendars({ actor, zone }: { actor: Actor; zone: string }) {
  const today = new Date().toISOString().slice(0, 10);
  const yearOn = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10);
  const data = await withReadSnapshot(async (tx) => {
    const cals = await listCalendars(tx, actor, { includeArchived: true });
    const holidays = new Map<string, Array<{ date: string; name: string }>>();
    for (const c of cals) if (!c.archived) holidays.set(c.key, (await calendarHolidaysFor(tx, actor, c.key, today, yearOn)).slice(0, 8));
    return { cals, holidays };
  }).catch((e) => { if (isDomainError(e) && e.code === "forbidden") return null; throw e; });
  if (!data) return null;
  const live = data.cals.filter((c) => !c.archived);
  const archived = data.cals.filter((c) => c.archived);
  return (
    <section className="sx-cfg-section" aria-labelledby="ws-hours">
      <h2 id="ws-hours">Working hours and holidays</h2>
      <p className="sx-section-note">Calendars, capacity and SLA targets count these hours. The default one is used wherever nothing else is named.</p>
      {live.length === 0 && <EmptyState bare headingLevel={3} title="No working hours yet" hint="Until you add them, SLA clocks count round the clock and a working day is 8 hours, Monday to Friday." />}
      {live.map((c) => (
        <CfgItem key={c.id} level={3} label={`Working hours ${c.name}`} icon={CalendarDays} title={c.name}
          tags={[c.isDefault ? "default" : null]}
          summary={<>
            {c.definition.timezone} · {Object.entries(c.definition.week).map(([d, r]) => `${d} ${r.map((x) => x.join("–")).join(", ")}`).join(" · ") || "no working hours"}
            {c.definition.regions.length ? ` · holidays: ${c.definition.regions.map(regionName).join(", ")}` : ""}
          </>}
          actions={<LifecycleButton op="archive_calendar" keyName={c.key} label="Archive" />}
          edit={<ConfigForm form="calendar.update" label={`Edit ${c.name}`} submit="Save hours" hidden={{ key: c.key }}><Fields c={c} zone={zone} /></ConfigForm>}>
          {(data.holidays.get(c.key) ?? []).length > 0 && (
            <p>Next days off: {(data.holidays.get(c.key) ?? []).map((h) => `${h.date} ${h.name}`).join(" · ")}</p>
          )}
        </CfgItem>
      ))}
      <details className="sx-cfg-item-more">
        <summary>{live.length ? "Add hours for another place" : "Add working hours"}</summary>
        <ConfigForm form="calendar.create" label="New working hours" submit="Add hours"><Fields zone={zone} /></ConfigForm>
      </details>
      {archived.length > 0 && (
        <details className="sx-archived">
          <summary>Archived hours</summary>
          <List className="sx-cfg-list">{archived.map((c) => <ListItem key={c.id} title={c.name} sub={c.key} trail={<LifecycleButton op="restore_calendar" keyName={c.key} label="Restore" />} />)}</List>
        </details>
      )}
    </section>
  );
}
