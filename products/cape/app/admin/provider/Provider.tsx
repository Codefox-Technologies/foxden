"use client";
import { Accordion } from "@/packages/brand/react/Navigation";
import { useCopyLine, type CopySource } from "../numbers/CopyLine";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import AdminPage from "../AdminPage";
import { Alert } from "@/packages/brand/react/Notice";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { Button, Card, Chip } from "@/packages/brand/react/controls";
import Linked from "../../components/Linked";
import { EmptyState } from "../../components/States";
import { Led, Readout } from "../Instruments";
import { ApiError, errorMessage, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { displayNumber as zaNumber, type Tone } from "../readiness";
import { providerRefusal } from "./refusals";
import styles from "./Provider.module.css";
import { clockTime, formatDateTime } from "@codefox/shared/format/index.ts";
import Link from "next/link";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { LocalTime } from "@/packages/brand/react/LocalTime";
import { Spinner } from "@/packages/brand/react/Spinner";
import { Icon } from "@/packages/brand/react/icons";
import type { SwitchStatus } from "@/app/api/admin/provider/switch/route";
import { countryName as destination, type OutboundStatusView } from "../calling/outbound-layers";
import { PHONE } from "@/lib/place-names";

/** The key goes to the server once and never comes back. */
type View = { driver: string; supported: boolean; source: "env" | "db" | "none"; editable: boolean; unreadable: boolean;
  account: { apiKeyHint: string | null; publicKey: string | null; accountSid: string | null; texmlAppId: string | null; connectionId: string | null;
    verifiedAt: string | null; updatedAt: string | null; updatedBy: string | null } | null;
  engine: { generation: number | null; boundGeneration: number | null; boundAt: string | null; pending: boolean };
  twilio?: { configured: boolean; accountSid: string | null; apiKeySid: string | null; joinApp: string | null; preflightApp: string | null;
    conferenceRegion: string | null; sdkEdge: string | null; baseUrl: string; region: string } | null };
type Balance = { amount: string; currency: string; availableCredit: string | null };
type AccountNumber = { country: string | null; id: string; e164: string; connectionId: string | null; connectionName: string | null; onApp: boolean; cape: { id: string; label: string } | null };
type Order = { id: string; e164: string; state: "pending" | "active" | "requirements_needed" | "failed"; detail: string | null; upfrontCost: string; monthlyCost: string; currency: string; createdAt: string };
type Offer = { e164: string; region: string | null; upfrontCost: string; monthlyCost: string; currency: string };
type Search = { country: string; orderable: true; numbers: Offer[] } | { country: string; orderable: false; requirements: { name: string; description: string | null }[]; portalUrl: string };

const displayNumber = (e164: string) => { const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164); return m ? `+1 ${m[1]} ${m[2]} ${m[3]}` : zaNumber(e164); };
const money = (amount: string, currency: string) => `${currency} ${Number(amount).toFixed(2)}`;
const countryName = (code: string) => { try { return new Intl.DisplayNames(undefined, { type: "region" }).of(code) ?? code; } catch { return code; } };
const SUGGESTED_COUNTRIES = ["US", "CA", "GB", "IE", "ZA", "AU", "DE", "FR", "NL", "ES"];
const shortKey = (key: string) => key.length > 18 ? `${key.slice(0, 8)}…${key.slice(-6)}` : key;
function refusal(error: unknown): string {
  return (error instanceof ApiError && providerRefusal(error.code, error.body)) || errorMessage(error);
}
function Band({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <Alert tone={({ on: "success", off: "plain", warn: "warning", danger: "danger" } as const)[tone]} live="off">{children}</Alert>;
}

const names = { twilio: "Twilio", telnyx: "Telnyx" };
type ProviderId = keyof typeof names;
const other = (id: ProviderId) => id === "twilio" ? "telnyx" : "twilio";
const switchUrl = "/api/admin/provider/switch";
const problems: Record<string, string> = {
  routing_unavailable: `${PHONE} couldn’t verify every number. Check the routes in Numbers before switching.`,
  call_in_progress: "A call is in progress. You can switch five minutes after the last call ends.",
  provider_changed: "The account or numbers changed. Review the updated lines before switching.",
  provider_pinned: "The phone provider is set on the server.",
  provider_not_ready: "Finish connecting the account and a number before switching.",
  provider_switching: `${PHONE} is already moving calls. Check the provider below.`,
  engine_unavailable: `${PHONE} can’t reach the call engine. Try again when it’s online.`,
};

type Preview = SwitchStatus & { forwarding: boolean; destinations: Record<string, import("@/lib/admin/number-routes").CallerDestination> };

function preview(view: Preview, to: ProviderId) {
  const number = (e164: string) => displayNumber(e164).replaceAll(" ", "\u00a0");
  const quiet = view.providers[view.selected].lines.map(line => {
    const d = view.destinations[line.id];
    const treatment = d?.kind === "forward" ? "Forwards to " + number(d.to.e164)
      : d?.kind === "message" ? "Plays “" + d.text + "”"
      : d?.kind === "quiet" ? "No answer"
      : d?.kind === "outage" && d.voicemail ? "Outage message and voicemail"
      : "What callers hear is unconfirmed";
    return number(line.e164) + " · " + treatment;
  });
  return names[to] + " will handle calls. Default caller ID " + number(view.providers[to].callerId!) + "."
    + (quiet.length ? "\n\nCalls to " + names[view.selected] + " numbers after the switch\n" + quiet.join("\n") : "");
}

export default function Provider() {
  const confirm = useConfirm();
  const [moving, setMoving] = useState<ProviderId | null>(null);
  const [done, setDone] = useState<ProviderId | null>(null);
  const [failure, setFailure] = useState("");
  const [details, setDetails] = useState<{ id: ProviderId; panel: "account" | "numbers" } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [accountApplied, setAccountApplied] = useState(false);
  const [fast, setFast] = useState(false);
  const resource = useResource<SwitchStatus>(switchUrl, fast || moving ? 800 : 10000);
  const view = resource.data;
  useEffect(() => {
    if (!view) return;
    setFast(view.pending || view.updating);
    if (view.updating && !view.previous && !moving) setUpdating(true);
    if (updating && !view.updating && !view.pending && view.online) {
      setUpdating(false);
      if (view.selected === "telnyx") { setDone("telnyx"); setAccountApplied(true); }
    }
    if (moving && view.selected === moving && !view.pending && view.online) {
      setDone(moving);
      setMoving(null);
    }
  }, [view, moving, updating]);
  useEffect(() => {
    if (details) document.getElementById("provider-details")?.scrollIntoView({ block: "start" });
  }, [details]);
  if (!view) return <AdminPage title="Phone provider"><Loading resource={resource} /></AdminPage>;
  const target = moving ?? (view.pending ? view.selected : null);
  const selected = view.selected;
  const stalled = !!view.since && Date.now() - Date.parse(view.since) > 30000;
  async function move(to: ProviderId, recover = false) {
    setPreviewing(true); setFailure("");
    try {
      const current = await request<Preview>(switchUrl + "?preview=1");
      if (!recover && (current.selected === to || current.pending || current.providers[to].missing)) {
        setFailure(problems.provider_changed); return;
      }
      const label = (recover ? "Return to " : "Switch to ") + names[to];
      const message = preview(current, to);
      if (!await confirm({ title: label + "?", message: message
        + (current.forwarding ? "\n\nForwards stay in place until you change them in Numbers." : "")
        + "\n\nAsk agents to go offline before the switch and go available again when it finishes.",
        confirmLabel: label, tone: "primary" })) return;
      setDone(null); setAccountApplied(false); setDetails(null); setMoving(to);
      await request(switchUrl, "POST", { to, revision: current.revision, recover });
    } catch (error) {
      setFailure(error instanceof ApiError && error.code === "recent_call" && typeof error.body.retryAt === "string"
        ? "A call just ended. You can switch at " + new Date(error.body.retryAt).toLocaleTimeString("en-GB") + "."
        : error instanceof ApiError && problems[error.code] || errorMessage(error));
      setMoving(null);
    } finally { setPreviewing(false); resource.refresh(); }
  }
  const toggle = (id: ProviderId, panel: "account" | "numbers") =>
    setDetails(details?.panel === panel && details.id === id ? null : { id, panel });
  return <AdminPage title="Phone provider" description={view.pinned ? `The phone provider is set on the server. An Owner can clear Cape voice driver under Server › Products › Cape › More settings in Admin, then restart ${PHONE}.`
    : "Choose which provider handles calls for your team."}>
    {resource.error ? <Alert tone="warning" action={<Button onClick={resource.refresh}>Try again</Button>}>{PHONE} can’t check the current provider. These details may be out of date.</Alert>
      : null}
    {failure && <Alert tone="warning" onDismiss={() => setFailure("")}>{failure}</Alert>}
    {target ? <Alert tone={stalled ? "warning" : "info"} icon={<Spinner />} title={view.pending && !view.previous ? "Applying the saved account…" : "Switching to " + names[target] + "…"}
        action={stalled && view.previous && !view.pinned && !view.providers[view.previous].missing && <Button disabled={previewing} onClick={() => move(view.previous!, true)}>Return to {names[view.previous]}</Button>}>
        {stalled ? `${PHONE} is still waiting for the line. Calls may not reach your team.` : `Calls may pause briefly while ${PHONE} connects your team. This page will update automatically.`}
      </Alert>
      : view.updating ? <Alert tone="info" icon={<Spinner />}>Account saved. {PHONE} will use it as soon as current calls finish.</Alert>
      : done === selected && view.online && !(selected === "telnyx" && view.mismatch) ? <Alert tone="success" onDismiss={() => setDone(null)} title={accountApplied ? "The saved Telnyx account is now in use." : "Calls now go through " + names[selected] + "."}>
        {view.providers[selected].callerId && <>Your default caller ID is {displayNumber(view.providers[selected].callerId!)}.</>}
        {!accountApplied && <> Agents can press Go available now. Anyone still shown as available should press Go offline first.</>}
      </Alert> : null}
    <div className={styles.providers}>
      {([selected, other(selected)] as const).map(id => {
        const account = view.providers[id], active = selected === id, live = active && view.online && !target && !(id === "telnyx" && view.mismatch);
        const needsLine = account.missing === "Connect a number";
        const latest = account.lines.map(l => view.lastIncoming[l.id]).filter(Boolean).sort().at(-1);
        return <Card key={id} className={styles.provider} data-live={live || undefined}
          title={<span className={styles.providerName}>{names[id]}</span>}
          subtitle={account.account ? "Account ending in " + account.account : "No account connected"}
          actions={target && view.pending && !view.previous && !active ? <Chip tone="neutral">On standby</Chip> : target ? <Chip tone={target === id ? "info" : "quiet"}>{target === id ? "Connecting" : "Disconnecting"}</Chip>
            : live ? <Chip tone="success" icon={<Icon name="activity" />}>Live</Chip>
            : active && !account.missing ? <Chip tone="warning">Offline</Chip>
            : account.missing ? <Chip tone="warning">Setup needed</Chip> : <Chip tone="neutral">On standby</Chip>}>
          <div className={styles.providerBody}>
            <div className={styles.lines}>
              {account.lines.map(line => <div key={line.id} className={styles.line}>
                <Icon name={live ? "phone-call" : "phone"} />
                <div><strong>{displayNumber(line.e164)}</strong><div>{line.label === names[id] + " " + line.e164 ? "New number" : line.label}</div></div>
                {live && account.callerId === line.e164 && <Chip size="sm" tone="quiet">Default caller ID</Chip>}
              </div>)}
              {account.missing ? <div>{active && !live ? "Selected for calls. " : ""}{account.missing}</div>
                : !active && !target && <div className={styles.receipt}>Account, calling apps and {account.lines.length === 1 ? "one number" : account.lines.length + " numbers"} set up in {PHONE}.</div>}
            </div>
            <div className={styles.receipt}><Icon name="phone-incoming" />
              {latest ? <span>Last incoming call <LocalTime at={latest} format="relative" /></span> : "No incoming calls yet"}
            </div>
            <div className={styles.actions}>
              {(!target || stalled) && <>
                {!target && !active && !view.pinned && !account.missing &&
                  <Button variant="primary" leading={<Icon name="arrow-right-left" />} disabled={!!resource.error || previewing}
                    onClick={() => move(id)}>{previewing ? "Checking routes…" : "Switch to " + names[id]}</Button>}
                <Button variant={account.missing && !needsLine ? "primary" : "secondary"} aria-expanded={details?.id === id && details.panel === "account"}
                  onClick={() => toggle(id, "account")}>{id === "telnyx" && view.mismatch ? "Update account key" : account.missing && !needsLine ? "Set up " + names[id] : "Account & checks"}</Button>
                {((active && !account.missing) || needsLine) && <Button variant={needsLine ? "primary" : "secondary"} aria-expanded={details?.id === id && details.panel === "numbers"}
                  onClick={() => toggle(id, "numbers")}>{needsLine ? "Connect a number" : "Add a number"}</Button>}
              </>}
            </div>
          </div>
        </Card>;
      })}
    </div>
    {(!target || stalled) && !resource.error && <>
      {details && <div id="provider-details" className={styles.details}>
        <div className={styles.actions}><strong>{names[details.id]} {details.panel === "numbers" ? "numbers" : "account"}</strong>
          <Button onClick={() => setDetails(null)}>Close</Button></div>
        {details.id !== selected && <Alert tone="info">Preparing {names[details.id]} leaves {names[selected]} selected. Numbers connected here won’t ring in {PHONE} until you switch.</Alert>}
        <ProviderDetails key={details.id + details.panel} {...details} live={details.id === selected} mismatch={view.mismatch} changed={resource.refresh}
          addNumber={() => toggle(details.id, "numbers")}
          attached={() => { resource.refresh(); setDetails(null); }} />
      </div>}
      {!target && <CallChecks key={selected} view={view} />}
    </>}
  </AdminPage>;
}

function CallChecks({ view }: { view: SwitchStatus }) {
  const outbound = useResource<{ status: OutboundStatusView }>("/api/admin/calling/status", 60000);
  const status = outbound.data?.status;
  const blocked = status?.provider?.blocked.map(destination).join(", ");
  const id = view.selected;
  const line = view.providers[id].callerId;
  const [watch, setWatch] = useState(false);
  const [started, setStarted] = useState<string | undefined>();
  const latest = view.lastIncoming[view.providers[id].lines.find(l => l.e164 === line)?.id ?? ""];
  const arrived = watch && latest && latest !== started;
  return <SettingsSection title="Call checks">
    <div className={styles.checkRow}>
      <Icon name="phone-incoming" />
      <div><strong>Incoming calls</strong><div>{view.mismatch && id === "telnyx" ? "Telnyx calls were refused. Update the account key above."
        : !view.online ? `${PHONE} isn’t taking calls right now.`
        : arrived ? <>A call reached {PHONE} <LocalTime at={latest} format="relative" />.</>
        : watch ? "Call " + displayNumber(line!) + " from another phone. The call will show up here."
        : line ? names[id] + " is connected. Test a line from another phone." : "Connect a number to receive calls."}</div></div>
      {view.online && !(id === "telnyx" && view.mismatch) && line && <Button onClick={() => { setWatch(!watch); setStarted(latest); }}
        leading={watch && !arrived ? <Spinner size="sm" /> : undefined}>{watch ? arrived ? "Done" : "Stop waiting" : "Test a call"}</Button>}
    </div>
    <div className={styles.checkRow}>
      <Icon name="phone-outgoing" />
      <div><strong>Outgoing calls</strong><div>{outbound.error ? `${PHONE} couldn’t check calling rules.`
        : !status ? "Checking calling rules…" : status.ready ? "Calling rules allow outbound calls."
        : status.server.on === false ? "Calling out is off on this server."
        : blocked ? names[id] + " blocks calls to " + blocked + "." : "Check the calling rules before your team calls out."}</div></div>
      <Button asChild><Link href="/admin/calling#can-call">Calling rules</Link></Button>
    </div>
  </SettingsSection>;
}

function ProviderDetails({ id, panel, live, mismatch, changed, attached, addNumber }: {
  id: ProviderId; panel: "account" | "numbers"; live: boolean; mismatch: boolean; addNumber: () => void; changed: () => void; attached: () => void;
}) {
  const resource = useResource<{ provider: View }>("/api/admin/provider?prepare=" + id);
  const [balance, setBalance] = useState<Balance | null>(null);
  const [numbersRound, setNumbersRound] = useState(0);
  const view = resource.data?.provider;
  if (!view) return <Loading resource={resource} />;
  const ready = view.supported && view.account?.texmlAppId && view.account.connectionId && !view.unreadable;
  if (panel === "numbers") return view.supported ? ready ? <>
    {balance?.amount && <Readout value={money(balance.amount, balance.currency)} label="Telnyx balance" />}
    <Live onBalance={setBalance} attached={attached} live={live} />
  </> : <Band tone="warn">Finish connecting your Telnyx account first.</Band>
    : view.twilio?.configured ? <><TwilioNumbers key={numbersRound} attached={attached} />{live && <TwilioFallback onApplied={() => setNumbersRound(n => n + 1)} />}</>
    : <Band tone="warn">Connect your Twilio account on the server first.</Band>;
  return !view.supported ? <>
      <TwilioAccount twilio={view.twilio ?? null} />
      {view.twilio?.configured && <div><Button onClick={addNumber}>Choose a Twilio number</Button></div>}
      {view.twilio?.configured && <HealthSection url="/api/admin/provider/twilio/health?prepare=twilio" provider="Twilio" />}
    </> : <>
      {view.unreadable && <Band tone="danger">{PHONE} can’t read the saved key. Enter the key again below.</Band>}
      {view.source === "env" ? <EnvAccount view={view} /> : <Connect view={view} mismatch={mismatch} onSaved={next => { resource.setData({ provider: next }); changed(); }} />}
      {ready && !mismatch && <div><Button onClick={addNumber} variant="primary">Choose a Telnyx number</Button></div>}
      {!mismatch && (view.source === "env" || (view.source === "db" && !view.unreadable)) && <Checklist onChanged={() => { resource.refresh(); changed(); }} />}
    </>;
}

function EnvAccount({ view }: { view: View }) {
  const a = view.account;
  return <SettingsSection title="Your Telnyx account" description="This account is managed on the server.">
    <dl className={styles.facts}>
      <div><dt>API key</dt><dd className={styles.mono}>{a?.apiKeyHint ? `••••${a.apiKeyHint}` : "Not set"}</dd></div>
      <div><dt>Account ID</dt><dd className={styles.mono}>{a?.accountSid ?? "Not set"}</dd></div>
      <div><dt>Public key</dt><dd className={styles.mono}>{a?.publicKey ? shortKey(a.publicKey) : "Not set"}</dd></div>
      <div><dt>App {PHONE} answers on (TeXML app)</dt><dd className={styles.mono}>{a?.texmlAppId ?? "Not set"}</dd></div>
      <div><dt>Connection your team uses</dt><dd className={styles.mono}>{a?.connectionId ?? "Not set"}</dd></div>
    </dl>
  </SettingsSection>;
}

function Connect({ view, onSaved, mismatch }: { view: View; mismatch: boolean; onSaved: (next: View) => void }) {
  const saved = view.account;
  const [apiKey, setApiKey] = useState("");
  const [publicKey, setPublicKey] = useState(saved?.publicKey ?? "");
  const [accountSid, setAccountSid] = useState("");
  const [manual, setManual] = useState(false);
  const [state, setState] = useState<{ busy?: boolean; error?: string; field?: string }>({});
  const [editing, setEditing] = useState(!saved || view.unreadable || mismatch);
  const keep = !!saved && !mismatch && !view.unreadable && !apiKey;
  async function save(event: FormEvent) {
    event.preventDefault();
    setState({ busy: true });
    try {
      const { provider } = await request<{ provider: View }>("/api/admin/provider?prepare=telnyx", "PUT", {
        ...(apiKey ? { apiKey } : {}), publicKey, ...(manual ? { accountSid } : {}),
      });
      setApiKey(""); setManual(false); setAccountSid(""); setEditing(false); onSaved(provider); setState({});
      toast("Telnyx account verified and saved", { tone: "success" });
    } catch (failure) {
      const field = failure instanceof ApiError && typeof failure.body.field === "string" ? failure.body.field : undefined;
      if (field === "accountSid") setManual(true);
      setState({ error: refusal(failure), field });
    }
  }
  const invalid = (name: string) => state.field === name || undefined;
  return <SettingsSection aria-labelledby="provider-connect" title={<><span id="provider-connect">{saved && !editing ? "Your Telnyx account" : "Connect your Telnyx account"}</span></>} description={saved && !editing ? "Saved and checked with Telnyx." : `Use the organisation owner’s keys from Telnyx Mission Control. ${PHONE} checks the account and finds the calling apps for this server.`}>
    {saved && !mismatch && !view.unreadable && <dl className={styles.facts}>
      <div><dt>API key</dt><dd className={styles.mono}>••••{saved.apiKeyHint}</dd></div>
      <div><dt>Account ID</dt><dd className={styles.mono}>{saved.accountSid}</dd></div>
      <div><dt>App {PHONE} answers on</dt><dd className={styles.mono}>{saved.texmlAppId ?? "Not chosen"}</dd></div>
      <div><dt>Connection your team uses</dt><dd className={styles.mono}>{saved.connectionId ?? "Not chosen"}</dd></div>
      <div><dt>Checked</dt><dd>{saved.verifiedAt ? formatDateTime(saved.verifiedAt, { zone: true }) : "Not yet"}{saved.updatedBy ? ` · by ${saved.updatedBy}` : ""}</dd></div>
    </dl>}
    {!editing ? <div className={styles.row}><button className="fx-btn" onClick={() => { setEditing(true); setState({}); }}>Change account</button></div> : <>
    <form className={styles.connect} aria-label="Telnyx credentials" onSubmit={save}>
      <ol className={styles.where}>
        <li><label htmlFor="provider-key">API key</label>
          <input id="provider-key" className="fx-input" type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={e => setApiKey(e.target.value)}
            placeholder={keep ? `Saved key ••••${saved!.apiKeyHint} (leave empty to keep it)` : "KEY…"} required={!keep} aria-invalid={invalid("apiKey")} aria-describedby="provider-key-where" />
          <span id="provider-key-where" className={styles.whereText}>Open Account settings › Keys &amp; credentials › API keys. Telnyx shows a new key only once.</span></li>
        <li><label htmlFor="provider-public">Public key</label>
          <input id="provider-public" className={`fx-input ${styles.monoInput}`} autoComplete="off" spellCheck={false} value={publicKey} onChange={e => setPublicKey(e.target.value)} required
            aria-invalid={invalid("publicKey")} aria-describedby="provider-public-where" />
          <span id="provider-public-where" className={styles.whereText}>Same page, the Public key tab. {PHONE} uses it to check that messages about your calls really come from Telnyx.</span></li>
        {manual && <li><label htmlFor="provider-account">Account ID</label>
          <input id="provider-account" className={`fx-input ${styles.monoInput}`} autoComplete="off" spellCheck={false} value={accountSid} onChange={e => setAccountSid(e.target.value)} required
            aria-invalid={invalid("accountSid")} aria-describedby="provider-account-where" />
          <span id="provider-account-where" className={styles.whereText}>Telnyx didn’t return a usable ID. Enter the owner’s account ID from Mission Control.</span></li>}
      </ol>
      {state.error && <p className={styles.problem} role="alert">{state.error}</p>}
      <div className={styles.row}>
        <Button type="submit" variant="primary" disabled={state.busy}>{state.busy ? "Checking and saving…" : "Verify and save"}</Button>
        {saved && !mismatch && !view.unreadable && <Button type="button" disabled={state.busy} onClick={() => {
          setEditing(false); setApiKey(""); setPublicKey(saved.publicKey ?? ""); setManual(false); setState({});
        }}>Cancel</Button>}
      </div>
    </form>
    </>}
  </SettingsSection>;
}

function Live({ onBalance, attached, live }: { onBalance: (b: Balance) => void; attached: () => void; live: boolean }) {
  const inventory = useResource<{ balance: Balance }>("/api/admin/provider/inventory?prepare=telnyx");
  const numbers = useResource<{ appId: string; sources?: CopySource[]; numbers: AccountNumber[]; clients: { id: string; name: string }[]; orders: Order[] }>("/api/admin/provider/numbers?prepare=telnyx");
  useEffect(() => { if (inventory.data) onBalance(inventory.data.balance); }, [inventory.data, onBalance]);
  return <>
    <Numbers resource={numbers} attached={attached} />
    {live && numbers.data && <Buy clients={numbers.data.clients} onOrdered={numbers.refresh} />}
    {live && numbers.data && <Orders initial={numbers.data.orders} />}
  </>;
}

function ClientSelect({ clients, value, onChange, id }: { clients: { id: string; name: string }[]; value: string; onChange: (id: string) => void; id: string }) {
  if (clients.length < 2) return null;
  return <div className={styles.inline}><label htmlFor={id}>For which line</label><select id={id} className="fx-select" value={value} onChange={e => onChange(e.target.value)}>
    <option value="">Choose…</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>;
}

function Numbers({ resource, attached }: { attached: () => void; resource: ReturnType<typeof useResource<{ appId: string; sources?: CopySource[]; numbers: AccountNumber[]; clients: { id: string; name: string }[]; orders: Order[] }>> }) {
  const [moving, setMoving] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [client, setClient] = useState("");
  const data = resource.data;
  const copy = useCopyLine(data, client);
  async function attach(n: AccountNumber, move: boolean) {
    setBusy(n.id);
    try {
      const r = await request<{ status: "attached" | "already" }>("/api/admin/provider/numbers/attach?prepare=telnyx", "POST", { phoneNumberId: n.id, copyFromId: copy.source(n)?.id, ...(move ? { move: true } : {}), ...(client ? { clientId: client } : {}) });
      setMoving(null);
      if (copy.source(n)) toast(`${displayNumber(n.e164)} connected with settings from ${copy.source(n)?.label}`, { tone: "success" });
      else if (r.status === "already") toast(`${displayNumber(n.e164)} checked`, { description: `Already connected to ${PHONE}. Nothing changed.` });
      else toast(`${displayNumber(n.e164)} connected to ${PHONE}`, { tone: "success", description: "Telnyx confirmed it. Name it under Numbers." });
      attached();
    } catch (failure) { toastFailure(`${displayNumber(n.e164)} wasn’t connected`, failure, refusal); }
    finally { setBusy(null); }
  }
  const onApp = data?.numbers.filter(n => n.onApp).length ?? 0;
  return <SettingsSection aria-labelledby="provider-numbers" title={<span id="provider-numbers">Numbers on your account</span>} description={<>Only the live provider rings in {PHONE}. Connecting changes only that number, and {PHONE} checks with Telnyx that it took. Choose an existing line to copy its settings or start fresh.</>}
      actions={data && <span className={styles.count}><b>{onApp}</b> of {data.numbers.length} connected</span>}>
    {!data ? <Loading resource={resource} shape="inline" /> : <>
      <ClientSelect clients={data.clients} value={client} onChange={setClient} id="attach-client" />
      {!data.numbers.length ? <EmptyState bare headingLevel={3} title="No numbers on your account yet." hint="Buy one below, under Buy a number." />
        : <ul className={styles.numbers}>{data.numbers.map(n => <li key={n.id} className={styles.number} data-on={n.onApp || undefined}>
        <Led tone={n.onApp ? "on" : "off"} />
        <div className={styles.numberText}><strong className={styles.e164}>{displayNumber(n.e164)}</strong>
          <span>{n.onApp && n.cape ? `Connected to ${PHONE}` : n.onApp ? "Ready to connect" : n.connectionId ? `Answers at ${n.connectionName || "another connection"}` : "Not answering anywhere yet"}{n.cape ? ` · ${n.cape.label}` : ""}</span>
          {copy.field(n)}
          {moving === n.id && <span className={styles.moveAsk}>{displayNumber(n.e164)} answers at {n.connectionName || "another connection"}. Once it moves, calls to it stop going there.</span>}</div>
        <div className={styles.numberActions}>
          {n.onApp && n.cape ? <button className="fx-btn fx-btn-sm" disabled={busy === n.id} onClick={() => attach(n, false)}>{busy === n.id ? "Checking…" : "Check again"}</button>
            : !n.connectionId || n.onApp ? <button className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy === n.id} onClick={() => attach(n, false)}>{busy === n.id ? "Connecting…" : `Connect to ${PHONE}`}</button>
            : moving === n.id ? <><button className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy === n.id} onClick={() => attach(n, true)}>{busy === n.id ? "Moving…" : "Yes, move it"}</button>
              <button className="fx-btn fx-btn-sm" onClick={() => setMoving(null)}>Keep it there</button></>
            : <button className="fx-btn fx-btn-sm" onClick={() => setMoving(n.id)}>Move to {PHONE}</button>}
        </div>
      </li>)}</ul>}
    </>}
  </SettingsSection>;
}

