"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import AdminPage from "../AdminPage";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Button, Chip } from "@/packages/brand/react/controls";
import { Checkbox, Switch } from "@/packages/brand/react/Choice";
import { Alert, Meter } from "@/packages/brand/react/Notice";
import { Tabs, TabPanel } from "@/packages/brand/react/Tabs";
import { Table, THead, TBody, Tr, Th, Td, TableEmpty, IdentCell } from "@/packages/brand/react/Table";
import { ToolbarBand } from "@/packages/brand/react/ToolbarBand";
import { SearchInput } from "@/packages/brand/react/inputs";
import { toast } from "@/packages/brand/react/Toaster";
import Linked from "../../components/Linked";
import { ApiError, toastFailure, Editor, EditorDialog, Field, Loading, request, useResource } from "../ui";
import { Led, Readout } from "../Instruments";
import type { callingRepairs } from "@/lib/admin/calling-repair";
import { dailyCapFor, inCountry, NO_LOCAL_SALES_HOURS, typedNumberHint } from "@/lib/outbound/rule-words";
import { countryName, outboundLayers, type OutboundStatusView } from "./outbound-layers";
import DoNotCall from "./DoNotCall";
import OutcomeSets from "./OutcomeSets";
import styles from "../Admin.module.css";
import own from "./Calling.module.css";
import { formatDateTime } from "@codefox/shared/format/index.ts";
import { PHONE } from "@/lib/place-names";

type Purpose = "reply" | "service" | "sales";
type Team = "agent" | "lead";
/** `maxCallMinutes` and `specialRateNumbers` are absent from an older server. */
type Settings = { countries: string[]; defaultNumberId: string | null; purposes: Record<Team, Purpose[]>; maxCallMinutes?: number; specialRateNumbers?: boolean;
  outcomeSetId?: string | null; homeCountry?: string;
  /** Agents can call any number. Absent from an older server. */
  anyNumber?: boolean;
  /** The daily budget is on (a call that doesn't fit a budget is refused). Absent from an older server. */
  dailyBudget?: boolean };
type Weekly = { day: number; open: string; close: string };
/** An "on" covers one client, and one past its expiry reads `expired`. */
type OwnSales = { allowed: boolean; setting: null | { id: string; state: "on" | "off" | "expired"; reason: string; setBy: string; setAt: string; expiresAt: string | null;
  clientId: string | null; clientName: string | null } };
type Entry = { id: string; number: string; client: string; kind: "consent" | "existing-customer"; outcome: "given" | "refused"; source: "on-call" | "admin" | "import";
  interactionId: string | null; recordingId: string | null; offsetMs: number | null; reference: string | null; recordedBy: string; recordedAt: string };
type Repair = ReturnType<typeof callingRepairs>[number];
type CallingData = {
  fallbackIssue?: { label: string; number: string; replacementId: string | null } | null;
  repairs?: Repair[];
  settings: Settings; lines: { id: string; label: string | null; number: string }[]; clients: { id: string; name: string }[];
  salesWindow: { profile: string; timeZone: string; weekly: Weekly[]; lastCallMinutes: number; holidays: { date: string; observed: string; name: string }[];
    nextYear?: { year: number; loaded: boolean } };
  ownSales: OwnSales; consent: Entry[];
  budget?: Budget; limits?: Limits; status?: OutboundStatusView; driver?: string; providerCountries?: string[] | null;
  /** The Telnyx outbound profile's bounds. Null on Twilio. */
  providerProfile?: { bounds: ProfileBounds; defaults: ProfileBounds; ranges: Record<keyof ProfileBounds, { min: number; max: number }> } | null;
  countryChoices?: string[];
};
type ProfileBounds = { countries: string[]; concurrentCalls: number; dailySpendLimitUsd: number; maxDestinationRate: number };
type ClientLimits = { clientId: string; name: string; liveCalls: number | null; dialsPerDay: number; budgetUsdPerDay: number; set: boolean; agentsSignedIn: number };
type Limits = { defaults: { liveCalls: number | null; dialsPerDay: number; budgetUsdPerDay: number }; clients: ClientLimits[] };
type ScopeUse = { class: "spend" | "leg-concurrency"; scopeKey: string; kind: string; label: string; cap: number | null; held: number; committed: number;
  unsettledUnknown: number; settled: number; windowStart: string | null };
type Example = { label: string; country: string; usd: number | null };
type Budget = { scopes: ScopeUse[]; examples: Example[]; longestCallMinutes: number; driver?: string;
  providerCap?: { usdPerDay: number; default: number; range: { min: number; max: number }; profileDailyLimitUsd?: number };
  callLength?: { minutes: number; defaultMinutes: number; min: number; max: number } };

const SUGGESTED = ["ZA", "GB", "US", "AE"];
const byName = (codes: string[]): [string, string][] => codes.map(c => [c, countryName(c)] as [string, string]).sort((x, y) => x[1].localeCompare(y[1]));
const TEAMS: [Team, string][] = [["agent", "Agents"], ["lead", "Leads and managers"]];
const KINDS: [Purpose, string, string][] = [
  ["reply", "Calling someone back", "Someone who rang you in the last 30 days."],
  ["service", "Calls to existing customers", "A customer, or someone who rang you in the last 90 days, about what they already have."],
  ["sales", "Sales calls", "Selling something new. The person must have agreed to it on an earlier call, and the legal hours below apply."],
];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const API = "/api/admin/calling";
const PAGE = 25;
const FIX: Record<string, string> = { "/admin/provider": "Open Phone provider", "/admin/hours": "Open Opening hours", "/admin": "Open Numbers" };

