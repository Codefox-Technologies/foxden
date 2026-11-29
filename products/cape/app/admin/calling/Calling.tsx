"use client";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { useState } from "react";
import { TriangleAlert } from "lucide-react";
import AdminPage from "../AdminPage";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Chip } from "@/packages/brand/react/controls";
import { SpanLanes } from "@/packages/brand/react/SpanLanes";
import { EmptyState } from "../../components/States";
import Linked from "../../components/Linked";
import { ApiError, Editor, errorMessage, Field, Loading, request, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { Led, Readout } from "../Instruments";
import { dayBlocks } from "../hours/tape";
import { inCountry, NO_LOCAL_SALES_HOURS, PURPOSE_WORDS, typedNumberHint } from "@/lib/outbound/rule-words";
import { countryName, outboundLayers, type OutboundStatusView } from "./outbound-layers";
import styles from "../Admin.module.css";
import own from "./Calling.module.css";
import { formatDateTime } from "@codefox/shared/format/index.ts";

type Purpose = "reply" | "service" | "sales";
type Team = "agent" | "lead";
/** 0081: `maxCallMinutes` and `specialRateNumbers` are absent from an older server. */
type Settings = { countries: string[]; defaultNumberId: string | null; purposes: Record<Team, Purpose[]>; maxCallMinutes?: number; specialRateNumbers?: boolean;
  /** 0092: absent from an older server. */
  outcomeSetId?: string | null;
  /** 0100: where a national number is read and sales calls may go. Absent from an older server (South Africa). */
  homeCountry?: string };
type Weekly = { day: number; open: string; close: string };
/** D9's latest switch. Stage 3c review: an "on" covers one client (I2), and one past its expiry reads `expired` (M2). */
type OwnSales = { allowed: boolean; setting: null | { id: string; state: "on" | "off" | "expired"; reason: string; setBy: string; setAt: string; expiresAt: string | null;
  clientId: string | null; clientName: string | null } };
type Entry = { id: string; number: string; client: string; kind: "consent" | "existing-customer"; outcome: "given" | "refused"; source: "on-call" | "admin";
  interactionId: string | null; recordingId: string | null; offsetMs: number | null; reference: string | null; recordedBy: string; recordedAt: string };
type CallingData = {
  settings: Settings; lines: { id: string; label: string | null; number: string }[]; clients: { id: string; name: string }[];
  salesWindow: { profile: string; timeZone: string; weekly: Weekly[]; lastCallMinutes: number; holidays: { date: string; observed: string; name: string }[];
    /** Review I3: whether next year's public holidays are loaded, sales stop on 1 January of a year without them. */
    nextYear?: { year: number; loaded: boolean } };
  ownSales: OwnSales; consent: Entry[];
  /** 0092: the outbound sets a call outside a campaign may take. Absent from an older server. */
  outcomeSets?: { id: string; name: string; outcomes: number }[];
  /** Plan 03 P4 (RSV-17): the day's budget per scope, and what a longest call reserves. Absent from an older server. */
  budget?: Budget;
  /** Review F4 I2: each client's outbound limits. Absent from an older server. */
  limits?: Limits;
  /** 0081: every layer an outbound call passes; the instance's driver; Telnyx's profile countries (null on Twilio). */
  status?: OutboundStatusView;
  driver?: string;
  providerCountries?: string[] | null;
  /** 0099: the Telnyx outbound profile's bounds, their defaults and ranges. Null on Twilio; absent from an older server. */
  providerProfile?: { bounds: ProfileBounds; defaults: ProfileBounds; ranges: Record<keyof ProfileBounds, { min: number; max: number }> } | null;
  /** 0081: every country an admin may allow (the server's numbering plan). */
  countryChoices?: string[];
};
type ProfileBounds = { countries: string[]; concurrentCalls: number; dailySpendLimitUsd: number; maxDestinationRate: number };
type ClientLimits = { clientId: string; name: string; liveCalls: number | null; dialsPerDay: number; budgetUsdPerDay: number; set: boolean; agentsSignedIn: number };
type Limits = { defaults: { liveCalls: number | null; dialsPerDay: number; budgetUsdPerDay: number }; clients: ClientLimits[] };
type ScopeUse = { class: "spend" | "leg-concurrency"; scopeKey: string; kind: string; label: string; cap: number | null; held: number; committed: number;
  unsettledUnknown: number; settled: number; windowStart: string | null };
/** 0081: an example's figures are null when the country has no price yet; `note` names the price list entry. */
type Example = { label: string; country: string; origin?: string; line?: string | null; usd: number | null; terminationUsdPerMin: number | null; rateSource: string | null;
  note?: string | null };
type Budget = { scopes: ScopeUse[]; examples: Example[]; longestCallMinutes: number;
  /** 0081: whose prices these are, the provider account's daily cap, and the call length's bounds. Absent from an older server. */
  driver?: string;
  providerCap?: { usdPerDay: number; default: number; range: { min: number; max: number }; profileDailyLimitUsd?: number };
  callLength?: { minutes: number; defaultMinutes: number; min: number; max: number } };

/** Offered first in the country list: Cape's home market and the countries its founders' customers call. Any other can be added. */
const SUGGESTED = ["ZA", "GB", "US", "AE"];
/** The countries an admin can add (the server's list, the numbering plan's), by name. */
const byName = (codes: string[]): [string, string][] => codes.map(c => [c, countryName(c)] as [string, string]).sort((x, y) => x[1].localeCompare(y[1]));
const TEAMS: [Team, string][] = [["agent", "Agents"], ["lead", "Leads and managers"]];
const PURPOSES: Purpose[] = ["reply", "service", "sales"];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const API = "/api/admin/calling";

const when = (iso: string) => formatDateTime(iso, { zone: true });
const dateWords = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const offset = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const lineWords = (line: { label: string | null; number: string }) => line.label ? `${line.label} · ${line.number}` : line.number;
const minutesBefore = (hhmm: string, minutes: number) => { const m = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) - minutes; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

/** The weekly window as runs of days with the same hours: "Monday to Friday 08:00–20:00", "Saturday 09:00–13:00", "Sunday Closed". */
function weekRuns(weekly: Weekly[]) {
  const runs: { from: number; to: number; open: Weekly[] }[] = [];
  for (let day = 1; day <= 7; day++) {
    const open = weekly.filter(w => w.day === day);
    const key = open.map(w => `${w.open}-${w.close}`).join(","), last = runs.at(-1);
    if (last && last.to === day - 1 && last.open.map(w => `${w.open}-${w.close}`).join(",") === key) last.to = day;
    else runs.push({ from: day, to: day, open });
  }
  return runs.map(r => ({ days: r.from === r.to ? DAYS[r.from - 1] : `${DAYS[r.from - 1]} to ${DAYS[r.to - 1]}`, open: r.open }));
}

/** The page head's reading: whether any team may make sales calls, and on what. */
function salesReading(settings: Settings, ownSales: OwnSales) {
  const teams = TEAMS.filter(([team]) => settings.purposes[team].includes("sales")).map(([, words]) => words.toLowerCase());
  const d9 = ownSales.allowed && ownSales.setting?.state === "on";
  return <Readout value={teams.length ? "On" : "Off"} label="Sales calls"
    detail={!teams.length ? "no team may make them" : `${teams.length === TEAMS.length ? "every team" : `${teams[0]} only`} · ${d9 ? "own B2B: no consent needed" : "consent needed"}`} />;
}

/**
 * Plan 03 P3: Settings → Calling, the rules an outbound call is admitted under (`lib/outbound/admission.ts` decides;
 * `lib/admin/calling.ts` reads and writes): where calls may go and the fallback line; which kinds of call each team may
 * make; the South African sales hours, shown and never edited; D9's own-B2B setting where the instance allows it; and
 * the evidence ledger a sales call is admitted on. Every change is written with its access-log row.
 */
export default function Calling() {
  const resource = useResource<CallingData>(API);
  const data = resource.data;
  const head = { title: "Calling", description: "The rules every outbound call is checked against before it is dialled.",
    scope: data && <>{data.status && <Readout value={data.status.ready ? "On" : "Off"} label="Outbound calls"
      detail={data.status.ready ? "every layer lets a call through" : `${outboundLayers(data.status).filter(l => l.tone !== "on" && l.key !== "ownSales").length} to check below`} />}
      {salesReading(data.settings, data.ownSales)}</> };
  if (!data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  const settings = data.settings;
  // The suggested countries first, then any other allowed (saved, or added to the form), by name, unticking one keeps it listed.
  const shownFor = (allowed: string[]): [string, string][] => [...SUGGESTED, ...allowed.filter(c => !SUGGESTED.includes(c)).sort((a, b) => countryName(a).localeCompare(countryName(b)))]
    .map(c => [c, countryName(c)]);
  const order = (list: string[]) => shownFor(list).map(([code]) => code).filter(code => list.includes(code));
  const blocked = data.status?.provider?.blocked.length ? data.status.provider : null;
  const blockedWords = blocked && data.status ? outboundLayers(data.status).find(l => l.key === "provider" && l.tone === "off")?.words ?? null : null;
  const put = async (patch: Partial<Settings>) => {
    const result = await request<{ settings: Settings }>(API, "PUT", patch);
    resource.setData(current => current ? { ...current, settings: result.settings } : current);
    return result.settings;
  };
  return <AdminPage {...head}>
    {data.status && <OutboundCard status={data.status} />}
    {data.budget && <CallBudget budget={data.budget} limits={data.limits} />}
    {data.budget?.providerCap && <InstallLimits budget={data.budget} settings={settings} put={put} onSaved={() => resource.refresh()} />}
    {data.providerProfile && <ProfileBoundsCard profile={data.providerProfile} allowed={settings.countries} onSaved={() => resource.refresh()} />}
    {data.limits?.clients.map(c => <LimitsCard key={c.clientId} limits={c} defaults={data.limits!.defaults}
      onSaved={() => resource.refresh()} />)}
    <Editor id="where" className={own.anchor} title="Where calls may go" description="Every outbound call, whatever its kind, must go to one of these countries and leave on one of this instance’s lines."
      initial={{ countries: order(settings.countries), defaultNumberId: settings.defaultNumberId ?? "", specialRateNumbers: settings.specialRateNumbers ?? false, adding: "",
        homeCountry: settings.homeCountry ?? "ZA" }}
      save={async draft => {
        if (!draft.countries.length) throw new ApiError(400, "invalid_request", [{ path: "countries", message: "Choose at least one country." }]);
        const saved = await put({ countries: draft.countries, defaultNumberId: draft.defaultNumberId || null,
          ...(settings.specialRateNumbers !== undefined ? { specialRateNumbers: draft.specialRateNumbers } : {}),
          ...(settings.homeCountry !== undefined ? { homeCountry: draft.homeCountry } : {}) });
        return { countries: order(saved.countries), defaultNumberId: saved.defaultNumberId ?? "", specialRateNumbers: saved.specialRateNumbers ?? false, adding: "",
          homeCountry: saved.homeCountry ?? "ZA" };
      }}>{(draft, set) => { const shown = shownFor([...new Set([...settings.countries, ...draft.countries])]); return <>
      {settings.homeCountry !== undefined && <Field name="homeCountry" label="Home country" width="medium"
        hint={`A number typed without its country code is read as a number here, and sales calls may go only to numbers here${data.ownSales.allowed && data.ownSales.setting?.state === "on"
          ? ", except Codefox’s own B2B sales calls, which may go to any country ticked below" : ""}. It also sets the voice that reads prompts to callers. South Africa’s sales hours apply to sales calls to South Africa only.`}>{props =>
        <select {...props} className="fx-select" value={draft.homeCountry} onChange={e => set({ ...draft, homeCountry: e.target.value })}>
          {byName(data.countryChoices ?? SUGGESTED).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>}</Field>}
      {settings.homeCountry !== undefined && !draft.countries.includes(draft.homeCountry) && <p className={own.notice} role="note" data-home-not-allowed>
        {countryName(draft.homeCountry)} isn’t ticked below, so no call can go there yet.</p>}
      <Field name="countries" label="Countries" hint={data.providerCountries
        ? `Telnyx’s outbound profile carries ${data.providerCountries.map(countryName).join(", ")} only, and refuses a call anywhere else. Change that under Telnyx outbound profile.`
        : data.driver === "twilio" ? "Twilio must allow each country too (Voice → Settings → Geo permissions in the Twilio Console): Cape reads them, and marks an allowed country Twilio blocks."
        : undefined}>{props =>
        <div id={props.id} role="group" aria-label="Countries calls may go to" aria-describedby={props["aria-describedby"]} className={own.countries}>
          {shown.map(([code, name]) => <label key={code} className={styles.check}>
            <input type="checkbox" checked={draft.countries.includes(code)} onChange={e => set({ ...draft, countries: shown.map(([c]) => c).filter(c => c === code ? e.target.checked : draft.countries.includes(c)) })} />
            {name}{" "}<span className={own.code} aria-hidden>{code}</span>
            {/* An allowed country the phone provider itself refuses, beside its name. */}
            {blocked?.blocked.includes(code) && <span className={own.blocked} data-provider-blocked={code}>{blocked.driver === "twilio" ? "Twilio blocks it" : "Telnyx refuses it"}</span>}
          </label>)}
        </div>}</Field>
      {blockedWords && <p className={own.notice} role="note" data-provider-blocked-note><Linked text={blockedWords} /></p>}
      <Field name="adding" label="Add a country" width="medium" hint="Up to 20 countries. A country you add is priced from your phone provider before anyone can call it.">{props =>
        <select {...props} className="fx-select" value={draft.adding} onChange={e => { const code = e.target.value;
          set({ ...draft, adding: "", countries: code && !draft.countries.includes(code) ? [...draft.countries, code] : draft.countries }); }}>
          <option value="">Choose a country…</option>
          {byName(data.countryChoices ?? SUGGESTED).filter(([c]) => !shown.some(([s]) => s === c)).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>}</Field>
      {settings.specialRateNumbers !== undefined && <label className={styles.check}>
        <input type="checkbox" checked={draft.specialRateNumbers} onChange={e => set({ ...draft, specialRateNumbers: e.target.checked })} />
        Also allow special-rate numbers (shared-cost, universal access, personal numbers)</label>}
      {settings.specialRateNumbers !== undefined && <p className={styles.explain}>Premium-rate numbers are never called: their owner is paid by the minute, the classic way to run up a phone bill.</p>}
      <Field name="defaultNumberId" label="Fallback line" width="medium" hint="Used when neither the call’s own line nor the callee’s country decides, and when several lines tie.">{props =>
        <select {...props} className="fx-select" value={draft.defaultNumberId} onChange={e => set({ ...draft, defaultNumberId: e.target.value })}>
          <option value="">Oldest line{data.lines[0] ? ` (${lineWords(data.lines[0])})` : ""}</option>
          {data.lines.map(line => <option key={line.id} value={line.id}>{lineWords(line)}</option>)}
        </select>}</Field>
    </>; }}</Editor>

    {data.outcomeSets && <Editor id="outcomes" className={own.anchor} title="Wrap-up outcomes" description="The outcomes an agent picks from after a call dialled outside a campaign: from the dial pad, Fennec, the worklist or a callback. A campaign’s calls take the campaign’s own set."
      initial={{ outcomeSetId: settings.outcomeSetId ?? "" }}
      save={async draft => ({ outcomeSetId: (await put({ outcomeSetId: draft.outcomeSetId || null })).outcomeSetId ?? "" })}>{(draft, set) =>
      <Field name="outcomeSetId" label="Outcome set" width="medium" hint="Edit the sets themselves under Outcome sets. A call keeps the set it was dialled with.">{props =>
        <select {...props} className="fx-select" value={draft.outcomeSetId} onChange={e => set({ outcomeSetId: e.target.value })}>
          <option value="">Outbound (built-in)</option>
          {data.outcomeSets!.filter(s => s.id !== "ocs_builtinOutbound1").map(s => <option key={s.id} value={s.id}>{s.name} ({s.outcomes} outcomes)</option>)}
        </select>}</Field>}</Editor>}

    <Editor id="who" className={own.anchor} title="Who may make which calls" description="Returning a call is calling back someone who rang us, service is about something they already have with us, and sales is to sell something new: off for everyone until you switch it on here."
      initial={settings.purposes} save={async draft => (await put({ purposes: draft })).purposes}>{(draft, set) => <>
      <table className={own.matrix}>
        <caption className="fx-sr-only">The kinds of call each team may make</caption>
        <thead><tr><th scope="col"><span className="fx-sr-only">Team</span></th>{PURPOSES.map(p => <th scope="col" key={p}>{PURPOSE_WORDS[p]}</th>)}</tr></thead>
        <tbody>{TEAMS.map(([team, words]) => <tr key={team}>
          <th scope="row">{words}</th>
          {PURPOSES.map(p => <td key={p} data-purpose={p}><input type="checkbox" aria-label={`${words}: ${PURPOSE_WORDS[p]}`} checked={draft[team].includes(p)}
            onChange={e => set({ ...draft, [team]: PURPOSES.filter(x => x === p ? e.target.checked : draft[team].includes(x)) })} /></td>)}
        </tr>)}</tbody>
      </table>
      {TEAMS.filter(([team]) => !draft[team].length).map(([team, words]) => <p key={team} className={own.notice}>{words} can’t make any outbound calls.</p>)}
      {TEAMS.some(([team]) => draft[team].includes("sales")) && <p className={styles.explain}>{(settings.homeCountry ?? "ZA") === "ZA"
        ? "A sales call still needs the person’s recorded agreement (below) and South African sales hours; anything else is refused before it is dialled."
        : `A sales call still needs the person’s recorded agreement (below) and a number in ${inCountry(settings.homeCountry!)}; anything else is refused before it is dialled. ${NO_LOCAL_SALES_HOURS}`}</p>}
    </>}</Editor>

    <SalesHours window={data.salesWindow} home={settings.homeCountry ?? "ZA"} />
    {/* A customer install never allows it, so it draws nothing there rather than a card that can't be used. */}
    {data.ownSales.allowed && <OwnSalesCard ownSales={data.ownSales} clients={data.clients} onChange={ownSales => resource.setData(current => current ? { ...current, ownSales } : current)} />}
    <Ledger data={data} onAdded={entry => resource.setData(current => current ? { ...current, consent: [entry, ...current.consent] } : current)} />
  </AdminPage>;
}

/**
 * Review F4 I2: a client's outbound limits, live calls at once (blank: as many as agents are signed in), dials in a rolling
 * 24 h, and the day's call budget. The admission and the cost ledger read them at every call. The card names the
 * defaults a client without its own limits runs on.
 */
function LimitsCard({ limits, defaults, onSaved }: { limits: ClientLimits; defaults: Limits["defaults"]; onSaved: () => void }) {
  type Draft = { liveCalls: string; dialsPerDay: string; budgetUsdPerDay: string };
  const toDraft = (l: { liveCalls: number | null; dialsPerDay: number; budgetUsdPerDay: number }): Draft =>
    ({ liveCalls: l.liveCalls === null ? "" : String(l.liveCalls), dialsPerDay: String(l.dialsPerDay), budgetUsdPerDay: String(l.budgetUsdPerDay) });
  return <Editor title={`Outbound limits · ${limits.name}`}
    description={<>How much this client’s outbound calling may do at once and in a day. A call over a limit is not dialled; a power run waits for a free line rather than stopping. Unless set here: {defaults.dialsPerDay.toLocaleString("en-GB")} dials a day, {usd(defaults.budgetUsdPerDay)} a day, live calls up to the agents signed in.</>}
    initial={toDraft(limits)} save={async draft => {
      const number = (v: string) => v.trim() === "" ? NaN : Number(v);
      const result = await request<{ limits: ClientLimits }>(API, "POST", { action: "limits", clientId: limits.clientId,
        liveCalls: draft.liveCalls.trim() === "" ? null : number(draft.liveCalls), dialsPerDay: number(draft.dialsPerDay), budgetUsdPerDay: number(draft.budgetUsdPerDay) });
      onSaved();
      return toDraft(result.limits);
    }}>{(draft, set) => <div className={styles.grid}>
    <Field name="liveCalls" label="Live calls at once" width="medium" hint={`Leave blank for as many as agents are signed in (${limits.agentsSignedIn} now).`}>{props =>
      <input {...props} className="fx-input" inputMode="numeric" placeholder="Agents signed in" value={draft.liveCalls} onChange={e => set({ ...draft, liveCalls: e.target.value })} />}</Field>
    <Field name="dialsPerDay" label="Dials a day" width="medium" hint="In any 24 hours.">{props =>
      <input {...props} className="fx-input" inputMode="numeric" required value={draft.dialsPerDay} onChange={e => set({ ...draft, dialsPerDay: e.target.value })} />}</Field>
    <Field name="budgetUsdPerDay" label="Call budget a day (USD)" width="medium" hint="What its calls may cost in a day (UTC).">{props =>
      <input {...props} className="fx-input" inputMode="decimal" required value={draft.budgetUsdPerDay} onChange={e => set({ ...draft, budgetUsdPerDay: e.target.value })} />}</Field>
  </div>}</Editor>;
}

const usd = (n: number) => `USD ${n.toFixed(2)}`;
/** A per-minute rate to its own precision (USD 0.005/min, USD 0.50/min): never rounded to a cent it isn't. */
const perMinute = (n: number) => { const tight = n.toFixed(4).replace(/0+$/, ""); return `USD ${tight.split(".")[1]?.length >= 2 ? tight : n.toFixed(2)}/min`; };
const PROVIDER: Record<string, string> = { telnyx: "Telnyx", twilio: "Twilio" };
/** 0081: where a rate came from, in the words of THIS instance's provider, never another's. */
function rateSource(source: string | null, driver: string | undefined, note: string | null | undefined): string {
  const name = (driver && PROVIDER[driver]) || "your phone provider";
  if (source === "looked-up") return `${name}’s price list${note ? `: ${note}` : ""}`;
  if (source === "cdr" || source === "billed") return `from ${name}’s bills`;
  if (source === "declared") return `${name}’s published price (a bill can only raise it)`;
  if (source === "unrated-bound") return `${name}’s ceiling, no call there has been billed yet`;
  if (source === "test") return "a test rate";
  return source ?? "no price yet";
}

/**
 * Plan 03 P4 (RSV-17): the day's call budget and what is using it. Every outbound call and every transfer to an
 * outside number reserves its worst case before it is dialled; a call that doesn't fit what is left is refused. Each
 * part of the bar is said in words beside it: billed, placed (bill to come), placed with an outcome we could not
 * prove (kept as spent), and being dialled.
 */
function CallBudget({ budget, limits }: { budget: Budget; limits?: Limits }) {
  const spend = budget.scopes.filter(s => s.class === "spend" && s.cap !== null);
  const lines = budget.scopes.filter(s => s.class === "leg-concurrency" && s.kind === "client" && s.cap !== null);
  const account = spend.find(s => s.kind === "account");
  const smallest = Math.min(...spend.map(s => s.cap!));
  // 0081: an account cap below a client's own budget binds first, said, so the client's budget is never a number that can't be reached.
  const shadowed = account ? (limits?.clients ?? []).filter(c => c.budgetUsdPerDay > account.cap!) : [];
  return <SettingsSection aria-labelledby="budget-title" title={<><span id="budget-title">Daily call budget</span></>} description="Every outbound call, and every transfer to an outside number, sets aside its worst-case cost before it is dialled; a call that doesn’t fit what’s left of today is refused. The day starts at midnight UTC.">
    <ul className={own.budgets} aria-label="Call budgets today">{spend.map(s => {
      const used = s.settled + s.committed + s.unsettledUnknown + s.held, cap = s.cap!, left = Math.max(0, cap - used);
      const part = (n: number) => `${Math.min(100, (n / Math.max(cap, 0.01)) * 100)}%`;
      return <li key={s.scopeKey} className={own.budget} data-over={used >= cap || undefined}>
        <div className={own.budgetHead}><strong>{s.label}</strong><span className={own.budgetFigure}><b>{usd(used)}</b> of {usd(cap)} · {usd(left)} left</span></div>
        <div className={own.meter} role="img" aria-label={`${usd(used)} of ${usd(cap)} used today`}>
          <span data-part="settled" style={{ width: part(s.settled) }} /><span data-part="committed" style={{ width: part(s.committed) }} />
          <span data-part="unknown" style={{ width: part(s.unsettledUnknown) }} /><span data-part="held" style={{ width: part(s.held) }} />
        </div>
        <dl className={own.budgetParts}>
          <div data-part="settled"><dt>Billed</dt><dd>{usd(s.settled)}</dd></div>
          <div data-part="committed"><dt>Placed, bill to come</dt><dd>{usd(s.committed)}</dd></div>
          <div data-part="unknown"><dt>Placed, outcome unknown</dt><dd>{usd(s.unsettledUnknown)}</dd></div>
          <div data-part="held"><dt>Being dialled</dt><dd>{usd(s.held)}</dd></div>
        </dl>
      </li>;
    })}</ul>
    {lines.length > 0 && <p className={styles.explain}>Lines out in use now: {lines.map(l => `${l.label} ${l.committed + l.unsettledUnknown + l.held} of ${l.cap}`).join(" · ")}.</p>}
    {shadowed.length > 0 && <p className={own.quietNote} role="note"><TriangleAlert aria-hidden size={16} />
      <span>The phone provider account’s cap ({usd(account!.cap!)}) is below {shadowed.map(c => `${c.name}’s budget (${usd(c.budgetUsdPerDay)})`).join(" and ")}, so the account’s cap is what stops calls first.</span></p>}
    {budget.providerCap?.profileDailyLimitUsd !== undefined && <p className={styles.explain}>On Telnyx, the outbound profile Cape sets up also stops at {usd(budget.providerCap.profileDailyLimitUsd)} a day by itself, whatever the cap here says (Telnyx outbound profile, below).</p>}
    <h3 className={own.subhead}>What a typical {budget.longestCallMinutes}-minute call sets aside</h3>
    <ul className={own.rules} aria-label="What a typical call sets aside">{budget.examples.map(e => <li key={`${e.country}-${e.line ?? e.origin ?? "*"}`}><b>{e.label}</b>
      <span>{e.usd === null || e.terminationUsdPerMin === null ? "No price yet, Cape reads it from the phone provider within a minute of the country being allowed."
        : <>{usd(e.usd)}{e.usd > smallest ? ", more than a whole day’s budget, so it is refused"
          : Number.isFinite(smallest) ? ` · ${Math.floor(smallest / e.usd)} at once fit the smallest budget` : ""} · {perMinute(e.terminationUsdPerMin)}, {rateSource(e.rateSource, budget.driver, e.note)}</>}</span></li>)}</ul>
    <p className={styles.explain}>“Placed, outcome unknown” is a call whose placement we couldn’t confirm with the phone provider. It stays counted as spent until a bill or a person settles it.</p>
  </SettingsSection>;
}

/**
 * 0081: every layer an outbound call passes (`outbound-layers.ts`), each with its state and where it is changed, the
 * server's switch first, with the exact line that turns it on, since nothing on this page can.
 */
function OutboundCard({ status }: { status: OutboundStatusView }) {
  const layers = outboundLayers(status);
  return <SettingsSection aria-labelledby="outbound-title" data-ready={status.ready || undefined} title={<><span id="outbound-title">Outbound calling</span></>} description={<>{status.ready ? "Agents can call out: every layer below lets a call through. Each call is still checked against them all when it is dialled."
        : "Every layer below must let a call through before an agent can call out. The ones that don’t say what to change."}</>}>
    <ul className={own.layers} aria-label="What an outbound call needs">{layers.map(l => <li key={l.key} data-tone={l.tone}>
      <Led tone={l.tone} /><b>{l.label}</b>
      <span><Linked text={l.words} />{l.href && l.tone !== "on" && !l.href.startsWith("/admin/calling#") && <> <a href={l.href}>Open</a></>}</span>
    </li>)}</ul>
    {status.server.on === false && !status.server.providerUnconfigured && <div className={own.envLine}>
      <p>Outbound calling is switched off for this whole server. Whoever runs the server can switch it on from the server’s settings. Until then nobody can dial out, whatever this page says.</p>
    </div>}
  </SettingsSection>;
}

/**
 * 0081: the install's limits on one call and one day, the longest an outbound call may last (the provider ends it there,
 * and every call sets aside its cost for that long) and the phone provider account's daily cap (every client and outside
 * transfer together). Both access-logged.
 */
function InstallLimits({ budget, settings, put, onSaved }: { budget: Budget; settings: Settings; put: (patch: Partial<Settings>) => Promise<Settings>; onSaved: () => void }) {
  type Draft = { maxCallMinutes: string; usdPerDay: string };
  const cap = budget.providerCap!, length = budget.callLength;
  const initial: Draft = { maxCallMinutes: String(settings.maxCallMinutes ?? budget.longestCallMinutes), usdPerDay: String(cap.usdPerDay) };
  return <Editor title="Call length and the account’s cap"
    description={<>How long one outbound call may last, and what every client on this install may spend together in a day. Unless set here: {length?.defaultMinutes ?? 60} minutes, {usd(cap.default)} a day.</>}
    initial={initial} save={async draft => {
      const number = (v: string) => v.trim() === "" ? NaN : Number(v);
      let minutes = settings.maxCallMinutes ?? budget.longestCallMinutes, usdPerDay = cap.usdPerDay;
      if (draft.maxCallMinutes !== initial.maxCallMinutes) minutes = (await put({ maxCallMinutes: number(draft.maxCallMinutes) })).maxCallMinutes ?? minutes;
      if (draft.usdPerDay !== initial.usdPerDay) usdPerDay = (await request<{ providerCap: { usdPerDay: number } }>(API, "POST", { action: "provider-cap", usdPerDay: number(draft.usdPerDay) })).providerCap.usdPerDay;
      onSaved();
      return { maxCallMinutes: String(minutes), usdPerDay: String(usdPerDay) };
    }}>{(draft, set) => <div className={styles.grid}>
    <Field name="maxCallMinutes" label="Longest outbound call (minutes)" width="medium"
      hint={`${length?.min ?? 5}–${length?.max ?? 240}. The phone provider ends a call there; the agent is told five minutes before. Every call sets aside its cost for this long, so a shorter limit fits more calls in a budget.`}>{props =>
      <input {...props} className="fx-input" inputMode="numeric" required value={draft.maxCallMinutes} onChange={e => set({ ...draft, maxCallMinutes: e.target.value })} />}</Field>
    <Field name="usdPerDay" label="Phone provider account’s cap a day (USD)" width="medium"
      hint="Every client’s calls and outside transfers on this install, together, in a day (UTC). Each client’s own budget is under its Outbound limits.">{props =>
      <input {...props} className="fx-input" inputMode="decimal" required value={draft.usdPerDay} onChange={e => set({ ...draft, usdPerDay: e.target.value })} />}</Field>
  </div>}</Editor>;
}

/**
 * 0099: the Telnyx outbound profile's bounds, the install's: the countries it carries, calls at once, its daily spend limit
 * and its dearest rate a minute. Saved here, put on Telnyx by Settings → Provider's repair of the Outbound profile.
 */
function ProfileBoundsCard({ profile, allowed, onSaved }: { profile: NonNullable<CallingData["providerProfile"]>; allowed: string[]; onSaved: () => void }) {
  type Draft = { countries: string; concurrentCalls: string; dailySpendLimitUsd: string; maxDestinationRate: string };
  const toDraft = (b: ProfileBounds): Draft => ({ countries: b.countries.join(", "), concurrentCalls: String(b.concurrentCalls),
    dailySpendLimitUsd: String(b.dailySpendLimitUsd), maxDestinationRate: String(b.maxDestinationRate) });
  const { defaults: d, ranges: r } = profile;
  const missing = allowed.filter(c => !profile.bounds.countries.includes(c));
  return <Editor id="telnyx-profile" className={own.anchor} title="Telnyx outbound profile"
    description={<>The limits Telnyx itself enforces on every call Cape places, whatever this page’s other limits say. After saving, open Settings → Provider and repair the Outbound profile: Telnyx keeps the old limits until you do. Unless set here: {d.countries.join(", ")}; {d.concurrentCalls} calls at once; {usd(d.dailySpendLimitUsd)} a day; {perMinute(d.maxDestinationRate)}.</>}
    initial={toDraft(profile.bounds)} save={async draft => {
      const number = (v: string) => v.trim() === "" ? NaN : Number(v);
      const result = await request<{ providerProfile: { bounds: ProfileBounds } }>(API, "POST", { action: "provider-profile",
        countries: draft.countries.split(/[\s,]+/).map(c => c.trim().toUpperCase()).filter(Boolean),
        concurrentCalls: number(draft.concurrentCalls), dailySpendLimitUsd: number(draft.dailySpendLimitUsd), maxDestinationRate: number(draft.maxDestinationRate) });
      onSaved();
      return toDraft(result.providerProfile.bounds);
    }}>{(draft, set) => <>
    <Field name="countries" label="Countries it carries" hint={`Two-letter country codes, separated by commas, like ZA, GB. Telnyx refuses a call to any other country. Up to ${r.countries.max}.`}>{props =>
      <input {...props} className="fx-input" autoComplete="off" required value={draft.countries} onChange={e => set({ ...draft, countries: e.target.value })} />}</Field>
    {missing.length > 0 && <p className={own.notice} role="note" data-profile-missing>Calls may go to {missing.map(countryName).join(", ")} (Where calls may go), but the profile doesn’t carry {missing.length === 1 ? "it" : "them"}, so Telnyx refuses those calls.</p>}
    <div className={styles.grid}>
      <Field name="concurrentCalls" label="Calls at once" width="medium" hint={`${r.concurrentCalls.min} to ${r.concurrentCalls.max}. Every client’s outbound calls and outside transfers together.`}>{props =>
        <input {...props} className="fx-input" inputMode="numeric" required value={draft.concurrentCalls} onChange={e => set({ ...draft, concurrentCalls: e.target.value })} />}</Field>
      <Field name="dailySpendLimitUsd" label="Daily spend limit (USD)" width="medium" hint="Telnyx stops new calls once the profile has spent this much in a day.">{props =>
        <input {...props} className="fx-input" inputMode="decimal" required value={draft.dailySpendLimitUsd} onChange={e => set({ ...draft, dailySpendLimitUsd: e.target.value })} />}</Field>
      <Field name="maxDestinationRate" label="Dearest rate (USD a minute)" width="medium" hint="Telnyx refuses a number dearer than this. Cape also sets this rate aside for a country it has no price for yet.">{props =>
        <input {...props} className="fx-input" inputMode="decimal" required value={draft.maxDestinationRate} onChange={e => set({ ...draft, maxDestinationRate: e.target.value })} />}</Field>
    </div>
  </>}</Editor>;
}

/** The SA sales window (`lib/outbound/window.ts` `SA_SALES_PROFILE`): drawn as the Hours tape, said in words, never edited. */
function SalesHours({ window: w, home }: { window: CallingData["salesWindow"]; home: string }) {
  const runs = weekRuns(w.weekly);
  const [first, rest] = [w.holidays.slice(0, 6), w.holidays.slice(6)];
  const holiday = (h: CallingData["salesWindow"]["holidays"][number]) => <li key={`${h.date}-${h.name}`} className={own.holiday}>
    <span className={own.holidayWhen}>{dateWords(h.observed || h.date)}</span>
    <span>{h.name}{h.observed && h.observed !== h.date && <small className={own.moved}>Falls on {dateWords(h.date)}, so it’s kept on the Monday</small>}</span>
  </li>;
  return <SettingsSection aria-labelledby="sales-hours-title" title={<><span id="sales-hours-title">Sales calling hours (South Africa)</span></>} description={home === "ZA" ? "Set by law: the Consumer Protection Act limits when a business may call someone to sell to them. Every sales call is checked against these hours just before the number rings."
      : `Set by South African law (the Consumer Protection Act), for sales calls to South African numbers. Your home country is ${inCountry(home)}, so sales calls go there and these hours don’t apply to them. ${NO_LOCAL_SALES_HOURS}`}>
    <div className={own.hours}>
      {/* The same 24-hour ruler as Settings → Hours (the library's SpanLanes), the last minutes before each close drawn as hold. */}
      <SpanLanes fit label="Sales calling hours" duration={1440} words={{ holdKey: `Hatched: the last ${w.lastCallMinutes} minutes, when no new sales call starts`, laneIntervals: lane => `${lane}, sales hours` }} lanes={DAYS.map((name, index) => {
        const blocks = dayBlocks(w.weekly, index + 1);
        return { id: name, name: name.slice(0, 3), spans: blocks.flatMap(b => [
          { from: b.from * 1440, to: b.to * 1440 - w.lastCallMinutes, label: `${name} sales calls` },
          { from: b.to * 1440 - w.lastCallMinutes, to: b.to * 1440, tone: "hold" as const, label: `${name}, no new sales call` }]) };
      })} />
      <ul className={own.rules} aria-label="Sales calling hours in words">
        {runs.map(r => <li key={r.days}><b>{r.days}</b><span>{r.open.length ? r.open.map(o => `${o.open}–${o.close}`).join(", ") : "Closed"}</span></li>)}
        <li><b>Public holidays</b><span>Closed</span></li>
        <li><b>Last {w.lastCallMinutes} minutes</b><span>No new sales call: {runs.filter(r => r.open.length).map(r => `${r.days} from ${minutesBefore(r.open.at(-1)!.close, w.lastCallMinutes)}`).join(", ")}</span></li>
      </ul>
    </div>
    {w.nextYear && !w.nextYear.loaded && <p className={own.quietNote} role="note"><TriangleAlert aria-hidden size={16} />
      <span>{w.nextYear.year}’s public holidays aren’t loaded yet, sales calls stop on 1 January {w.nextYear.year} until they are.</span></p>}
    <h3 className={own.subhead}>The next public holidays</h3>
    {!w.holidays.length ? <p className={own.notice}>No public holidays are loaded for the next 12 months, so sales calls are paused until they are.</p>
      : <><ul className={own.holidays}>{first.map(holiday)}</ul>
        {rest.length > 0 && <details className={own.more}><summary>{rest.length} more in the next 12 months</summary><ul className={own.holidays}>{rest.map(holiday)}</ul></details>}</>}
  </SettingsSection>;
}

/**
 * D9: an operator-allowed, logged override of the consent evidence rule for the owner's own B2B sales calls. Only
 * on an instance that allows it
 * (`CAPE_OWN_B2B_SALES=allowed`); each switch needs a reason and a confirm, and is logged. Stage 3c review I2: switching
 * it on names the one client it covers, Codefox's own, chosen each time, never defaulted. M2: an "on" past its
 * expiry says Expired and reads as off, so it can be switched on again.
 */
function OwnSalesCard({ ownSales, clients, onChange }: { ownSales: OwnSales; clients: CallingData["clients"]; onChange: (next: OwnSales) => void }) {
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [clientId, setClientId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setting = ownSales.setting, on = setting?.state === "on", next = on ? "off" : "on";
  const covers = setting?.clientName ? <> Covers <b>{setting.clientName}</b> only.</> : null;
  async function submit() {
    if (next === "on" && !clientId) { setError("Choose the client this covers."); return; }
    if (!reason.trim()) { setError("Say why you’re switching it " + next + "."); return; }
    setBusy(true); setError(null);
    try {
      const result = await request<{ setting: OwnSales["setting"]; changed: boolean }>(API, "POST",
        { action: "own-sales", state: next, reason: reason.trim(), ...(next === "on" ? { clientId } : {}) });
      onChange({ ...ownSales, setting: result.setting });
      toast(result.changed ? `Codefox’s own B2B sales calls switched ${next}` : `Codefox’s own B2B sales calls were already ${next}`, { tone: result.changed ? "success" : "info" });
      setConfirming(false); setReason(""); setClientId("");
    } catch (failure) {
      setError(failure instanceof ApiError && failure.code === "not_allowed" ? "This instance doesn’t allow it. Nothing was changed."
        : failure instanceof ApiError && failure.status === 400 && JSON.stringify(failure.issues ?? "").includes("clientId") ? "Choose the client this covers, Codefox’s own."
        : errorMessage(failure));
    } finally { setBusy(false); }
  }
  return <SettingsSection className={own.ownSales} aria-labelledby="own-sales-title" data-state={on ? "on" : "off"} title={<><span id="own-sales-title">Codefox’s own B2B sales calls</span></>} description="For Codefox calling other businesses to sell its own services, from Codefox’s own instance.">
    <>
      <div className={own.warning} role="note" aria-label="Warning">
        <TriangleAlert aria-hidden size={18} />
        <div><strong>When this is on, sales calls on this instance don’t need recorded consent or an existing-customer record.</strong>
          <p>The sales hours and the do-not-call list still apply, and anyone who said no to sales calls is still refused. Every switch is logged with who made it and why, and appears in the access log.</p></div>
      </div>
      <div className={own.state}>
        <Led tone={on ? "on" : "off"} /><strong>{on ? "On" : setting?.state === "expired" ? "Expired" : "Off"}</strong>
        <p>{!setting ? "Never switched on." : <>
          {setting.state === "expired" ? `Expired ${setting.expiresAt ? when(setting.expiresAt) : ""}, switched on by ${setting.setBy}, ${when(setting.setAt)}` : `Switched ${setting.state} by ${setting.setBy}, ${when(setting.setAt)}`}
          {", "}<q>{setting.reason}</q>{setting.state !== "off" && covers && <>.{covers}</>}</>}</p>
      </div>
      {!confirming ? <div className={styles.actions}>
        <button type="button" className="fx-btn" onClick={() => { setConfirming(true); setError(null); }}>{on ? "Switch off" : "Switch on"}</button>
      </div> : <form className={own.confirm} aria-label={`Switch ${next} Codefox’s own B2B sales calls`} onSubmit={event => { event.preventDefault(); void submit(); }}>
        {next === "on" && <Field name="clientId" label="Client this covers" width="medium" hint="Only calls from this client’s lines (Codefox’s own) skip the consent rule; every other client keeps it.">{props =>
          <select {...props} className="fx-select" value={clientId} disabled={busy} onChange={e => { setClientId(e.target.value); setError(null); }}>
            <option value="" disabled>Choose the client this covers</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field>}
        <Field name="reason" label={`Why you’re switching it ${next}`} hint="Kept with the switch and in the access log.">{props =>
          <input {...props} className="fx-input" required maxLength={300} autoComplete="off" value={reason} disabled={busy} onChange={e => { setReason(e.target.value); setError(null); }} />}</Field>
        {error && <p className={own.notice} role="alert">{error}</p>}
        <div className={styles.actions}>
          <button className={`fx-btn ${on ? "fx-btn-primary" : "fx-btn-danger"}`} disabled={busy}>{busy ? "Saving…" : `Confirm: switch ${next}`}</button>
          <button type="button" className="fx-btn" disabled={busy} onClick={() => { setConfirming(false); setReason(""); setClientId(""); setError(null); }}>Cancel</button>
        </div>
      </form>}
    </>
  </SettingsSection>;
}

const blank = { number: "", reference: "", clientId: "" };

/** The evidence ledger (`consent_records`, append-only), newest first, and an admin's existing customers. */
function Ledger({ data, onAdded }: { data: CallingData; onAdded: (entry: Entry) => void }) {
  const choose = data.clients.length > 1;
  return <div className={styles.stack}>
    <SectionHead id="ledger-title" title="Consent and existing customers" count={data.consent.length} />
    <p className={`${styles.explain} ${own.ledgerIntro}`}>The evidence a sales call is made on. Agents record what someone said about sales calls during the call, against its recording; you add existing customers here. Nothing is edited or deleted: a newer record for a number counts over an older one.</p>
    <p className={`${styles.explain} ${own.ledgerIntro}`}>An existing customer can be called for sales only once the national opt-out registry has cleared their number, and there is no registry to check yet. So today a sales call needs agreement recorded on a call{data.ownSales.allowed ? ", or Codefox’s own B2B setting above" : ""}.</p>
    <Editor title="Add an existing customer" submitLabel="Add customer" savedLabel="Customer added." description="Someone who already buys from you, with the reference that proves it: an account, invoice or contract number."
      initial={blank} save={async draft => {
        const result = await request<{ entry: Entry }>(API, "POST", { action: "existing-customer", number: draft.number, reference: draft.reference.trim(), ...(choose ? { clientId: draft.clientId } : {}) });
        onAdded(result.entry);
        return blank;
      }}>{(draft, set) => <div className={own.addGrid} data-clients={choose || undefined}>
      <Field name="number" label="Phone number" hint={typedNumberHint(data.settings.homeCountry ?? "ZA")}>{props => <input {...props} className="fx-input" required type="tel" inputMode="tel" autoComplete="off" maxLength={40} value={draft.number} onChange={e => set({ ...draft, number: e.target.value })} />}</Field>
      <Field name="reference" label="Customer reference" hint="Account, invoice or contract number.">{props => <input {...props} className="fx-input" required maxLength={200} autoComplete="off" value={draft.reference} onChange={e => set({ ...draft, reference: e.target.value })} />}</Field>
      {choose && <Field name="clientId" label="Client">{props => <select {...props} className="fx-select" required value={draft.clientId} onChange={e => set({ ...draft, clientId: e.target.value })}>
        <option value="" disabled>Choose a client</option>{data.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field>}
    </div>}</Editor>
    {!data.consent.length ? <EmptyState headingLevel={3} title="Nothing recorded yet." hint="When an agent records an answer on a call, or you add an existing customer, it appears here." />
      : <ul className={own.entries} aria-labelledby="ledger-title">{data.consent.map(entry => <li key={entry.id} className={own.entry} data-outcome={entry.outcome}>
        <div className={own.entryHead}>
          <span className={own.number}>{entry.number}</span>
          <Chip tone={entry.outcome === "refused" ? "danger" : entry.kind === "existing-customer" ? "quiet" : "success"}>
            {entry.kind === "existing-customer" ? "Existing customer" : entry.outcome === "given" ? "Agreed to sales calls" : "Said no"}</Chip>
          {entry.reference && <span className={own.reference}>Ref {entry.reference}</span>}
        </div>
        <p className={own.meta}>
          {choose && <>{entry.client} · </>}
          {entry.source === "on-call" && entry.interactionId
            ? <a href={`/calls/${encodeURIComponent(entry.interactionId)}`}>On a call{entry.offsetMs !== null ? `, at ${offset(entry.offsetMs)} into the recording` : ""}</a>
            : entry.source === "on-call" ? "On a call" : "Added by a manager"}
          {` · ${entry.recordedBy} · `}<time dateTime={entry.recordedAt}>{when(entry.recordedAt)}</time>
        </p>
      </li>)}</ul>}
  </div>;
}