function TwilioAccount({ twilio }: { twilio: View["twilio"] }) {
  if (twilio && !twilio.configured) return <SettingsSection title="Connect your Twilio account"
    description="Ask whoever runs your server to add your Twilio account, API key and two TwiML apps. Use POST for these addresses.">
    <dl className={styles.facts}>
      <div><dt>Calling app</dt><dd>{twilio.baseUrl}/api/voice/twilio/agent-join</dd></div>
      <div><dt>Status callback</dt><dd>{twilio.baseUrl}/api/voice/twilio/call-status</dd></div>
      <div><dt>Headset check</dt><dd>{twilio.baseUrl}/api/voice/twilio/preflight</dd></div>
    </dl>
  </SettingsSection>;
  const not = (words: string) => <span className={styles.note}>{words}</span>;
  return <>
    <SettingsSection title="Your Twilio account" description="This account is managed on the server.">
      {twilio && <dl className={styles.facts}>
        <div><dt>Account (Account SID)</dt><dd className={styles.mono}>{twilio.accountSid}</dd></div>
        <div><dt>Key {PHONE} uses</dt><dd className={styles.mono}>{twilio.apiKeySid}</dd></div>
      </dl>}
    </SettingsSection>
    {twilio && <SettingsSection aria-labelledby="provider-twilio-apps" title={<span id="provider-twilio-apps">The two apps on Twilio</span>} description="One app lets your team answer in the browser; the other runs the headset check before anyone can go available.">
      <dl className={styles.facts}>
        <div><dt>App your team answers with</dt><dd className={twilio.joinApp ? styles.mono : undefined}>{twilio.joinApp ?? not("Not set: your team can’t answer calls")}</dd></div>
        <div><dt>Headset check app</dt><dd className={twilio.preflightApp ? styles.mono : undefined}>{twilio.preflightApp ?? not("Not set: nobody can go available")}</dd></div>
      </dl>
    </SettingsSection>}
    {twilio && <SettingsSection aria-labelledby="provider-twilio-region" title={<span id="provider-twilio-region">Where calls are connected</span>} description="Twilio’s data centres your account and calls use. The defaults suit most centres.">
      <dl className={styles.facts}>
        <div><dt>Account region</dt><dd className={styles.mono}>{twilio.region}{twilio.region === "us1" ? <span className={styles.note}> (default)</span> : null}</dd></div>
        <div><dt>Where calls are joined</dt><dd className={twilio.conferenceRegion ? styles.mono : undefined}>{twilio.conferenceRegion ?? not("Twilio chooses")}</dd></div>
        <div><dt>Where your team connects</dt><dd className={twilio.sdkEdge ? styles.mono : undefined}>{twilio.sdkEdge ?? not("The nearest one")}</dd></div>
      </dl>
    </SettingsSection>}
  </>;
}