const usd = (n: number) => `USD ${n.toFixed(2)}`;
const perMinute = (n: number) => { const tight = n.toFixed(4).replace(/0+$/, ""); return `USD ${tight.split(".")[1]?.length >= 2 ? tight : n.toFixed(2)} a minute`; };
const when = (iso: string) => formatDateTime(iso, { zone: true });
const dateWords = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const offset = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const lineWords = (line: { label: string | null; number: string }) => line.label ? `${line.label} (${line.number})` : line.number;
const minutesBefore = (hhmm: string, minutes: number) => { const m = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) - minutes; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
const number = (v: string) => v.trim() === "" ? NaN : Number(v);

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

function underPrefix(failure: unknown, prefix: string): unknown {
  if (!(failure instanceof ApiError) || !Array.isArray(failure.issues)) return failure;
  return new ApiError(failure.status, failure.code, failure.issues.map((i: { path?: unknown; message?: unknown }) =>
    ({ ...i, path: [prefix, ...(Array.isArray(i.path) ? i.path : [i.path])] })), failure.body);
}

const TABS = [["rules", "Rules"], ["do-not-call", "Do not call"], ["customers", "Customers and consent"], ["outcomes", "Call outcomes"]] as const;
export default function Calling() {
  const router = useRouter(), asked = useSearchParams().get("tab");
  const tab = TABS.some(([value]) => value === asked) ? asked! : "rules";
  const open = (next: string) => router.replace(next === "rules" ? "/admin/calling" : `/admin/calling?tab=${next}`, { scroll: false });
  const resource = useResource<CallingData>(API);
  const data = resource.data;
  const ready = data?.status?.ready;
  const head = { title: "Calling rules", description: "Who your team may call, what for, and how much calling out may cost. Every call out is checked against these rules just before it is placed.",
    scope: data?.status && <Readout tone={ready ? "on" : "warn"} value={ready ? "Ready" : "Not ready"} label="Calling out"
      detail={ready ? "your team can call out" : "see what is missing below"} /> };
  if (!data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  const settings = data.settings;
  const put = async (patch: Partial<Settings>) => {
    const result = await request<{ settings: Settings }>(API, "PUT", patch);
    resource.setData(current => current ? { ...current, settings: result.settings } : current);
    return result.settings;
  };
  return <AdminPage {...head}>
    <Tabs label="Calling rules" value={tab} onValueChange={open} items={TABS.map(([value, label]) => ({ value, label }))}>
      <TabPanel value="rules" className={own.panel}>
        {data.status && <CanCallOut status={data.status} repairs={data.repairs ?? []} refresh={resource.refresh} />}
        <WhoToCall data={data} put={put} onSaved={resource.refresh} />
        <WhatFor settings={settings} put={put} onSaved={resource.refresh} />
        {data.budget && <Spending data={data} put={put} onSaved={resource.refresh} />}
        <SalesCalls data={data} onChange={ownSales => resource.setData(current => current ? { ...current, ownSales } : current)} />
        {data.providerProfile && <TelnyxLimits profile={data.providerProfile} onSaved={resource.refresh} />}
      </TabPanel>
      <TabPanel value="do-not-call" className={own.panel}><DoNotCall /></TabPanel>
      <TabPanel value="customers" className={own.panel}>
        <Ledger data={data} onAdded={entry => resource.setData(current => current ? { ...current, consent: [entry, ...current.consent] } : current)} />
      </TabPanel>
      <TabPanel value="outcomes" className={own.panel}><OutcomeSets /></TabPanel>
    </Tabs>
  </AdminPage>;
}

function CanCallOut({ status, repairs, refresh }: { status: OutboundStatusView; repairs: Repair[]; refresh: () => void }) {
  const [busy, setBusy] = useState<Repair | null>(null);
  async function apply(r: Repair) {
    setBusy(r);
    try {
      await request(API + "/repair", "POST", r.input);
      toast(r.input.action === "country" || r.input.action === "profile" ? "Confirmed by Telnyx" : "Calling rule updated",
        { tone: "success", description: r.label });
    } catch (error) { toastFailure("Couldn’t apply this change", error); }
    finally { setBusy(null); refresh(); }
  }
  const layers = outboundLayers(status).filter(l => l.key !== "ownSales");
  const missing = layers.filter(l => l.tone !== "on").length;
  return <SettingsSection id="can-call" title="Can your team call out?" description={status.ready
    ? "Yes. Each call is still checked against these rules just before it is placed."
    : `Not yet: ${missing === 1 ? "one thing needs" : `${missing} things need`} your attention.`}>
    <ul className={own.layers} aria-label="What calling out needs">{layers.map(l => <li key={l.key} data-tone={l.tone}>
      <Led tone={l.tone === "off" ? "danger" : l.tone} /><b>{l.label}</b>
      <div>
        {!repairs.some(r => r.layer === l.key) ? <Linked text={l.words} /> : l.key === "budget" ?
          <p>A {status.budget.maxCallMinutes}-minute call to {status.budget.tooDear.map(countryName).join(", ")} can exceed the daily limit.</p> : null}
        {repairs.filter(r => r.layer === l.key).map(r => <div key={r.input.action + r.input.key} className={styles.facts}>
          <p>{r.explanation}</p>
          <div><Button size="sm" loading={busy === r} disabled={!!busy} onClick={() => void apply(r)}>{r.label}</Button></div>
        </div>)}
        {l.key === "provider" && status.provider?.blocked.length ? <Link href="#where">Remove a country instead</Link> : null}
        {l.key === "budget" && status.budget.tooDear.length > 0 && <Link href="#spending">Shorten the longest call instead</Link>}
      </div>
      {l.tone !== "on" && l.href && !repairs.some(r => r.layer === l.key) ? <Link className="fx-btn fx-btn-sm" href={l.href}>{FIX[l.href] ?? "Change"}</Link> : <span />}
    </li>)}</ul>
  </SettingsSection>;
}

function WhoToCall({ data, put, onSaved }: { data: CallingData; put: (patch: Partial<Settings>) => Promise<Settings>; onSaved: () => void }) {
  const settings = data.settings;
  const shownFor = (allowed: string[]): [string, string][] => [...SUGGESTED, ...allowed.filter(c => !SUGGESTED.includes(c)).sort((a, b) => countryName(a).localeCompare(countryName(b)))]
    .map(c => [c, countryName(c)]);
  const order = (list: string[]) => shownFor(list).map(([code]) => code).filter(code => list.includes(code));
  const blocked = data.status?.provider?.blocked.length ? data.status.provider : null;
  const toDraft = (s: Settings) => ({ anyNumber: s.anyNumber ?? true, countries: order(s.countries), defaultNumberId: s.defaultNumberId ?? "", specialRateNumbers: s.specialRateNumbers ?? false, adding: "", homeCountry: s.homeCountry ?? "ZA" });
  return <Editor id="where" className={own.anchor} title="Who can your team call?" description="Whether agents may call any number, and the countries calls may go to. A call to anywhere else is not placed, and the agent is told why."
    initial={toDraft(settings)} savedLabel={null} save={async draft => {
      if (!draft.countries.length) throw new ApiError(400, "invalid_request", [{ path: "countries", message: "Choose at least one country." }]);
      const saved = toDraft(await put({ countries: draft.countries, ...(draft.defaultNumberId !== (settings.defaultNumberId ?? "") && { defaultNumberId: draft.defaultNumberId || null }),
        ...(settings.anyNumber !== undefined ? { anyNumber: draft.anyNumber } : {}),
        ...(settings.specialRateNumbers !== undefined ? { specialRateNumbers: draft.specialRateNumbers } : {}),
        ...(settings.homeCountry !== undefined ? { homeCountry: draft.homeCountry } : {}) }));
      const was = settings.anyNumber ?? true;
      toast(saved.anyNumber !== undefined && saved.anyNumber !== was ? (saved.anyNumber ? "Agents can call any number" : "Agents now give a reason for each call") : "Who can your team call? saved.",
        { tone: "success", id: "who-can-call-saved" });
      onSaved();
      return saved;
    }}>{(draft, set) => { const shown = shownFor([...new Set([...settings.countries, ...draft.countries])]); return <>
    {/* Off, every call an agent makes needs a reason Cape can check, and keeps to the opening hours. */}
    {settings.anyNumber !== undefined && <Switch label="Agents can call any number" checked={draft.anyNumber} onChange={e => set({ ...draft, anyNumber: e.target.checked })} data-any-number
      description={`Off, agents give a reason ${PHONE} checks for each call they make themselves, and those calls go out only in opening hours.`} />}
    {settings.homeCountry !== undefined && <Field name="homeCountry" label="Home country" width="medium"
      hint="Where your team and most of the people you call are. A number typed without a country code is read as a number here, and sales calls go only to numbers here.">{props =>
      <select {...props} className="fx-select" value={draft.homeCountry} onChange={e => set({ ...draft, homeCountry: e.target.value })}>
        {byName(data.countryChoices ?? SUGGESTED).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </select>}</Field>}
    {settings.homeCountry !== undefined && !draft.countries.includes(draft.homeCountry) && <Alert tone="warning" live="polite">{countryName(draft.homeCountry)} isn’t ticked below, so no call can go there yet.</Alert>}
    <Field name="countries" label="Countries your team can call" hint={data.providerCountries
      ? `Telnyx is set up for ${data.providerCountries.map(countryName).join(", ")} only. Adding another here offers a button above that adds it on Telnyx too.`
      : data.driver === "twilio" ? `Twilio must allow each country on your account too. ${PHONE} checks, and marks a country Twilio blocks.` : undefined}>{props =>
      <div id={props.id} role="group" aria-label="Countries your team can call" aria-describedby={props["aria-describedby"]} className={own.countries}>
        {shown.map(([code, name]) => <Checkbox key={code} id={`country-${code}`} checked={draft.countries.includes(code)}
          onChange={e => set({ ...draft, countries: shown.map(([c]) => c).filter(c => c === code ? e.target.checked : draft.countries.includes(c)) })}
          label={<>{name}{blocked?.blocked.includes(code) && <> <Chip tone="danger" size="sm" data-provider-blocked={code}>{blocked.driver === "twilio" ? "Twilio blocks it" : "Telnyx refuses it"}</Chip></>}</>} />)}
      </div>}</Field>
    <Field name="adding" label="Add a country" width="medium" hint={`Up to 20 countries. ${PHONE} asks your provider what calls there cost before anyone can call.`}>{props =>
      <select {...props} className="fx-select" value={draft.adding} onChange={e => { const code = e.target.value;
        set({ ...draft, adding: "", countries: code && !draft.countries.includes(code) ? [...draft.countries, code] : draft.countries }); }}>
        <option value="">Choose a country…</option>
        {byName(data.countryChoices ?? SUGGESTED).filter(([c]) => !shown.some(([s]) => s === c)).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </select>}</Field>
    {settings.specialRateNumbers !== undefined && <Switch label="Also call special-rate numbers" checked={draft.specialRateNumbers} onChange={e => set({ ...draft, specialRateNumbers: e.target.checked })}
      description="Shared-cost and personal numbers. Premium-rate numbers, which charge by the minute, are never called." />}
    <Field name="defaultNumberId" label="Number to call from" width="medium" hint={`${PHONE} looks for a local number first, then the lowest stored price. This number breaks ties and covers missing prices.`}>{props =>
      <select {...props} className="fx-select" value={draft.defaultNumberId} onChange={e => set({ ...draft, defaultNumberId: e.target.value })}>
        {data.fallbackIssue && <option disabled value={settings.defaultNumberId ?? ""}>{lineWords(data.fallbackIssue)} · Unavailable</option>}
        <option value="">Your oldest number{data.lines[0] ? ` (${lineWords(data.lines[0])})` : ""}</option>
        {data.lines.map(line => <option key={line.id} value={line.id}>{lineWords(line)}</option>)}
      </select>}</Field>
  </>; }}</Editor>;
}

function WhatFor({ settings, put, onSaved }: { settings: Settings; put: (patch: Partial<Settings>) => Promise<Settings>; onSaved: () => void }) {
  return <Editor id="who" className={own.anchor} title="What kinds of call may each role make?" description="Sales calls are off for everyone until you switch them on here."
    initial={settings.purposes} save={async draft => { const saved = (await put({ purposes: draft })).purposes; onSaved(); return saved; }}>{(draft, set) => <>
    <div className={own.matrixWrap}><table className={own.matrix}>
      <caption className="fx-sr-only">The kinds of call each role may make</caption>
      <thead><tr><th scope="col"><span className="fx-sr-only">Role</span></th>{KINDS.map(([p, words]) => <th scope="col" key={p}>{words}</th>)}</tr></thead>
      <tbody>{TEAMS.map(([team, words]) => <tr key={team}>
        <th scope="row">{words}</th>
        {KINDS.map(([p, kind]) => <td key={p} data-purpose={p}><Checkbox aria-label={`${words}: ${kind}`} checked={draft[team].includes(p)}
          onChange={e => set({ ...draft, [team]: KINDS.map(([x]) => x).filter(x => x === p ? e.target.checked : draft[team].includes(x)) })} /></td>)}
      </tr>)}</tbody>
    </table></div>
    <dl className={own.kinds}>{KINDS.map(([p, words, meaning]) => <div key={p}><dt>{words}</dt><dd>{meaning}</dd></div>)}</dl>
    {TEAMS.filter(([team]) => !draft[team].length).map(([team, words]) => <Alert key={team} tone="warning" live="polite">{words} can’t make any calls out.</Alert>)}
  </>}</Editor>;
}

function scopeName(s: ScopeUse, clients: number) {
  if (s.kind === "account") return "All calls together";
  if (s.kind === "profile") return "Telnyx’s own daily limit";
  return clients > 1 ? `${s.label}’s calls` : "Your team’s calls";
}

/**
 * Every call sets aside what it could cost at its longest before it is placed, so the longest call is part of the
 * budget.
 */
function Spending({ data, put, onSaved }: { data: CallingData; put: (patch: Partial<Settings>) => Promise<Settings>; onSaved: () => void }) {
  const budget = data.budget!, cap = budget.providerCap, length = budget.callLength, clients = data.limits?.clients ?? [];
  const spend = budget.scopes.filter(s => s.class === "spend" && s.cap !== null);
  type ClientDraft = { liveCalls: string; dialsPerDay: string; budgetUsdPerDay: string };
  type Draft = { dailyBudget: boolean; maxCallMinutes: string; usdPerDay: string; clients: Record<string, ClientDraft> };
  const clientDraft = (l: { liveCalls: number | null; dialsPerDay: number; budgetUsdPerDay: number }): ClientDraft =>
    ({ liveCalls: l.liveCalls === null ? "" : String(l.liveCalls), dialsPerDay: String(l.dialsPerDay), budgetUsdPerDay: String(l.budgetUsdPerDay) });
  const initial: Draft = { dailyBudget: data.settings.dailyBudget ?? true, maxCallMinutes: String(data.settings.maxCallMinutes ?? budget.longestCallMinutes), usdPerDay: cap ? String(cap.usdPerDay) : "",
    clients: Object.fromEntries(clients.map(c => [c.clientId, clientDraft(c)])) };
  const account = spend.find(s => s.kind === "account");
  const shadowed = account ? clients.filter(c => c.budgetUsdPerDay > account.cap!) : [];
  const priced = budget.examples.filter(e => e.usd !== null);
  return <Editor id="spending" className={own.anchor} title="Spending limits"
    description={`When a call would go over a limit, ${PHONE} doesn’t place it and tells the agent which limit stopped it. Auto-dial waits for a free line instead of stopping. Daily figures start again at midnight UTC.`}
    initial={initial} save={async draft => {
      const next = structuredClone(draft);
      for (const c of clients) {
        const was = initial.clients[c.clientId], now = draft.clients[c.clientId];
        if (JSON.stringify(was) === JSON.stringify(now)) continue;
        try {
          const result = await request<{ limits: ClientLimits }>(API, "POST", { action: "limits", clientId: c.clientId,
            liveCalls: now.liveCalls.trim() === "" ? null : number(now.liveCalls), dialsPerDay: number(now.dialsPerDay), budgetUsdPerDay: number(now.budgetUsdPerDay) });
          next.clients[c.clientId] = clientDraft(result.limits);
        } catch (failure) { throw underPrefix(failure, `clients.${c.clientId}`); }
      }
      if (draft.dailyBudget !== initial.dailyBudget) next.dailyBudget = (await put({ dailyBudget: draft.dailyBudget })).dailyBudget ?? draft.dailyBudget;
      if (draft.maxCallMinutes !== initial.maxCallMinutes) next.maxCallMinutes = String((await put({ maxCallMinutes: number(draft.maxCallMinutes) })).maxCallMinutes ?? draft.maxCallMinutes);
      if (cap && draft.usdPerDay !== initial.usdPerDay) next.usdPerDay = String((await request<{ providerCap: { usdPerDay: number } }>(API, "POST", { action: "provider-cap", usdPerDay: number(draft.usdPerDay) })).providerCap.usdPerDay);
      onSaved();
      return next;
    }}>{(draft, set) => <>
    {/* Off, Cape refuses no call for what today's calls cost; the amounts below stay saved for when it is on again. */}
    {data.settings.dailyBudget !== undefined && <Switch label="Daily budget" checked={draft.dailyBudget} onChange={e => set({ ...draft, dailyBudget: e.target.checked })} data-daily-budget
      description={draft.dailyBudget ? "On: a call that would go over a daily budget below is not placed."
        : `Off: no daily budget is applied, so ${PHONE} never stops a call for what today’s calls cost. Spending is still counted below, and the amounts are kept for when you turn it back on. Calls a day and calls at once still apply.`} />}
    {spend.length > 0 && <div className={own.spent} role="group" aria-label="Spent today">
      {spend.map(s => { const used = s.settled + s.committed + s.unsettledUnknown + s.held;
        return <Meter key={s.scopeKey} label={scopeName(s, clients.length)} value={Math.min(used, s.cap!)} max={Math.max(s.cap!, 0.01)}
          aria-valuetext={`${usd(used)} of ${usd(s.cap!)} used today`} />; })}
      <p className={styles.muted}>Spent or set aside today, against each daily budget. A call sets aside what it could cost at its longest until its bill arrives.</p>
    </div>}
    {clients.map(c => { const at = `clients.${c.clientId}`, d = draft.clients[c.clientId], change = (patch: Partial<ClientDraft>) => set({ ...draft, clients: { ...draft.clients, [c.clientId]: { ...d, ...patch } } });
      return <fieldset key={c.clientId} className={own.group}>
        <legend className={clients.length > 1 ? own.legend : "fx-sr-only"}>{clients.length > 1 ? c.name : "Your team’s calls"}</legend>
        <div className={styles.grid}>
          <Field name={`${at}.budgetUsdPerDay`} label="Daily budget (USD)" width="medium" hint="What calls out may cost in a day.">{props =>
            <input {...props} className="fx-input" inputMode="decimal" required disabled={!draft.dailyBudget} value={d.budgetUsdPerDay} onChange={e => change({ budgetUsdPerDay: e.target.value })} />}</Field>
          <Field name={`${at}.liveCalls`} label="Calls at once" width="medium" hint={`Leave empty for one per agent signed in (${c.agentsSignedIn} now).`}>{props =>
            <input {...props} className="fx-input" inputMode="numeric" placeholder="One per agent" value={d.liveCalls} onChange={e => change({ liveCalls: e.target.value })} />}</Field>
          <Field name={`${at}.dialsPerDay`} label="Calls a day" width="medium" hint="In any 24 hours.">{props =>
            <input {...props} className="fx-input" inputMode="numeric" required value={d.dialsPerDay} onChange={e => change({ dialsPerDay: e.target.value })} />}</Field>
        </div>
      </fieldset>; })}
    <div className={styles.grid}>
      <Field name="maxCallMinutes" label="Longest call (minutes)" width="medium"
        hint={`${length?.min ?? 5} to ${length?.max ?? 240}. The call ends there, and the agent is told five minutes before. A shorter limit fits more calls in a budget.`}>{props =>
        <input {...props} className="fx-input" inputMode="numeric" required value={draft.maxCallMinutes} onChange={e => set({ ...draft, maxCallMinutes: e.target.value })} />}</Field>
      {cap && <Field name="usdPerDay" label="All calls together, a day (USD)" width="medium"
        hint="Everything this server dials in a day, transfers to outside numbers included.">{props =>
        <input {...props} className="fx-input" inputMode="decimal" required disabled={!draft.dailyBudget} value={draft.usdPerDay} onChange={e => set({ ...draft, usdPerDay: e.target.value })} />}</Field>}
    </div>
    {draft.dailyBudget && shadowed.length > 0 && <Alert tone="warning">The limit for all calls together ({usd(account!.cap!)}) is lower than {shadowed.map(c => `${clients.length > 1 ? `${c.name}’s` : "the"} daily budget (${usd(c.budgetUsdPerDay)})`).join(" and ")}, so it is the one that stops calls first.</Alert>}
    {priced.length > 0 && <p className={styles.muted}>A {budget.longestCallMinutes}-minute call to a mobile sets aside up to {priced.map(e => `${usd(dailyCapFor(e.usd!))} in ${countryName(e.country)}`).join(", ")}.</p>}
    {budget.examples.some(e => e.usd === null) && <p className={styles.muted}>No price yet for {budget.examples.filter(e => e.usd === null).map(e => countryName(e.country)).join(", ")}. {PHONE} asks your provider within a minute.</p>}
  </>}</Editor>;
}

function SalesCalls({ data, onChange }: { data: CallingData; onChange: (next: OwnSales) => void }) {
  const w = data.salesWindow, home = data.settings.homeCountry ?? "ZA";
  const runs = weekRuns(w.weekly);
  return <SettingsSection id="sales" className={own.anchor} title="Sales calls"
    description={home === "ZA" ? `South African law (the Consumer Protection Act) says when a business may call someone to sell to them. ${PHONE} keeps to these hours by itself: they can’t be changed.`
      : `South African law sets these hours for sales calls to South African numbers. Your home country is ${inCountry(home)}, so your sales calls go there and these hours don’t apply to them. ${NO_LOCAL_SALES_HOURS}`}><div className={own.sales}>
      <ul className={own.rules} aria-label="Hours for sales calls">
        {runs.map(r => <li key={r.days}><b>{r.days}</b><span>{r.open.length ? r.open.map(o => `${o.open} to ${o.close}`).join(", ") : "No sales calls"}</span></li>)}
        <li><b>Public holidays</b><span>No sales calls</span></li>
        <li><b>Last {w.lastCallMinutes} minutes</b><span>No new sales call: {runs.filter(r => r.open.length).map(r => `${r.days} from ${minutesBefore(r.open.at(-1)!.close, w.lastCallMinutes)}`).join(", ")}</span></li>
      </ul>
    {w.nextYear && !w.nextYear.loaded && <Alert tone="warning">{w.nextYear.year}’s public holidays aren’t in {PHONE} yet, so sales calls stop on 1 January {w.nextYear.year} until an update adds them.</Alert>}
    {!w.holidays.length ? <Alert tone="warning">No public holidays are in {PHONE} for the next 12 months, so sales calls are paused until an update adds them.</Alert>
      : <details className={own.more}><summary>Public holidays in the next 12 months ({w.holidays.length})</summary>
        <ul className={own.holidays}>{w.holidays.map(h => <li key={`${h.date}-${h.name}`}><span className={own.holidayWhen}>{dateWords(h.observed || h.date)}</span>
          <span>{h.name}{h.observed && h.observed !== h.date && <small className={own.moved}>Falls on {dateWords(h.date)}, so it is kept on the Monday</small>}</span></li>)}</ul></details>}
    <p className={styles.explain}>A sales call also needs the person’s agreement, recorded on an earlier call. Agents record it during a call; you can read every answer under Customers and consent.</p>
    {data.ownSales.allowed && <OwnSales ownSales={data.ownSales} clients={data.clients} onChange={onChange} />}
  </div></SettingsSection>;
}

/** `CAPE_OWN_B2B_SALES=allowed` only. An "on" past its expiry can be switched on again. */
function OwnSales({ ownSales, clients, onChange }: { ownSales: OwnSales; clients: CallingData["clients"]; onChange: (next: OwnSales) => void }) {
  const [open, setOpen] = useState(false);
  const setting = ownSales.setting, on = setting?.state === "on", next = on ? "off" : "on";
  return <div className={own.ownSales} data-state={on ? "on" : "off"}>
    <div className={own.ownHead}>
      <div><h3 className={own.subhead}>Sales calls to other businesses</h3>
        <p className={styles.muted}>While this is on, {setting?.clientName && on ? setting.clientName : "the client you choose"} may make sales calls to other businesses without recorded agreement. The hours above and the do-not-call list still apply, and nobody who said no is called. Every change is kept in the Activity log with who made it and why.</p></div>
      <button type="button" className="fx-btn fx-btn-sm" onClick={() => setOpen(true)}>{on ? "Switch off" : "Switch on"}</button>
    </div>
    <p className={own.ownState}><Led tone={on ? "on" : "off"} /><b>{on ? "On" : setting?.state === "expired" ? "Ended" : "Off"}</b>
      <span>{!setting ? "Never switched on." : setting.state === "expired" ? `Ended ${setting.expiresAt ? when(setting.expiresAt) : ""}. Switched on by ${setting.setBy}, ${when(setting.setAt)}: “${setting.reason}”.`
        : `Switched ${setting.state} by ${setting.setBy}, ${when(setting.setAt)}: “${setting.reason}”.`}</span></p>
    <EditorDialog open={open} onClose={() => setOpen(false)} title={`Switch ${next} sales calls to other businesses`}
      description={next === "on" ? "Only the client you choose skips recorded agreement; every other client keeps it." : "Every sales call will need recorded agreement again."}
      submitLabel={`Switch ${next}`} savedLabel={null} initial={{ clientId: "", reason: "" }} save={async draft => {
        if (next === "on" && !draft.clientId) throw new ApiError(400, "invalid_request", [{ path: "clientId", message: "Choose the client this covers." }]);
        if (!draft.reason.trim()) throw new ApiError(400, "invalid_request", [{ path: "reason", message: `Say why you are switching it ${next}.` }]);
        try {
          const result = await request<{ setting: OwnSales["setting"]; changed: boolean }>(API, "POST", { action: "own-sales", state: next, reason: draft.reason.trim(), ...(next === "on" ? { clientId: draft.clientId } : {}) });
          onChange({ ...ownSales, setting: result.setting });
          toast(result.changed ? `Sales calls to other businesses switched ${next}` : `Sales calls to other businesses were already ${next}`, { tone: result.changed ? "success" : "info" });
        } catch (failure) {
          if (failure instanceof ApiError && failure.code === "not_allowed") throw new ApiError(400, "invalid_request", [{ path: "reason", message: "This server doesn’t allow it. Nothing was changed." }]);
          throw failure;
        }
        return draft;
      }}>{(draft, set) => <>
      {next === "on" && <Field name="clientId" label="Client this covers">{props =>
        <select {...props} className="fx-select" value={draft.clientId} onChange={e => set({ ...draft, clientId: e.target.value })}>
          <option value="" disabled>Choose a client</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field>}
      <Field name="reason" label={`Why you are switching it ${next}`} hint="Kept with the change and in the Activity log.">{props =>
        <input {...props} className="fx-input" required maxLength={300} autoComplete="off" value={draft.reason} onChange={e => set({ ...draft, reason: e.target.value })} />}</Field>
    </>}</EditorDialog>
  </div>;
}

/** Saved here, but Telnyx applies them only once Phone provider's Repair has put them there. */
function TelnyxLimits({ profile, onSaved }: { profile: NonNullable<CallingData["providerProfile"]>; onSaved: () => void }) {
  type Draft = { concurrentCalls: string; dailySpendLimitUsd: string; maxDestinationRate: string };
  const toDraft = (b: ProfileBounds): Draft => ({ concurrentCalls: String(b.concurrentCalls),
    dailySpendLimitUsd: String(b.dailySpendLimitUsd), maxDestinationRate: String(b.maxDestinationRate) });
  const { defaults: d, ranges: r } = profile;
  return <Editor title="Telnyx limits"
    description={<>Limits Telnyx applies by itself to every call {PHONE} places. After saving, open <Link href="/admin/provider">Phone provider</Link> and press Repair: Telnyx keeps the old limits until you do.</>}
    initial={toDraft(profile.bounds)} save={async draft => {
      const result = await request<{ providerProfile: { bounds: ProfileBounds } }>(API, "POST", { action: "provider-profile",
        countries: profile.bounds.countries, concurrentCalls: number(draft.concurrentCalls), dailySpendLimitUsd: number(draft.dailySpendLimitUsd), maxDestinationRate: number(draft.maxDestinationRate) });
      onSaved();
      return toDraft(result.providerProfile.bounds);
    }}>{(draft, set) => <div className={styles.grid}>
      <Field name="concurrentCalls" label="Calls at once" width="medium" hint={`${r.concurrentCalls.min} to ${r.concurrentCalls.max}. Unless you change it: ${d.concurrentCalls}.`}>{props =>
        <input {...props} className="fx-input" inputMode="numeric" required value={draft.concurrentCalls} onChange={e => set({ ...draft, concurrentCalls: e.target.value })} />}</Field>
      <Field name="dailySpendLimitUsd" label="Spend a day (USD)" width="medium" hint={`Telnyx stops new calls past this. Unless you change it: ${usd(d.dailySpendLimitUsd)}.`}>{props =>
        <input {...props} className="fx-input" inputMode="decimal" required value={draft.dailySpendLimitUsd} onChange={e => set({ ...draft, dailySpendLimitUsd: e.target.value })} />}</Field>
      <Field name="maxDestinationRate" label="Dearest price a minute (USD)" width="medium" hint={`Telnyx refuses a number that costs more. Unless you change it: ${perMinute(d.maxDestinationRate)}.`}>{props =>
        <input {...props} className="fx-input" inputMode="decimal" required value={draft.maxDestinationRate} onChange={e => set({ ...draft, maxDestinationRate: e.target.value })} />}</Field>
    </div>}</Editor>;
}

const said = (e: Entry) => e.kind === "existing-customer" ? { tone: "quiet" as const, words: "Existing customer" }
  : e.outcome === "given" ? { tone: "success" as const, words: "Agreed to sales calls" } : { tone: "danger" as const, words: "Said no to sales calls" };

function Ledger({ data, onAdded }: { data: CallingData; onAdded: (entry: Entry) => void }) {
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const choose = data.clients.length > 1;
  const q = query.trim().toLowerCase(), digits = q.replace(/\D/g, "");
  const rows = useMemo(() => !q ? data.consent : data.consent.filter(e => [e.reference, e.recordedBy, e.client, said(e).words].some(v => v?.toLowerCase().includes(q))
    || (digits.length > 0 && e.number.replace(/\D/g, "").includes(digits))), [data.consent, q, digits]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE)), shown = rows.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);
  const add = <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" onClick={() => setAdding(true)}>Add a customer</button>;
  return <SettingsSection title="Customers and consent" actions={add}
    description="What each person said about sales calls, recorded by agents during a call, and the existing customers you add here. Nothing is changed or deleted: a newer answer counts over an older one."><div className={styles.stack}>
    <p className={styles.explain}>Today a sales call needs agreement recorded on a call{data.ownSales.allowed ? ", or the business exception under Rules" : ""}. An existing customer can’t be called for sales yet: that needs a check against the national list of people who don’t want sales calls, which {PHONE} can’t do yet.</p>
    <Table embedded stack caption="Customers and consent" toolbar={data.consent.length > 0 && <ToolbarBand label="Search customers and consent">
      <div className="fx-toolbar-grow"><SearchInput aria-label="Search by number, reference or name" placeholder="Search by number, reference or name" value={query} onChange={e => { setQuery(e.target.value); setPage(1); }} /></div>
    </ToolbarBand>}>
      <THead><Tr><Th>Number</Th><Th>What they said</Th><Th>Reference</Th><Th>Recorded</Th></Tr></THead>
      <TBody>{!data.consent.length ? <TableEmpty columns={4} bare headingLevel={3} title="Nothing recorded yet."
          hint="When an agent records an answer on a call, or you add an existing customer, it appears here." action={<button type="button" className="fx-btn fx-btn-sm" onClick={() => setAdding(true)}>Add a customer</button>} />
        : !rows.length ? <TableEmpty columns={4} bare filtered headingLevel={3} title="Nothing matches your search." action={<button type="button" className="fx-btn fx-btn-sm" onClick={() => setQuery("")}>Clear search</button>} />
        : shown.map(entry => { const chip = said(entry); return <Tr key={entry.id}>
          <Td><IdentCell title={<span className={styles.mono}>{entry.number}</span>} titleText={entry.number} sub={choose ? entry.client : undefined} /></Td>
          <Td><Chip tone={chip.tone}>{chip.words}</Chip></Td>
          <Td>{entry.reference ?? <span className={styles.muted}>None</span>}</Td>
          <Td><span className={own.meta}>{entry.source === "on-call" && entry.interactionId
            ? <a href={`/calls/${encodeURIComponent(entry.interactionId)}`}>On a call{entry.offsetMs !== null ? `, at ${offset(entry.offsetMs)} into the recording` : ""}</a>
            : entry.source === "on-call" ? "On a call" : entry.source === "import" ? "From a call list" : "Added by a manager"}</span>
            <span className={own.meta}>{entry.recordedBy} · <time dateTime={entry.recordedAt}>{when(entry.recordedAt)}</time></span></Td>
        </Tr>; })}</TBody>
    </Table>
    {pages > 1 && <div className={styles.pager}>
      <button type="button" className="fx-btn fx-btn-sm" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>Previous</button>
      <span className={styles.muted}>Page {Math.min(page, pages)} of {pages} · {rows.length} records</span>
      <button type="button" className="fx-btn fx-btn-sm" disabled={page >= pages} onClick={() => setPage(p => p + 1)}>Next</button>
    </div>}
    <EditorDialog open={adding} onClose={() => setAdding(false)} title="Add an existing customer" description="Someone who already buys from you, with the reference that proves it."
      submitLabel="Add customer" savedLabel="Customer added." initial={{ number: "", reference: "", clientId: "" }} save={async draft => {
        const result = await request<{ entry: Entry }>(API, "POST", { action: "existing-customer", number: draft.number, reference: draft.reference.trim(), ...(choose ? { clientId: draft.clientId } : {}) });
        onAdded(result.entry);
        return draft;
      }}>{(draft, set) => <>
      <Field name="number" label="Phone number" hint={typedNumberHint(data.settings.homeCountry ?? "ZA")}>{props => <input {...props} className="fx-input" required type="tel" inputMode="tel" autoComplete="off" maxLength={40} value={draft.number} onChange={e => set({ ...draft, number: e.target.value })} />}</Field>
      <Field name="reference" label="Customer reference" hint="An account, invoice or contract number.">{props => <input {...props} className="fx-input" required maxLength={200} autoComplete="off" value={draft.reference} onChange={e => set({ ...draft, reference: e.target.value })} />}</Field>
      {choose && <Field name="clientId" label="Client">{props => <select {...props} className="fx-select" required value={draft.clientId} onChange={e => set({ ...draft, clientId: e.target.value })}>
        <option value="" disabled>Choose a client</option>{data.clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}</Field>}
    </>}</EditorDialog>
  </div></SettingsSection>;
}