type TwilioNumber = { country: string | null; sid: string; e164: string; friendlyName: string | null; voiceUrl: string | null; voiceApplicationSid: string | null; trunkSid: string | null;
  target: "cape" | "free" | "elsewhere"; complete?: boolean; fallback: { url: string | null; bin: boolean }; cape: { id: string; label: string } | null };
const whereTwilio = (n: TwilioNumber) => n.voiceApplicationSid ? `a TwiML App (${n.voiceApplicationSid})` : n.trunkSid ? `a SIP trunk (${n.trunkSid})` : n.voiceUrl ?? "another address";

function TwilioNumbers({ attached }: { attached: () => void }) {
  const resource = useResource<{ voiceUrl: string; sources?: CopySource[]; numbers: TwilioNumber[]; clients: { id: string; name: string }[] }>("/api/admin/provider/twilio/numbers?prepare=twilio");
  const [moving, setMoving] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [client, setClient] = useState("");
  const data = resource.data;
  const copy = useCopyLine(data, client);
  async function attach(n: TwilioNumber, move: boolean) {
    setBusy(n.sid);
    try {
      const r = await request<{ status: "attached" | "already"; fallback: { bin: boolean } }>("/api/admin/provider/twilio/numbers/attach?prepare=twilio", "POST",
        { sid: n.sid, copyFromId: copy.source(n)?.id, ...(move ? { move: true } : {}), ...(client ? { clientId: client } : {}) });
      setMoving(null);
      // A missing voice fallback is something still to do, so that answer is info, not success.
      if (copy.source(n)) toast(`${displayNumber(n.e164)} connected with settings from ${copy.source(n)?.label}`, { tone: "success" });
      else toast(r.status === "already" ? `${displayNumber(n.e164)} checked` : `${displayNumber(n.e164)} connected to ${PHONE}`, { tone: r.status === "already" || !r.fallback.bin ? "info" : "success",
        description: `${r.status === "already" ? `Already connected to ${PHONE}. Nothing changed.` : "Twilio confirmed it. Name it under Numbers."}${r.fallback.bin ? "" : " Set up the outage message below too."}` });
      attached();
    } catch (failure) { toastFailure(`${displayNumber(n.e164)} wasn’t connected`, failure, refusal); }
    finally { setBusy(null); }
  }
  const onCape = data?.numbers.filter(n => n.target === "cape").length ?? 0;
  return <SettingsSection aria-labelledby="provider-twilio-numbers" title={<span id="provider-twilio-numbers">Numbers on your account</span>} description={<>Only the live provider rings in {PHONE}. Connecting sets where that number sends its calls, and the outage message once it is set up, and {PHONE} checks with Twilio that it took. Choose an existing line to copy its settings or start fresh.</>}
      actions={data && <span className={styles.count}><b>{onCape}</b> of {data.numbers.length} connected</span>}>
    {!data ? <Loading resource={resource} shape="inline" message={resource.error instanceof ApiError ? refusal(resource.error) : undefined} /> : <>
      <ClientSelect clients={data.clients} value={client} onChange={setClient} id="twilio-attach-client" />
      {!data.numbers.length ? <EmptyState bare headingLevel={3} title="No numbers on your Twilio account yet." hint="Buy one in the Twilio Console (Phone Numbers › Buy a number), then reload this page." />
        : <ul className={styles.numbers}>{data.numbers.map(n => <li key={n.sid} className={styles.number} data-on={n.target === "cape" || undefined}>
        <Led tone={n.target === "cape" ? n.complete === false ? "warn" : "on" : "off"} />
        <div className={styles.numberText}><strong className={styles.e164}>{displayNumber(n.e164)}</strong>
          <span>{n.target === "cape" ? n.cape ? `Connected to ${PHONE}` : "Ready to connect" : n.target === "free" ? "Not answering anywhere yet" : `Answers at ${whereTwilio(n)}`}{n.friendlyName && n.friendlyName !== n.e164 ? ` · ${n.friendlyName}` : ""}{n.cape ? ` · ${n.cape.label}` : ""}</span>
          {n.target === "cape" && n.complete === false && <span>Half connected: {PHONE} hears about hang-ups a minute late. Check again fixes it.</span>}
          <span>{n.fallback.bin ? "Outage message: set" : n.fallback.url ? `If ${PHONE} is down: ${n.fallback.url}` : "No outage message"}</span>
          {copy.field(n)}
          {moving === n.sid && <span className={styles.moveAsk}>{displayNumber(n.e164)} answers at {whereTwilio(n)}. Calls to it stop going there once it moves.</span>}</div>
        <div className={styles.numberActions}>
          {n.target === "cape" && n.cape ? <button className="fx-btn fx-btn-sm" disabled={busy === n.sid} onClick={() => attach(n, false)}>{busy === n.sid ? "Checking…" : "Check again"}</button>
            : n.target === "free" || n.target === "cape" ? <button className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy === n.sid} onClick={() => attach(n, false)}>{busy === n.sid ? "Connecting…" : `Connect to ${PHONE}`}</button>
            : moving === n.sid ? <><button className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy === n.sid} onClick={() => attach(n, true)}>{busy === n.sid ? "Moving…" : "Yes, move it"}</button>
              <button className="fx-btn fx-btn-sm" onClick={() => setMoving(null)}>Keep it there</button></>
            : <button className="fx-btn fx-btn-sm" onClick={() => setMoving(n.sid)}>Move to {PHONE}</button>}
        </div>
      </li>)}</ul>}
    </>}
  </SettingsSection>;
}

type FallbackDocs = { url: string | null; hangupBin: string; fallbackBin: string | null };
type FallbackApplied = { e164: string; status: "attached" | "already" | "not_pointed_here" | "not_applied"; readsBack?: string };

/**
 * Twilio has no API that makes a TwiML Bin, and the Bins must live at Twilio, outside this server, so the admin pastes them
 * in Twilio's console: Bin 1 (hang up), its URL back here, Bin 2 built for it, its URL back here.
 */
function TwilioFallback({ onApplied }: { onApplied: () => void }) {
  const resource = useResource<FallbackDocs>("/api/admin/provider/twilio/fallback");
  const [editing, setEditing] = useState(false);
  const [hangupUrl, setHangupUrl] = useState("");
  const [fallbackBin, setFallbackBin] = useState<string | null>(null);
  const [binUrl, setBinUrl] = useState("");
  const [state, setState] = useState<{ busy?: boolean; error?: string; field?: "hangupBinUrl" | "url" }>({});
  const [applied, setApplied] = useState<FallbackApplied[] | null>(null);
  const data = resource.data;
  const fail = (failure: unknown, fallbackField: "hangupBinUrl" | "url") => {
    const field = failure instanceof ApiError && (failure.body.field === "hangupBinUrl" || failure.body.field === "url") ? failure.body.field as "hangupBinUrl" | "url" : undefined;
    setState(field || failure instanceof ApiError ? { error: refusal(failure), field: field ?? fallbackField } : {});
    toastFailure("Outage message not set up", failure, refusal);
  };
  async function buildBin2(event: FormEvent) {
    event.preventDefault(); setState({ busy: true });
    try {
      const r = await request<FallbackDocs>(`/api/admin/provider/twilio/fallback?hangupBinUrl=${encodeURIComponent(hangupUrl.trim())}`, "GET");
      setFallbackBin(r.fallbackBin); setState({});
    } catch (failure) { fail(failure, "hangupBinUrl"); }
  }
  async function save(event: FormEvent) {
    event.preventDefault(); setState({ busy: true });
    try {
      const r = await request<{ url: string; numbers: FallbackApplied[] }>("/api/admin/provider/twilio/fallback", "PUT", { url: binUrl.trim(), hangupBinUrl: hangupUrl.trim() });
      resource.setData({ ...(data ?? { hangupBin: "", fallbackBin: null }), url: r.url });
      setApplied(r.numbers); setEditing(false); setFallbackBin(null); setHangupUrl(""); setBinUrl(""); setState({});
      const missed = r.numbers.filter(n => n.status !== "attached" && n.status !== "already").length;
      toast("Outage message saved", { tone: missed ? "info" : "success",
        description: r.numbers.length ? `Set on ${r.numbers.length - missed} of ${r.numbers.length} ${r.numbers.length === 1 ? "number" : "numbers"}, confirmed by Twilio.` : "Numbers you connect get it too." });
      onApplied();
    } catch (failure) { fail(failure, "url"); }
  }
  const invalid = (name: "hangupBinUrl" | "url") => state.field === name || undefined;
  const words: Record<FallbackApplied["status"], string> = { attached: "Set", already: "Already set", not_pointed_here: `Not connected to ${PHONE}, so not changed`, not_applied: "Twilio accepted it but shows something else" };
  return <SettingsSection aria-labelledby="provider-twilio-fallback" title={<span id="provider-twilio-fallback">Outage message</span>}
    description={`What callers hear if ${PHONE} is down: a short apology, then they can leave a voicemail, which ${PHONE} picks up once it is back. It is kept on Twilio in two small files (TwiML Bins), so it works while this server is off.`}>
    {!data ? <Loading resource={resource} shape="inline" message={resource.error instanceof ApiError ? refusal(resource.error) : undefined} /> : <>
      {data.url && <dl className={styles.facts}><div><dt>Outage message address</dt><dd className={styles.mono}>{data.url}</dd></div></dl>}
      {applied && applied.length > 0 && <ul className={styles.checks}>{applied.map(n => <li key={n.e164}>
        <Led tone={n.status === "attached" || n.status === "already" ? "on" : "warn"} /><span>{displayNumber(n.e164)}</span>
        <b>{words[n.status]}{n.readsBack ? `: ${n.readsBack}` : ""}</b></li>)}</ul>}
      {!editing ? <div className={styles.row}><button className={`fx-btn ${data.url ? "" : "fx-btn-primary"}`} onClick={() => { setEditing(true); setApplied(null); setState({}); }}>
        {data.url ? "Set it up again" : "Set up the outage message"}</button></div> : <ol className={styles.where}>
        <li><div>In the Twilio Console, open TwiML Bins and create one. Paste this into it, then save:
          <CodeBlock code={data.hangupBin} language="XML" label="Bin 1: hang up" wrap /></div></li>
        <li><form className={styles.connect} aria-label="Bin 1 URL" onSubmit={buildBin2}>
          <label htmlFor="fallback-hangup">Bin 1 URL</label>
          <input id="fallback-hangup" className={`fx-input ${styles.monoInput}`} autoComplete="off" spellCheck={false} value={hangupUrl} required
            onChange={e => { setHangupUrl(e.target.value); setFallbackBin(null); }} placeholder="https://handler.twilio.com/twiml/EH…" aria-invalid={invalid("hangupBinUrl")} aria-describedby="fallback-hangup-where" />
          <span id="fallback-hangup-where" className={styles.whereText}>Copy it from the Bin’s page once it is saved.</span>
          {state.field === "hangupBinUrl" && <p className={styles.problem} role="alert">{state.error}</p>}
          <div className={styles.row}><button className={`fx-btn ${fallbackBin ? "" : "fx-btn-primary"}`} disabled={state.busy}>Next</button></div>
        </form></li>
        {fallbackBin && <>
          <li><div>Create a second Bin, paste this into it, then save:
            <CodeBlock code={fallbackBin} language="XML" label="Bin 2: the message" wrap /></div></li>
          <li><form className={styles.connect} aria-label="Bin 2 URL" onSubmit={save}>
            <label htmlFor="fallback-bin">Bin 2 URL</label>
            <input id="fallback-bin" className={`fx-input ${styles.monoInput}`} autoComplete="off" spellCheck={false} value={binUrl} required
              onChange={e => setBinUrl(e.target.value)} placeholder="https://handler.twilio.com/twiml/EH…" aria-invalid={invalid("url")} aria-describedby="fallback-bin-where" />
            <span id="fallback-bin-where" className={styles.whereText}>{PHONE} saves it and sets it on every number connected to {PHONE}.</span>
            {state.field === "url" && <p className={styles.problem} role="alert">{state.error}</p>}
            <div className={styles.row}><button className="fx-btn fx-btn-primary" disabled={state.busy}>{state.busy ? "Saving…" : "Save and set on every number"}</button>
              <button type="button" className="fx-btn" onClick={() => { setEditing(false); setState({}); }}>Cancel</button></div>
          </form></li>
        </>}
      </ol>}
    </>}
  </SettingsSection>;
}

function Buy({ clients, onOrdered }: { clients: { id: string; name: string }[]; onOrdered: () => void }) {
  const [country, setCountry] = useState("US");
  const [areaCode, setAreaCode] = useState("");
  const [result, setResult] = useState<Search | null>(null);
  const [picked, setPicked] = useState<Offer | null>(null);
  const [typed, setTyped] = useState("");
  const [client, setClient] = useState("");
  const [state, setState] = useState<{ busy?: "search" | "buy"; error?: string }>({});
  async function search(event: FormEvent) {
    event.preventDefault(); setState({ busy: "search" }); setPicked(null); setResult(null);
    try { setResult(await request<Search>(`/api/admin/provider/numbers/search?country=${country}${areaCode ? `&areaCode=${encodeURIComponent(areaCode)}` : ""}`)); setState({}); }
    catch (failure) { setState({ error: refusal(failure) }); }
  }
  async function buy() {
    if (!picked) return;
    setState({ busy: "buy" });
    try {
      await request("/api/admin/provider/orders", "POST", { e164: picked.e164, country, confirm: typed, upfrontCost: picked.upfrontCost,
        monthlyCost: picked.monthlyCost, currency: picked.currency, ...(client ? { clientId: client } : {}) });
      toast(`Ordered ${displayNumber(picked.e164)}`, { tone: "success", description: "Telnyx usually finishes within a minute. It appears under Numbers you ordered." });
      setState({}); setPicked(null); setTyped(""); setResult(null); onOrdered();
    } catch (failure) { setState({}); toastFailure(`${displayNumber(picked.e164)} wasn’t bought`, failure, refusal); }
  }
  const matches = !!picked && typed.replace(/[\s()-]/g, "") === picked.e164;
  return <SettingsSection aria-labelledby="provider-buy" title={<><span id="provider-buy">Buy a number</span></>} description={`Paid from your Telnyx balance at Telnyx’s price, shown before you confirm. Some countries, South Africa among them, need identity documents: those numbers are ordered on Telnyx’s website, and ${PHONE} never asks for your documents.`}>
    <form className={styles.search} aria-label="Search numbers" onSubmit={search}>
      <div className={styles.inline}><label htmlFor="buy-country">Country</label><input id="buy-country" className={`fx-input ${styles.areaInput}`} list="buy-countries" autoComplete="off"
        maxLength={2} pattern="[A-Za-z]{2}" required value={country} aria-describedby="buy-country-name"
        onChange={e => { setCountry(e.target.value.toUpperCase()); setResult(null); setPicked(null); }} />
        <datalist id="buy-countries">{SUGGESTED_COUNTRIES.map(c => <option key={c} value={c}>{countryName(c)}</option>)}</datalist>
        <span id="buy-country-name" className={styles.note}>{/^[A-Z]{2}$/.test(country) ? countryName(country) : "Two letters, e.g. US, GB, ZA"}</span></div>
      <div className={styles.inline}><label htmlFor="buy-area">Area code</label><input id="buy-area" className={`fx-input ${styles.areaInput}`} inputMode="numeric" pattern="[0-9]*" maxLength={6} value={areaCode}
        onChange={e => setAreaCode(e.target.value)} placeholder="412" /></div>
      <button className="fx-btn" disabled={state.busy === "search"}>{state.busy === "search" ? "Searching…" : "Search"}</button>
    </form>
    {state.error && <p className={styles.problem} role="alert">{state.error}</p>}
    {result && !result.orderable && <div className={styles.requirements} aria-label="What Telnyx needs">
      <p><strong>Telnyx needs documents for numbers in {countryName(result.country)}</strong>, checked by a person at Telnyx. Order the number in Mission Control (Numbers › Buy numbers); once it is on your account it appears above, ready to connect.</p>
      <ul>{result.requirements.map(r => <li key={r.name}>{r.name}</li>)}</ul>
      <a className="fx-btn fx-btn-sm" href={result.portalUrl} target="_blank" rel="noreferrer">Open Mission Control</a></div>}
    {result?.orderable && (result.numbers.length ? <ul className={styles.offers} aria-label="Numbers you can buy">{result.numbers.map(o => <li key={o.e164} data-picked={picked?.e164 === o.e164 || undefined}>
      <div className={styles.numberText}><strong className={styles.e164}>{displayNumber(o.e164)}</strong><span>{o.region ?? "Area not given"}</span></div>
      <span className={styles.cost}><b>{money(o.upfrontCost, o.currency)}</b> now · <b>{money(o.monthlyCost, o.currency)}</b> a month</span>
      <button className="fx-btn fx-btn-sm" onClick={() => { setPicked(o); setTyped(""); setState({}); }} aria-label={`Buy ${displayNumber(o.e164)}`}>Buy…</button>
    </li>)}</ul> : <EmptyState bare filtered headingLevel={3} title="No numbers found." hint="Try another area code, or leave it empty." />)}
    {picked && <div className={styles.confirm} aria-label="Confirm the purchase">
      <p>Buy <strong className={styles.e164}>{displayNumber(picked.e164)}</strong> for <b>{money(picked.upfrontCost, picked.currency)}</b> now and <b>{money(picked.monthlyCost, picked.currency)}</b> a month, from your Telnyx balance. It is connected to {PHONE} straight away.</p>
      <ClientSelect clients={clients} value={client} onChange={setClient} id="buy-client" />
      <div className={styles.inline}><label htmlFor="buy-confirm">Type the number to confirm</label><input id="buy-confirm" className={`fx-input ${styles.monoInput}`} autoComplete="off" value={typed}
        onChange={e => setTyped(e.target.value)} placeholder={picked.e164} /></div>
      <div className={styles.row}><button className="fx-btn fx-btn-primary" disabled={!matches || state.busy === "buy" || (clients.length > 1 && !client)} onClick={buy}>
        {state.busy === "buy" ? "Ordering…" : `Buy for ${money(picked.upfrontCost, picked.currency)}`}</button><button className="fx-btn" onClick={() => setPicked(null)}>Cancel</button></div>
    </div>}
  </SettingsSection>;
}

const ORDER_WORDS: Record<Order["state"], [Tone, string]> = { pending: ["warn", "Ordering"], active: ["on", `Ready, connected to ${PHONE}`], requirements_needed: ["warn", "Telnyx needs documents"], failed: ["danger", "Failed"] };
function Orders({ initial }: { initial: Order[] }) {
  const open = initial.some(o => o.state === "pending");
  const live = useResource<{ orders: Order[] }>("/api/admin/provider/orders", open ? 5000 : 0);
  const orders = live.data?.orders ?? initial;
  if (!orders.length) return null;
  return <SettingsSection aria-labelledby="provider-orders" title={<><span id="provider-orders">Numbers you ordered</span></>} description="Each order, followed with Telnyx until the number is ready, needs documents, or failed.">
    <ul className={styles.numbers}>{orders.map(o => { const [tone, word] = ORDER_WORDS[o.state]; return <li key={o.id} className={styles.number}>
      <Led tone={tone} /><div className={styles.numberText}><strong className={styles.e164}>{displayNumber(o.e164)}</strong>
        <span>{word}{o.state === "requirements_needed" ? ": finish it in Mission Control" : ""} · {money(o.upfrontCost, o.currency)} + {money(o.monthlyCost, o.currency)}/month · {new Date(o.createdAt).toLocaleString()}</span></div>
    </li>; })}</ul>
  </SettingsSection>;
}

type HealthRowView = { key: string; label: string; tone: Tone; word: string; why: string; fix: string | null };
type ResourceView = { key: string; label: string; state: "ok" | "drift" | "missing" | "foreign"; id: string | null; name: string | null; owned: boolean;
  diff: { field: string; have: string; want: string }[]; detail: string | null; canRepair: boolean; canCreate: boolean;
  raise?: { field: string; have: string; want: string } };
const RESOURCE_WORDS: Record<ResourceView["state"], [Tone, string]> = { ok: ["on", `As ${PHONE} needs it`], drift: ["warn", "Changed since"], missing: ["danger", "Missing"], foreign: ["danger", `Not made by ${PHONE}`] };

type HealthResource = ReturnType<typeof useResource<{ health: { checkedAt: string; rows: HealthRowView[] }; cached: boolean }>>;
function HealthCard({ health, url, provider }: { health: HealthResource; url: string; provider: "Telnyx" | "Twilio" }) {
  const rows = health.data?.health?.rows;
  const affectsCalls = (r: HealthRowView) => r.tone === "danger" && ["key", "resources", "signatures", "join-app", "preflight-app", "geo"].includes(r.key);
  // Telnyx combines app, media and line checks into one legacy row.
  // Show line attachment here. The individual app and media results appear above.
  const checks = rows?.filter(r => r.key !== "engine" && r.key !== "webhook").map(r => {
    if (provider !== "Telnyx" || r.key !== "resources" || r.tone === "off") return r;
    const why = r.why.split(";")[0];
    const issue = why.includes(`not on ${PHONE}`) || why.startsWith("0 ");
    return { ...r, label: "Numbers connected", why, tone: issue ? "danger" as const : "on" as const,
      word: issue ? "Check numbers" : "Connected", fix: issue ? "Choose a number on this account." : null };
  });
  const groups = [
    { label: "What can stop calls", items: checks?.filter(affectsCalls) },
    { label: "Other checks and backups", items: checks?.filter(r => !affectsCalls(r)) },
  ];
  const plain = (words: string) => /[A-Z]+_[A-Z_]+|foxden /.test(words) || words.includes(`restart ${PHONE}`)
    ? "Ask whoever manages the server to check this setting." : words.replace(/ \(deploy\/backup\.sh[^)]*\)/, "");
  return <SettingsSection title={provider + " checks"}>
    {!checks ? <Loading resource={health} shape="inline" message={health.error instanceof ApiError ? refusal(health.error) : undefined} /> : <>
      {groups.map(g => g.items?.length ? <div key={g.label}>
        <h4>{g.label}</h4>
        <ul className={styles.health}>{g.items.map(r => <li key={r.key} data-tone={r.tone}>
          <Led tone={r.tone} /><div className={styles.healthText}><strong>{r.label}</strong><span>{plain(r.why)}</span>
            {r.fix && <span className={styles.fix}><Linked text={plain(r.fix)} /></span>}</div>
          <Chip tone={r.tone === "on" ? "success" : r.tone === "danger" ? "danger" : r.tone === "warn" ? "warning" : "quiet"}>{r.word}</Chip>
        </li>)}</ul>
      </div> : null)}
      <div className={styles.row}><span className={styles.note}>Checked {clockTime(health.data!.health.checkedAt, { zone: true })}{health.data!.cached ? " (kept for a minute)" : ""}.</span>
        <button className="fx-btn fx-btn-sm" onClick={async () => { await request(`${url}&fresh=1`).catch(failure => toastFailure("Health not checked again", failure, refusal)); health.refresh(); }}>Check again</button></div>
    </>}
  </SettingsSection>;
}
function HealthSection({ url, provider }: { url: string; provider: "Telnyx" | "Twilio" }) {
  return <HealthCard health={useResource(url)} url={url} provider={provider} />;
}

function Checklist({ onChanged }: { onChanged: () => void }) {
  const health = useResource<{ health: { checkedAt: string; rows: HealthRowView[] }; cached: boolean }>("/api/admin/provider/health?prepare=telnyx");
  const resources = useResource<{ source: "env" | "db"; resources: ResourceView[] }>("/api/admin/provider/resources?prepare=telnyx");
  const [busy, setBusy] = useState<string | null>(null);
  async function act(r: ResourceView, kind: "repair" | "create" | "raise-daily-limit") {
    setBusy(r.key);
    try {
      await request(`/api/admin/provider/resources/${r.key}/${kind}?prepare=telnyx`, "POST");
      toast(kind === "create" ? `${r.label} created` : kind === "raise-daily-limit" ? "Daily limit raised" : `${r.label} repaired`, { tone: "success",
        description: kind === "create" ? "Created, checked and saved."
          : kind === "raise-daily-limit" ? `Daily limit raised to USD ${r.raise?.want ?? ""}, confirmed by Telnyx.` : "Repaired, confirmed by Telnyx." });
      resources.refresh(); health.refresh();
      if (kind === "create") onChanged();
    } catch (failure) {
      toastFailure(kind === "create" ? `${r.label} wasn’t created` : kind === "raise-daily-limit" ? "Daily limit wasn’t raised" : `${r.label} wasn’t repaired`, failure,
        error => error instanceof ApiError && error.code === "resource_not_capes" ? `${PHONE} did not create this, so it will not change it. Fix it in Mission Control.` : refusal(error));
    } finally { setBusy(null); }
  }
  return <>
    <SettingsSection aria-labelledby="provider-resources" title={<><span id="provider-resources">What {PHONE} keeps on your Telnyx account</span></>} description={`The calling app receives calls. The browser connection lets your team answer. Repair changes only resources ${PHONE} created.`}>
      {!resources.data ? <Loading resource={resources} shape="inline" /> : <ul className={styles.numbers} aria-label="Resources">{resources.data.resources.map(r => { const [tone, word] = RESOURCE_WORDS[r.state]; return <li key={r.key} className={styles.resource}>
        <Led tone={tone === "danger" && ["outage", "hold"].includes(r.key) ? "warn" : tone} />
        <div className={styles.numberText}><strong className={styles.resourceName}>{r.key === "app" ? "Calling app" : r.key === "connection" ? "Browser connection" : r.label}</strong>
          <span>{word}{r.name ? ` · ${r.name}` : ""}{r.id ? <span className={styles.mono}> · {r.id}</span> : null}{r.owned ? "" : r.state === "missing" ? "" : ` · not made by ${PHONE}`}</span>
          {r.detail && r.state !== "missing" && <span>{r.detail}</span>}
          {r.key === "outage" && <span>Only used when {PHONE} can’t answer.</span>}
          {r.key === "hold" && <span>Calls can still connect without hold music.</span>}
          {r.key === "profile" && <span>For outgoing calls and transfers.</span>}
          {r.diff.length > 0 && <Accordion flush items={[{ value: r.key, title: "See changes", content:
            <ul className={styles.diff}>{r.diff.map(d => <li key={d.field}><code>{d.field}</code> <s>{d.have}</s> → <span>{d.want}</span></li>)}</ul> }]} />}
        </div>
        <div className={styles.numberActions}>
          {r.canRepair && <button className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy !== null} onClick={() => act(r, "repair")} aria-label={`Repair ${r.label}`}>{busy === r.key ? "Repairing…" : "Repair"}</button>}
          {r.raise && <button className="fx-btn fx-btn-sm" disabled={busy !== null} onClick={() => act(r, "raise-daily-limit")}>{busy === r.key ? "Raising…" : `Raise to USD ${r.raise.want}`}</button>}
          {r.canCreate && <button className="fx-btn fx-btn-sm" disabled={busy !== null} onClick={() => act(r, "create")}>{busy === r.key ? "Creating…" : r.key === "app" ? "Create calling app" : "Create browser connection"}</button>}
        </div>
      </li>; })}</ul>}
    </SettingsSection>
    <HealthCard health={health} url="/api/admin/provider/health?prepare=telnyx" provider="Telnyx" />
  </>;
}
