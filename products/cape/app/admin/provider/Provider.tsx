"use client";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import AdminPage from "../AdminPage";
import { Alert } from "@/packages/brand/react/Notice";
import { CodeBlock } from "@/packages/brand/react/CodeBlock";
import { Chip } from "@/packages/brand/react/controls";
import Linked from "../../components/Linked";
import { EmptyState } from "../../components/States";
import { Led, Readout } from "../Instruments";
import { ApiError, errorMessage, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { displayNumber as zaNumber, type Tone } from "../readiness";
import admin from "../Admin.module.css";
import { providerRefusal } from "./refusals";
import styles from "./Provider.module.css";
import { clockTime, formatDateTime } from "@codefox/shared/format/index.ts";
import { ServerSettingsLink, useServerSettings } from "../InAdmin";

/**
 * Settings → Provider (stage 6 B1–B3, direction A): the operator's own Telnyx
 * account (D16) — connect it, see what is on it, put numbers on Cape's TeXML
 * app, buy one (D22). The key goes to the server once and never comes back.
 */
type View = { driver: string; supported: boolean; source: "env" | "db" | "none"; editable: boolean; unreadable: boolean;
  account: { apiKeyHint: string | null; publicKey: string | null; accountSid: string | null; texmlAppId: string | null; connectionId: string | null;
    verifiedAt: string | null; updatedAt: string | null; updatedBy: string | null } | null;
  engine: { generation: number | null; boundGeneration: number | null; boundAt: string | null; pending: boolean };
  twilio?: { configured: boolean; accountSid: string | null; apiKeySid: string | null; joinApp: string | null; preflightApp: string | null;
    conferenceRegion: string | null; sdkEdge: string | null; baseUrl: string; region: string } | null };
type Balance = { amount: string; currency: string; availableCredit: string | null };
type App = { id: string; name: string; voiceUrl: string | null; matchesInstance: boolean };
type Connection = { id: string; name: string; webhookUrl: string | null; matchesInstance: boolean };
type Inventory = { apps: App[]; connections: Connection[]; profiles: { id: string; name: string }[]; numbers: { id: string; e164: string; connectionId: string | null; connectionName: string | null }[]; truncated: string[] };
type AccountNumber = { id: string; e164: string; connectionId: string | null; connectionName: string | null; onApp: boolean; cape: { id: string; label: string } | null };
type Order = { id: string; e164: string; state: "pending" | "active" | "requirements_needed" | "failed"; detail: string | null; upfrontCost: string; monthlyCost: string; currency: string; createdAt: string };
type Offer = { e164: string; region: string | null; upfrontCost: string; monthlyCost: string; currency: string };
type Search = { country: string; orderable: true; numbers: Offer[] } | { country: string; orderable: false; requirements: { name: string; description: string | null }[]; portalUrl: string };

/** NANP numbers grouped like the SA ones Admin already groups (`readiness.ts`). */
const displayNumber = (e164: string) => { const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164); return m ? `+1 ${m[1]} ${m[2]} ${m[3]}` : zaNumber(e164); };
const money = (amount: string, currency: string) => `${currency} ${Number(amount).toFixed(2)}`;
/** A country's name in the viewer's language, or its code where the browser has none. */
const countryName = (code: string) => { try { return new Intl.DisplayNames(undefined, { type: "region" }).of(code) ?? code; } catch { return code; } };
/** Suggestions only: the field takes any two-letter code Telnyx sells numbers in. */
const SUGGESTED_COUNTRIES = ["US", "CA", "GB", "IE", "ZA", "AU", "DE", "FR", "NL", "ES"];
const shortKey = (key: string) => key.length > 18 ? `${key.slice(0, 8)}…${key.slice(-6)}` : key;
function refusal(error: unknown): string {
  return (error instanceof ApiError && providerRefusal(error.code, error.body)) || errorMessage(error);
}
/** A state the whole account is in, as the library's notice (its tone, never the accent). */
function Band({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <Alert tone={({ on: "success", off: "plain", warn: "warning", danger: "danger" } as const)[tone]} live="off">{children}</Alert>;
}

export default function Provider() {
  const resource = useResource<{ provider: View }>("/api/admin/provider");
  const [balance, setBalance] = useState<Balance | null>(null);
  // The numbers list reads again once the outage message is set on them.
  const [numbersRound, setNumbersRound] = useState(0);
  const view = resource.data?.provider;
  const settings = useServerSettings();
  const ready = !!view?.supported && !!view.account?.texmlAppId && !!view.account.connectionId && !view.unreadable;
  const provider = view && !view.supported ? "Twilio" : "Telnyx";
  const header = (body?: ReactNode) => <AdminPage title="Phone provider" description={`Your own ${provider} account: Cape answers calls on its numbers, and ${provider} bills you directly. Codefox resells nothing.`}
    scope={balance && balance.amount === null ? <Readout value="–" label="Balance not visible to this key" detail="Telnyx" />
      : balance ? <Readout tone={Number(balance.amount) > 0 ? "on" : "warn"} value={Number(balance.amount).toFixed(2)} unit={balance.currency} label="Telnyx balance"
      detail={view?.account?.apiKeyHint ? `Key ••••${view.account.apiKeyHint}` : undefined} />
      : view && <Readout value="–" label={!view.supported ? (view.twilio?.configured === false ? "Not configured" : "Server environment") : ready ? "Reading balance…" : "Not connected"} detail={view.supported ? "Telnyx" : "Twilio"} />}>{body}</AdminPage>;
  if (!view) return header(<Loading resource={resource} />);
  return header(<>
    {!view.supported ? <>
      <TwilioAccount twilio={view.twilio ?? null} />
      {view.twilio?.configured !== false && <><HealthSection url="/api/admin/provider/twilio/health" provider="Twilio" />
        <TwilioNumbers key={numbersRound} /><TwilioFallback onApplied={() => setNumbersRound(n => n + 1)} /></>}
    </> : <>
      {view.unreadable && <Band tone="danger"><strong>The saved API key can’t be opened on this server.</strong> The server’s secret has changed since it was saved, so the engine will not start on it. Enter the key again below.</Band>}
      {view.engine.pending && <Band tone="warn"><strong>Saved: used after Cape restarts.</strong> {settings
        ? <>Restart Cape in Codefox Admin under <ServerSettingsLink href={settings} /> to use it now.</>
        : <>Restart Cape on the server (<code>foxden restart --product cape</code>) to use it now.</>} Webhooks already check the new public key; calls are placed with the account the engine started on{view.engine.boundGeneration ? ` (version ${view.engine.boundGeneration}; saved ${view.engine.generation})` : ""}.</Band>}
      {view.source === "env" ? <EnvAccount view={view} /> : <Connect view={view} onSaved={next => resource.setData({ provider: next })} />}
      {(view.source === "env" || (view.source === "db" && !view.unreadable)) && <Checklist onChanged={resource.refresh} />}
      {ready && <Live onBalance={setBalance} />}
    </>}
  </>);
}

function EnvAccount({ view }: { view: View }) {
  const a = view.account;
  const settings = useServerSettings();
  return <SettingsSection aria-labelledby="provider-env" title={<><span id="provider-env">Telnyx account</span></>} description={settings
    ? <>Managed by the server’s settings. To change it, set the <code>TELNYX_*</code> settings in Codefox Admin under <ServerSettingsLink href={settings} /> and press Restart to apply there, or clear them all to manage the account here.</>
    : <>Managed by the server’s environment. To change it, edit the <code>TELNYX_*</code> settings on the server (<code>foxden config edit --product cape</code>) and restart Cape (<code>foxden restart --product cape</code>), or remove them all to manage the account here.</>}>
    <dl className={styles.facts}>
      <div><dt>API key</dt><dd className={styles.mono}>{a?.apiKeyHint ? `••••${a.apiKeyHint}` : "Not set"}</dd></div>
      <div><dt>Account ID</dt><dd className={styles.mono}>{a?.accountSid ?? "Not set"}</dd></div>
      <div><dt>Public key</dt><dd className={styles.mono}>{a?.publicKey ? shortKey(a.publicKey) : "Not set"}</dd></div>
      <div><dt>TeXML app</dt><dd className={styles.mono}>{a?.texmlAppId ?? "Not set"}</dd></div>
      <div><dt>Agents’ connection</dt><dd className={styles.mono}>{a?.connectionId ?? "Not set"}</dd></div>
    </dl>
  </SettingsSection>;
}

function Connect({ view, onSaved }: { view: View; onSaved: (next: View) => void }) {
  const saved = view.account;
  const [apiKey, setApiKey] = useState("");
  const [publicKey, setPublicKey] = useState(saved?.publicKey ?? "");
  const [accountSid, setAccountSid] = useState(saved?.accountSid ?? "");
  const [checked, setChecked] = useState<{ balance: Balance; inventory: Inventory } | null>(null);
  const [app, setApp] = useState(saved?.texmlAppId ?? "");
  const [connection, setConnection] = useState(saved?.connectionId ?? "");
  const [state, setState] = useState<{ busy?: "check" | "save"; error?: string; field?: string }>({});
  // A saved account that opens shows its facts; the form is one press away.
  const [editing, setEditing] = useState(!saved || view.unreadable);
  const keep = !!saved && !view.unreadable && !apiKey;
  const credentials = () => ({ ...(apiKey ? { apiKey } : {}), publicKey: publicKey.trim(), accountSid: accountSid.trim() });
  async function check(event: FormEvent) {
    event.preventDefault(); setState({ busy: "check" }); setChecked(null);
    try {
      const result = await request<{ balance: Balance; inventory: Inventory }>("/api/admin/provider/connect", "POST", credentials());
      setChecked(result);
      setApp(current => result.inventory.apps.some(a => a.id === current) ? current : result.inventory.apps.find(a => a.matchesInstance)?.id ?? "");
      setConnection(current => result.inventory.connections.some(c => c.id === current) ? current : result.inventory.connections.find(c => c.matchesInstance)?.id ?? "");
      setState({});
    } catch (failure) {
      // CC-32: a refusal of one of the three values stays at the form, its field marked; anything else is a toast.
      const field = failure instanceof ApiError ? fieldOf(failure) : undefined;
      if (field) setState({ error: refusal(failure), field });
      else { setState({}); toastFailure("Account not checked", failure, refusal); }
    }
  }
  async function save() {
    setState({ busy: "save" });
    try {
      const { provider } = await request<{ provider: View }>("/api/admin/provider", "PUT", { ...credentials(), texmlAppId: app || null, connectionId: connection || null });
      setApiKey(""); setChecked(null); setEditing(false); onSaved(provider); setState({});
      toast("Telnyx account saved", { tone: "success", description: "Used after Cape restarts: the note at the top of this page says where." });
    } catch (failure) { setState({ error: refusal(failure) }); }
  }
  const invalid = (name: string) => state.field === name || undefined;
  return <SettingsSection aria-labelledby="provider-connect" title={<><span id="provider-connect">{saved ? "Telnyx account" : "Connect your Telnyx account"}</span></>} description="Three values from Telnyx Mission Control. Cape checks them with Telnyx and reads what is on the account; it changes nothing there until you attach or buy a number.">
    {saved && !view.unreadable && <dl className={styles.facts}>
      <div><dt>API key</dt><dd className={styles.mono}>••••{saved.apiKeyHint}</dd></div>
      <div><dt>Account ID</dt><dd className={styles.mono}>{saved.accountSid}</dd></div>
      <div><dt>TeXML app</dt><dd className={styles.mono}>{saved.texmlAppId ?? "Not chosen"}</dd></div>
      <div><dt>Agents’ connection</dt><dd className={styles.mono}>{saved.connectionId ?? "Not chosen"}</dd></div>
      <div><dt>Checked</dt><dd>{saved.verifiedAt ? formatDateTime(saved.verifiedAt, { zone: true }) : "—"}{saved.updatedBy ? ` · by ${saved.updatedBy}` : ""}</dd></div>
    </dl>}
    {!editing ? <div className={styles.row}><button className="fx-btn" onClick={() => { setEditing(true); setState({}); }}>Change account…</button></div> : <>
    <form className={styles.connect} aria-label="Telnyx credentials" onSubmit={check}>
      <ol className={styles.where}>
        <li><label htmlFor="provider-key">API key</label>
          <input id="provider-key" className="fx-input" type="password" autoComplete="off" spellCheck={false} value={apiKey} onChange={e => setApiKey(e.target.value)}
            placeholder={keep ? `Saved key ••••${saved!.apiKeyHint} (leave empty to keep it)` : "KEY…"} required={!keep} aria-invalid={invalid("apiKey")} aria-describedby="provider-key-where" />
          <span id="provider-key-where" className={styles.whereText}>Mission Control → Account settings → Keys &amp; credentials → API keys. Make one for Cape; Telnyx shows it once.</span></li>
        <li><label htmlFor="provider-public">Public key</label>
          <input id="provider-public" className={`fx-input ${styles.monoInput}`} autoComplete="off" spellCheck={false} value={publicKey} onChange={e => setPublicKey(e.target.value)} required
            aria-invalid={invalid("publicKey")} aria-describedby="provider-public-where" />
          <span id="provider-public-where" className={styles.whereText}>Same page, the Public key tab. Cape checks every webhook Telnyx sends against it.</span></li>
        <li><label htmlFor="provider-account">Account ID</label>
          <input id="provider-account" className={`fx-input ${styles.monoInput}`} autoComplete="off" spellCheck={false} value={accountSid} onChange={e => setAccountSid(e.target.value)} required
            aria-invalid={invalid("accountSid")} aria-describedby="provider-account-where" />
          <span id="provider-account-where" className={styles.whereText}>Mission Control → Account settings: your account’s ID, a UUID. Telnyx also sends it as AccountSid with every call.</span></li>
      </ol>
      {state.error && <p className={styles.problem} role="alert">{state.error}</p>}
      <div className={styles.row}><button className={`fx-btn ${checked ? "" : "fx-btn-primary"}`} disabled={!!state.busy}>{state.busy === "check" ? "Checking with Telnyx…" : "Check account"}</button></div>
    </form>
    {checked && <div className={styles.checked} aria-label="What Telnyx says">
      <ul className={styles.checks}>
        <li><Led tone="on" /><span>Key accepted</span><b>{checked.balance.amount === null ? "balance not visible to this key" : `${money(checked.balance.amount, checked.balance.currency ?? "USD")} balance`}</b></li>
        <li><Led tone="on" /><span>Account ID answers for this key</span></li>
        <li><Led tone="on" /><span>Public key is an Ed25519 key</span><small>Proven by the first signed webhook</small></li>
      </ul>
      <Picker legend="TeXML app Cape answers on" name="app" value={app} onChange={setApp}
        options={checked.inventory.apps.map(a => ({ id: a.id, name: a.name || "Unnamed app", detail: a.voiceUrl ?? "No voice URL", ours: a.matchesInstance }))}
        none="None yet; Cape creates its own after you save" />
      <Picker legend="Connection agents’ browsers use" name="connection" value={connection} onChange={setConnection}
        options={checked.inventory.connections.map(c => ({ id: c.id, name: c.name || "Unnamed connection", detail: c.webhookUrl ?? "No webhook URL", ours: c.matchesInstance }))}
        none="None yet; Cape creates its own after you save" />
      <p className={styles.note}>{checked.inventory.numbers.length} {checked.inventory.numbers.length === 1 ? "number" : "numbers"} and {checked.inventory.profiles.length} outbound {checked.inventory.profiles.length === 1 ? "profile" : "profiles"} on this account. The engine starts using a saved account when it next restarts.</p>
      <div className={styles.row}><button className="fx-btn fx-btn-primary" disabled={state.busy === "save"} onClick={save}>{state.busy === "save" ? "Saving…" : "Save account"}</button>
        {saved && !view.unreadable && <button className="fx-btn" onClick={() => { setEditing(false); setChecked(null); setState({}); }}>Cancel</button>}</div>
    </div>}
    </>}
  </SettingsSection>;
}
const fieldOf = (failure: ApiError) => {
  const map: Record<string, string> = { public_key_shape: "publicKey", account_sid_shape: "accountSid", api_key_refused: "apiKey", account_not_found: "accountSid", api_key_required: "apiKey" };
  return map[failure.code];
};

function Picker({ legend, name, value, onChange, options, none }: { legend: string; name: string; value: string; onChange: (id: string) => void;
  options: { id: string; name: string; detail: string; ours: boolean }[]; none: string }) {
  return <fieldset className={styles.picker}><legend>{legend}</legend>
    <label className={styles.pick} data-checked={value === "" || undefined}><input type="radio" name={name} value="" checked={value === ""} onChange={() => onChange("")} />
      <span className={styles.pickText}><strong>{none}</strong><small>Tagged “cape”, made as Cape needs it; the engine starts once both are set.</small></span></label>
    {options.length ? options.map(o => <label key={o.id} className={styles.pick} data-checked={value === o.id || undefined}>
      <input type="radio" name={name} value={o.id} checked={value === o.id} onChange={() => onChange(o.id)} />
      <span className={styles.pickText}><strong>{o.name}</strong><small className={styles.mono}>{o.id} · {o.detail}</small></span>
      {o.ours && <Chip tone="quiet">This instance</Chip>}
    </label>) : <p className={styles.note}>None on this account yet.</p>}
  </fieldset>;
}

/** The connected account: balance, numbers, buying, orders. */
function Live({ onBalance }: { onBalance: (b: Balance) => void }) {
  const inventory = useResource<{ balance: Balance }>("/api/admin/provider/inventory");
  const numbers = useResource<{ appId: string; numbers: AccountNumber[]; clients: { id: string; name: string }[]; orders: Order[] }>("/api/admin/provider/numbers");
  useEffect(() => { if (inventory.data) onBalance(inventory.data.balance); }, [inventory.data, onBalance]);
  return <>
    <Numbers resource={numbers} />
    {numbers.data && <Buy clients={numbers.data.clients} onOrdered={numbers.refresh} />}
    {numbers.data && <Orders initial={numbers.data.orders} />}
  </>;
}

function ClientSelect({ clients, value, onChange, id }: { clients: { id: string; name: string }[]; value: string; onChange: (id: string) => void; id: string }) {
  if (clients.length < 2) return null;
  return <div className={styles.inline}><label htmlFor={id}>For line</label><select id={id} className="fx-select" value={value} onChange={e => onChange(e.target.value)}>
    <option value="">Choose…</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>;
}

function Numbers({ resource }: { resource: ReturnType<typeof useResource<{ appId: string; numbers: AccountNumber[]; clients: { id: string; name: string }[]; orders: Order[] }>> }) {
  const [moving, setMoving] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [client, setClient] = useState("");
  const data = resource.data;
  async function attach(n: AccountNumber, move: boolean) {
    setBusy(n.id);
    try {
      const r = await request<{ status: "attached" | "already" }>("/api/admin/provider/numbers/attach", "POST", { phoneNumberId: n.id, ...(move ? { move: true } : {}), ...(client ? { clientId: client } : {}) });
      setMoving(null);
      if (r.status === "already") toast(`${displayNumber(n.e164)} checked`, { description: "Checked: on Cape’s app, nothing changed." });
      else toast(`${displayNumber(n.e164)} attached to Cape`, { tone: "success", description: "On Cape’s app, read back from Telnyx." });
      resource.refresh();
    } catch (failure) { toastFailure(`${displayNumber(n.e164)} wasn’t attached`, failure, refusal); }
    finally { setBusy(null); }
  }
  const onApp = data?.numbers.filter(n => n.onApp).length ?? 0;
  return <SettingsSection aria-labelledby="provider-numbers" title={<span id="provider-numbers">Numbers on this account</span>} description={<>A number rings in Cape once it is on Cape’s TeXML app. Attaching changes only that number’s connection, and Cape reads it back from Telnyx before it says so.</>}
      actions={data && <span className={styles.count}><b>{onApp}</b>/{data.numbers.length} on Cape</span>}>
    {!data ? <Loading resource={resource} shape="inline" /> : <>
      <ClientSelect clients={data.clients} value={client} onChange={setClient} id="attach-client" />
      {!data.numbers.length ? <EmptyState bare headingLevel={3} title="No numbers on this account yet." hint="Buy one below." />
        : <ul className={styles.numbers}>{data.numbers.map(n => <li key={n.id} className={styles.number} data-on={n.onApp || undefined}>
        <Led tone={n.onApp ? "on" : "off"} />
        <div className={styles.numberText}><strong className={styles.e164}>{displayNumber(n.e164)}</strong>
          <span>{n.onApp ? "On Cape’s app" : n.connectionId ? `On ${n.connectionName || "another connection"}` : "Not on any connection"}{n.cape ? ` · ${n.cape.label}` : ""}</span>
          {moving === n.id && <span className={styles.moveAsk}>{displayNumber(n.e164)} is on {n.connectionName || "another connection"}. Calls to it stop going there once it moves.</span>}</div>
        <div className={styles.numberActions}>
          {n.onApp ? <button className="fx-btn fx-btn-sm" disabled={busy === n.id} onClick={() => attach(n, false)}>{busy === n.id ? "Checking…" : "Re-check"}</button>
            : !n.connectionId ? <button className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy === n.id} onClick={() => attach(n, false)}>{busy === n.id ? "Attaching…" : "Attach to Cape"}</button>
            : moving === n.id ? <><button className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy === n.id} onClick={() => attach(n, true)}>{busy === n.id ? "Moving…" : "Move it"}</button>
              <button className="fx-btn fx-btn-sm" onClick={() => setMoving(null)}>Keep it there</button></>
            : <button className="fx-btn fx-btn-sm" onClick={() => setMoving(n.id)}>Move to Cape…</button>}
        </div>
      </li>)}</ul>}
    </>}
  </SettingsSection>;
}

/**
 * A Twilio instance's account, as the server's environment holds it (Twilio parity): whether its keys are set at all,
 * and the ids and media placement it runs on. Before, this band said "configured" on an instance with no keys.
 * With no keys it was a dead end — four of the six settings, a
 * `docker compose` command a Foxden install doesn't use, no word of Telnyx and no guide. It now walks either carrier
 * through: Twilio's two TwiML Apps with this server's URLs, all six settings and where to set them (Admin's page for
 * Cape while Admin is connected, the foxden commands alone), or the switch to
 * Telnyx, after which this page connects the account itself.
 */
function TwilioAccount({ twilio }: { twilio: View["twilio"] }) {
  const settings = useServerSettings();
  if (twilio && !twilio.configured) {
    const base = twilio.baseUrl;
    const env = (name: string, what: string) => <><code>{name}</code> ({what})</>;
    return <>
      <Band tone="danger"><strong>No phone provider account on this server yet.</strong> Cape can’t answer or place a call until it is connected to your own Twilio or Telnyx account. It runs on Twilio unless you switch it to Telnyx.</Band>
      <SettingsSection aria-labelledby="provider-twilio-setup" title={<span id="provider-twilio-setup">Connect Twilio</span>} description="A Twilio account lives in the server’s settings: make two apps in the Twilio Console, then give the server six values.">
        <ol className={styles.where}>
          <li><div>In the Twilio Console, make a Standard API key and two TwiML Apps, each URL set to POST:
            <dl className={styles.facts}>
              <div><dt>Softphone app</dt><dd>Voice Request URL <code className={styles.mono}>{base}/api/voice/twilio/agent-join</code><br />Status Callback URL <code className={styles.mono}>{base}/api/voice/twilio/call-status</code></dd></div>
              <div><dt>Headset check app</dt><dd>Voice Request URL <code className={styles.mono}>{base}/api/voice/twilio/preflight</code></dd></div>
            </dl></div></li>
          <li><div>{settings ? <>In Codefox Admin, open <ServerSettingsLink href={settings} /> and set all six: </> : <>On the server, run <code>foxden config edit --product cape</code> and fill in all six: </>}{env("TWILIO_ACCOUNT_SID", "the account SID")}, {env("TWILIO_AUTH_TOKEN", "its auth token")}, {env("TWILIO_API_KEY_SID", "the API key’s SID")}, {env("TWILIO_API_KEY_SECRET", "its secret")}, {env("TWILIO_TWIML_APP_SID", "the softphone app")} and {env("TWILIO_PREFLIGHT_APP_SID", "the headset check app")}. If the account is homed in Ireland or Australia, also set {env("CAPE_TWILIO_REGION", "ie1 or au1")}, and make the key and the apps in that region: Twilio’s keys work in one region only.</div></li>
          <li><div>{settings ? <>Press Restart to apply on that page</> : <>Run <code>foxden restart --product cape</code></>}, then reload this page: buy a number at Twilio and attach it to Cape here.</div></li>
        </ol>
      </SettingsSection>
      <SettingsSection aria-labelledby="provider-telnyx-switch" title={<span id="provider-telnyx-switch">Or use Telnyx</span>} description="Telnyx is connected from this page, with nothing more to set on the server.">
        <p>{settings
          ? <>In Codefox Admin, open <ServerSettingsLink href={settings} />, set <code>CAPE_VOICE_DRIVER</code> to <code>telnyx</code> and press Restart to apply.</>
          : <>On the server, run <code>foxden config set CAPE_VOICE_DRIVER telnyx --product cape</code>, then <code>foxden restart --product cape</code>.</>} This page then asks for your Telnyx keys, creates what Cape needs on the account and buys or attaches numbers.</p>
      </SettingsSection>
    </>;
  }
  const not = (words: string) => <span className={styles.note}>{words}</span>;
  return <SettingsSection aria-labelledby="provider-twilio" title={<><span id="provider-twilio">Twilio account</span></>} description={settings
    ? <>Set in the server’s settings: change it in Codefox Admin under <ServerSettingsLink href={settings} />, then press Restart to apply there. The checks below read it from Twilio.</>
    : <>Set in the server’s environment: change it with <code>foxden config edit --product cape</code>, then <code>foxden restart --product cape</code>. The checks below read it from Twilio.</>}>
    {twilio && <dl className={styles.facts}>
      <div><dt>Account SID</dt><dd className={styles.mono}>{twilio.accountSid}</dd></div>
      <div><dt>API key</dt><dd className={styles.mono}>{twilio.apiKeySid}</dd></div>
      <div><dt>Account region</dt><dd className={styles.mono}>{twilio.region}{twilio.region === "us1" ? <span className={styles.note}> (the default; CAPE_TWILIO_REGION sets ie1 or au1)</span> : null}</dd></div>
      <div><dt>Softphone app</dt><dd className={twilio.joinApp ? styles.mono : undefined}>{twilio.joinApp ?? not("Not set (TWILIO_TWIML_APP_SID): agents have no softphone")}</dd></div>
      <div><dt>Headset check app</dt><dd className={twilio.preflightApp ? styles.mono : undefined}>{twilio.preflightApp ?? not("Not set (TWILIO_PREFLIGHT_APP_SID): agents can’t go available")}</dd></div>
      <div><dt>Calls mixed in</dt><dd className={twilio.conferenceRegion ? styles.mono : undefined}>{twilio.conferenceRegion ?? not("Twilio’s choice (CAPE_TWILIO_CONFERENCE_REGION unset)")}</dd></div>
      <div><dt>Agents connect through</dt><dd className={twilio.sdkEdge ? styles.mono : undefined}>{twilio.sdkEdge ?? not("Twilio’s nearest edge (CAPE_TWILIO_SDK_EDGE unset)")}</dd></div>
    </dl>}
  </SettingsSection>;
}

type TwilioNumber = { sid: string; e164: string; friendlyName: string | null; voiceUrl: string | null; voiceApplicationSid: string | null; trunkSid: string | null;
  target: "cape" | "free" | "elsewhere"; complete?: boolean; fallback: { url: string | null; bin: boolean }; cape: { id: string; label: string } | null };
const whereTwilio = (n: TwilioNumber) => n.voiceApplicationSid ? `a TwiML App (${n.voiceApplicationSid})` : n.trunkSid ? `a SIP trunk (${n.trunkSid})` : n.voiceUrl ?? "another address";

/**
 * A Twilio instance's numbers: the account's own (read with the server's key
 * pair), each pointed at Cape with one press, read back from Twilio before the
 * screen says so. The same list, actions and "Move it" as Telnyx's above; the
 * voice fallback is the saved outage Bin once there is one (`TwilioFallback`).
 */
function TwilioNumbers() {
  const resource = useResource<{ voiceUrl: string; numbers: TwilioNumber[]; clients: { id: string; name: string }[] }>("/api/admin/provider/twilio/numbers");
  const [moving, setMoving] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [client, setClient] = useState("");
  const data = resource.data;
  async function attach(n: TwilioNumber, move: boolean) {
    setBusy(n.sid);
    try {
      const r = await request<{ status: "attached" | "already"; fallback: { bin: boolean } }>("/api/admin/provider/twilio/numbers/attach", "POST",
        { sid: n.sid, ...(move ? { move: true } : {}), ...(client ? { clientId: client } : {}) });
      setMoving(null);
      // A missing voice fallback is something still to do, so that answer is info, not success.
      toast(r.status === "already" ? `${displayNumber(n.e164)} checked` : `${displayNumber(n.e164)} pointed at Cape`, { tone: r.status === "already" || !r.fallback.bin ? "info" : "success",
        description: `${r.status === "already" ? "Checked: pointed at Cape, nothing changed." : "Pointed at Cape and read back from Twilio."}${r.fallback.bin ? "" : " Set up the outage message below to give it a voice fallback."}` });
      resource.refresh();
    } catch (failure) { toastFailure(`${displayNumber(n.e164)} wasn’t attached`, failure, refusal); }
    finally { setBusy(null); }
  }
  const onCape = data?.numbers.filter(n => n.target === "cape").length ?? 0;
  return <SettingsSection aria-labelledby="provider-twilio-numbers" title={<span id="provider-twilio-numbers">Numbers on this account</span>} description={<>A number rings in Cape once its voice URL is Cape’s. Attaching sets that number’s voice URL and status callback, and the outage message below once it is set up. Cape reads them back from Twilio before it says so.</>}
      actions={data && <span className={styles.count}><b>{onCape}</b>/{data.numbers.length} on Cape</span>}>
    {!data ? <Loading resource={resource} shape="inline" message={resource.error instanceof ApiError ? refusal(resource.error) : undefined} /> : <>
      <ClientSelect clients={data.clients} value={client} onChange={setClient} id="twilio-attach-client" />
      {!data.numbers.length ? <EmptyState bare headingLevel={3} title="No numbers on this Twilio account yet." hint="Buy one in the Twilio Console (Phone Numbers → Buy a number), then refresh this page." />
        : <ul className={styles.numbers}>{data.numbers.map(n => <li key={n.sid} className={styles.number} data-on={n.target === "cape" || undefined}>
        <Led tone={n.target === "cape" ? n.complete === false ? "warn" : "on" : "off"} />
        <div className={styles.numberText}><strong className={styles.e164}>{displayNumber(n.e164)}</strong>
          <span>{n.target === "cape" ? "Pointed at Cape" : n.target === "free" ? "Not answering anywhere yet" : `Answers at ${whereTwilio(n)}`}{n.friendlyName && n.friendlyName !== n.e164 ? ` · ${n.friendlyName}` : ""}{n.cape ? ` · ${n.cape.label}` : ""}</span>
          {n.target === "cape" && n.complete === false && <span>Its status callback isn’t Cape’s, so every hang-up waits out a 60-second deadline. Re-check sets it.</span>}
          <span>{n.fallback.bin ? "Voice fallback: a TwiML Bin" : n.fallback.url ? `Voice fallback: ${n.fallback.url}` : "No voice fallback"}</span>
          {moving === n.sid && <span className={styles.moveAsk}>{displayNumber(n.e164)} answers at {whereTwilio(n)}. Calls to it stop going there once it moves.</span>}</div>
        <div className={styles.numberActions}>
          {n.target === "cape" ? <button className="fx-btn fx-btn-sm" disabled={busy === n.sid} onClick={() => attach(n, false)}>{busy === n.sid ? "Checking…" : "Re-check"}</button>
            : n.target === "free" ? <button className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy === n.sid} onClick={() => attach(n, false)}>{busy === n.sid ? "Attaching…" : "Attach to Cape"}</button>
            : moving === n.sid ? <><button className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy === n.sid} onClick={() => attach(n, true)}>{busy === n.sid ? "Moving…" : "Move it"}</button>
              <button className="fx-btn fx-btn-sm" onClick={() => setMoving(null)}>Keep it there</button></>
            : <button className="fx-btn fx-btn-sm" onClick={() => setMoving(n.sid)}>Move to Cape…</button>}
        </div>
      </li>)}</ul>}
    </>}
  </SettingsSection>;
}

type FallbackDocs = { url: string | null; hangupBin: string; fallbackBin: string | null };
type FallbackApplied = { e164: string; status: "attached" | "already" | "not_pointed_here" | "not_applied"; readsBack?: string };

/**
 * The outage message (`lib/provider/twilio/fallback.ts`): what callers hear while this server is down. Twilio
 * has no API that makes a TwiML Bin, and the Bins must live at Twilio, outside this server, so the admin pastes them in
 * Twilio's console: Bin 1 (hang up), its URL back here, Bin 2 built for it, its URL back here. Cape saves Bin 2's URL and
 * sets it as the voice fallback of every number it answers on, reading each back; a number attached later gets it too.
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
    if (field || failure instanceof ApiError) setState({ error: refusal(failure), field: field ?? fallbackField });
    else { setState({}); toastFailure("Outage message not set up", failure, refusal); }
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
        description: r.numbers.length ? `Set on ${r.numbers.length - missed} of ${r.numbers.length} ${r.numbers.length === 1 ? "number" : "numbers"}, read back from Twilio.` : "Numbers you attach get it too." });
      onApplied();
    } catch (failure) { fail(failure, "url"); }
  }
  const invalid = (name: "hangupBinUrl" | "url") => state.field === name || undefined;
  const words: Record<FallbackApplied["status"], string> = { attached: "Set", already: "Already set", not_pointed_here: "Not pointed at Cape, so not changed", not_applied: "Twilio accepted it but it reads back differently" };
  return <SettingsSection aria-labelledby="provider-twilio-fallback" title={<span id="provider-twilio-fallback">Outage message</span>}
    description="What callers hear if this server is down: a short apology, then they can leave a voicemail, which Cape picks up once it is back. It lives in two TwiML Bins in your Twilio account, so it keeps working while this server is off.">
    {!data ? <Loading resource={resource} shape="inline" message={resource.error instanceof ApiError ? refusal(resource.error) : undefined} /> : <>
      {data.url && <dl className={styles.facts}><div><dt>Voice fallback</dt><dd className={styles.mono}>{data.url}</dd></div></dl>}
      {applied && applied.length > 0 && <ul className={styles.checks}>{applied.map(n => <li key={n.e164}>
        <Led tone={n.status === "attached" || n.status === "already" ? "on" : "warn"} /><span>{displayNumber(n.e164)}</span>
        <b>{words[n.status]}{n.readsBack ? `: ${n.readsBack}` : ""}</b></li>)}</ul>}
      {!editing ? <div className={styles.row}><button className={`fx-btn ${data.url ? "" : "fx-btn-primary"}`} onClick={() => { setEditing(true); setApplied(null); setState({}); }}>
        {data.url ? "Set it up again…" : "Set up the outage message"}</button></div> : <ol className={styles.where}>
        <li><div>In the Twilio Console, open TwiML Bins and create a Bin. Paste this, then save it:
          <CodeBlock code={data.hangupBin} language="XML" label="Bin 1: hang up" wrap /></div></li>
        <li><form className={styles.connect} aria-label="Bin 1 URL" onSubmit={buildBin2}>
          <label htmlFor="fallback-hangup">Bin 1 URL</label>
          <input id="fallback-hangup" className={`fx-input ${styles.monoInput}`} autoComplete="off" spellCheck={false} value={hangupUrl} required
            onChange={e => { setHangupUrl(e.target.value); setFallbackBin(null); }} placeholder="https://handler.twilio.com/twiml/EH…" aria-invalid={invalid("hangupBinUrl")} aria-describedby="fallback-hangup-where" />
          <span id="fallback-hangup-where" className={styles.whereText}>Shown on the Bin’s page once it is saved.</span>
          {state.field === "hangupBinUrl" && <p className={styles.problem} role="alert">{state.error}</p>}
          <div className={styles.row}><button className={`fx-btn ${fallbackBin ? "" : "fx-btn-primary"}`} disabled={state.busy}>Next</button></div>
        </form></li>
        {fallbackBin && <>
          <li><div>Create a second Bin with this, then save it:
            <CodeBlock code={fallbackBin} language="XML" label="Bin 2: the message" wrap /></div></li>
          <li><form className={styles.connect} aria-label="Bin 2 URL" onSubmit={save}>
            <label htmlFor="fallback-bin">Bin 2 URL</label>
            <input id="fallback-bin" className={`fx-input ${styles.monoInput}`} autoComplete="off" spellCheck={false} value={binUrl} required
              onChange={e => setBinUrl(e.target.value)} placeholder="https://handler.twilio.com/twiml/EH…" aria-invalid={invalid("url")} aria-describedby="fallback-bin-where" />
            <span id="fallback-bin-where" className={styles.whereText}>Cape saves it and sets it as the voice fallback of every number it answers on.</span>
            {state.field === "url" && <p className={styles.problem} role="alert">{state.error}</p>}
            <div className={styles.row}><button className="fx-btn fx-btn-primary" disabled={state.busy}>{state.busy ? "Saving…" : "Save and set on numbers"}</button>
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
      toast(`Ordered ${displayNumber(picked.e164)}`, { tone: "success", description: "Telnyx usually finishes in a minute; it appears below." });
      setState({}); setPicked(null); setTyped(""); setResult(null); onOrdered();
    } catch (failure) { setState({}); toastFailure(`${displayNumber(picked.e164)} wasn’t bought`, failure, refusal); }
  }
  const matches = !!picked && typed.replace(/[\s()-]/g, "") === picked.e164;
  return <SettingsSection aria-labelledby="provider-buy" title={<><span id="provider-buy">Buy a number</span></>} description="Paid from your Telnyx balance, at Telnyx’s price, shown before you confirm. Numbers in a country that needs identity documents (South Africa, for one) are ordered in Mission Control, Cape never asks for your documents.">
    <form className={styles.search} aria-label="Search numbers" onSubmit={search}>
      {/* Any country Telnyx sells in (the route takes any two-letter code): it offered the United States and South Africa only. */}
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
      <p><strong>Telnyx needs documents for numbers in {countryName(result.country)}</strong>, checked by a person at Telnyx. Order the number in Mission Control (Numbers → Buy numbers); once it is on your account it appears above, ready to attach.</p>
      <ul>{result.requirements.map(r => <li key={r.name}>{r.name}</li>)}</ul>
      <a className="fx-btn fx-btn-sm" href={result.portalUrl} target="_blank" rel="noreferrer">Open Mission Control</a></div>}
    {result?.orderable && (result.numbers.length ? <ul className={styles.offers} aria-label="Numbers you can buy">{result.numbers.map(o => <li key={o.e164} data-picked={picked?.e164 === o.e164 || undefined}>
      <div className={styles.numberText}><strong className={styles.e164}>{displayNumber(o.e164)}</strong><span>{o.region ?? "—"}</span></div>
      <span className={styles.cost}><b>{money(o.upfrontCost, o.currency)}</b> now · <b>{money(o.monthlyCost, o.currency)}</b> a month</span>
      <button className="fx-btn fx-btn-sm" onClick={() => { setPicked(o); setTyped(""); setState({}); }} aria-label={`Buy ${displayNumber(o.e164)}`}>Buy…</button>
    </li>)}</ul> : <EmptyState bare filtered headingLevel={3} title="No numbers found." hint="Try another area code." />)}
    {picked && <div className={styles.confirm} aria-label="Confirm the purchase">
      <p>Buy <strong className={styles.e164}>{displayNumber(picked.e164)}</strong> for <b>{money(picked.upfrontCost, picked.currency)}</b> now and <b>{money(picked.monthlyCost, picked.currency)}</b> a month, from your Telnyx balance. It goes straight onto Cape’s TeXML app.</p>
      <ClientSelect clients={clients} value={client} onChange={setClient} id="buy-client" />
      <div className={styles.inline}><label htmlFor="buy-confirm">Type the number to confirm</label><input id="buy-confirm" className={`fx-input ${styles.monoInput}`} autoComplete="off" value={typed}
        onChange={e => setTyped(e.target.value)} placeholder={picked.e164} /></div>
      <div className={styles.row}><button className="fx-btn fx-btn-primary" disabled={!matches || state.busy === "buy" || (clients.length > 1 && !client)} onClick={buy}>
        {state.busy === "buy" ? "Ordering…" : `Buy for ${money(picked.upfrontCost, picked.currency)}`}</button><button className="fx-btn" onClick={() => setPicked(null)}>Cancel</button></div>
    </div>}
  </SettingsSection>;
}

const ORDER_WORDS: Record<Order["state"], [Tone, string]> = { pending: ["warn", "Ordering"], active: ["on", "Active on Cape"], requirements_needed: ["warn", "Telnyx needs documents"], failed: ["danger", "Failed"] };
function Orders({ initial }: { initial: Order[] }) {
  const open = initial.some(o => o.state === "pending");
  const live = useResource<{ orders: Order[] }>("/api/admin/provider/orders", open ? 5000 : 0);
  const orders = live.data?.orders ?? initial;
  if (!orders.length) return null;
  return <SettingsSection aria-labelledby="provider-orders" title={<><span id="provider-orders">Orders</span></>} description="Followed with Telnyx until each number is active, needs documents, or failed.">
    <ul className={styles.numbers}>{orders.map(o => { const [tone, word] = ORDER_WORDS[o.state]; return <li key={o.id} className={styles.number}>
      <Led tone={tone} /><div className={styles.numberText}><strong className={styles.e164}>{displayNumber(o.e164)}</strong>
        <span>{word}{o.state === "requirements_needed" ? ", finish it in Mission Control" : ""} · {money(o.upfrontCost, o.currency)} + {money(o.monthlyCost, o.currency)}/month · {new Date(o.createdAt).toLocaleString()}</span></div>
    </li>; })}</ul>
  </SettingsSection>;
}

type HealthRowView = { key: string; label: string; tone: Tone; word: string; why: string; fix: string | null };
type ResourceView = { key: string; label: string; state: "ok" | "drift" | "missing" | "foreign"; id: string | null; name: string | null; owned: boolean;
  diff: { field: string; have: string; want: string }[]; detail: string | null; canRepair: boolean; canCreate: boolean;
  /** D11 (stage 3d): the profile's daily limit Cape may raise to its call budget. */
  raise?: { field: string; have: string; want: string } };
const RESOURCE_WORDS: Record<ResourceView["state"], [Tone, string]> = { ok: ["on", "As Cape needs it"], drift: ["warn", "Drifted"], missing: ["danger", "Missing"], foreign: ["danger", "Not Cape’s"] };

type HealthResource = ReturnType<typeof useResource<{ health: { checkedAt: string; rows: HealthRowView[] }; cached: boolean }>>;
/** The provider's health rows, the state always in words: Telnyx's checklist, or a Twilio instance's (`url`). */
function HealthCard({ health, url, provider }: { health: HealthResource; url: string; provider: "Telnyx" | "Twilio" }) {
  const rows = health.data?.health.rows;
  const counts = rows ? (["on", "warn", "danger"] as const).map(t => rows.filter(r => r.tone === t).length) : null;
  return <SettingsSection aria-labelledby="provider-health" title={<span id="provider-health">Health</span>} description={<>Checked with {provider} and from what Cape itself received. Each row says what it found and how to fix it.</>}
      actions={counts && <span className={styles.count}><b>{counts[0]}</b>/{rows!.length} healthy</span>}>
    {!rows ? <Loading resource={health} shape="inline" message={health.error instanceof ApiError ? refusal(health.error) : undefined} /> : <>
      <ul className={styles.health} aria-label="Provider health">{rows.map(r => <li key={r.key} data-tone={r.tone}>
        <Led tone={r.tone} /><div className={styles.healthText}><strong>{r.label}</strong><span>{r.why}</span>{r.fix && <span className={styles.fix}>Fix: <Linked text={r.fix} /></span>}</div>
        <Chip tone={r.tone === "on" ? "success" : r.tone === "danger" ? "danger" : r.tone === "warn" ? "warning" : "quiet"}>{r.word}</Chip>
      </li>)}</ul>
      <div className={styles.row}><span className={styles.note}>Checked {clockTime(health.data!.health.checkedAt, { zone: true })}{health.data!.cached ? " (kept for a minute)" : ""}.</span>
        <button className="fx-btn fx-btn-sm" onClick={async () => { await request(`${url}?fresh=1`).catch(failure => toastFailure("Health not checked again", failure, refusal)); health.refresh(); }}>Check again</button></div>
    </>}
  </SettingsSection>;
}
function HealthSection({ url, provider }: { url: string; provider: "Telnyx" | "Twilio" }) {
  return <HealthCard health={useResource(url)} url={url} provider={provider} />;
}

/**
 * Stage 6 B5 + B4: the health checklist (eight rows, the state always in words)
 * and, under it, each resource Cape keeps on Telnyx with Check's diff and
 * Repair — or "Create Cape's own" where the resource is missing or not Cape's.
 */
function Checklist({ onChanged }: { onChanged: () => void }) {
  const health = useResource<{ health: { checkedAt: string; rows: HealthRowView[] }; cached: boolean }>("/api/admin/provider/health");
  const resources = useResource<{ source: "env" | "db"; resources: ResourceView[] }>("/api/admin/provider/resources");
  const [busy, setBusy] = useState<string | null>(null);
  async function act(r: ResourceView, kind: "repair" | "create" | "raise-daily-limit") {
    setBusy(r.key);
    try {
      await request(`/api/admin/provider/resources/${r.key}/${kind}`, "POST");
      toast(kind === "create" ? `${r.label} created` : kind === "raise-daily-limit" ? "Daily limit raised" : `${r.label} repaired`, { tone: "success",
        description: kind === "create" ? "Created, read back, and saved as the account’s; used after Cape restarts."
          : kind === "raise-daily-limit" ? `Daily limit raised to USD ${r.raise?.want ?? ""} and read back from Telnyx.` : "Repaired and read back from Telnyx." });
      resources.refresh(); health.refresh();
      if (kind === "create") onChanged();
    } catch (failure) {
      toastFailure(kind === "create" ? `${r.label} wasn’t created` : kind === "raise-daily-limit" ? "Daily limit wasn’t raised" : `${r.label} wasn’t repaired`, failure,
        error => error instanceof ApiError && error.code === "resource_not_capes" ? "Cape did not create this, so it will not change it. Fix it in Mission Control." : refusal(error));
    } finally { setBusy(null); }
  }
  return <>
    <HealthCard health={health} url="/api/admin/provider/health" provider="Telnyx" />
    <SettingsSection aria-labelledby="provider-resources" title={<><span id="provider-resources">What Cape keeps on Telnyx</span></>} description="Repair changes only what is shown, then reads it back. Cape never changes anything it did not create; for those it can make its own.">
      {!resources.data ? <Loading resource={resources} shape="inline" /> : <ul className={styles.numbers} aria-label="Resources">{resources.data.resources.map(r => { const [tone, word] = RESOURCE_WORDS[r.state]; return <li key={r.key} className={styles.resource}>
        <Led tone={tone} />
        <div className={styles.numberText}><strong className={styles.resourceName}>{r.label}</strong>
          <span>{word}{r.name ? ` · ${r.name}` : ""}{r.id ? <span className={styles.mono}> · {r.id}</span> : null}{r.owned ? "" : r.state === "missing" ? "" : " · not made by Cape"}</span>
          {r.detail && <span>{r.detail}</span>}
          {r.diff.length > 0 && <ul className={styles.diff}>{r.diff.map(d => <li key={d.field}><code>{d.field}</code> <s>{d.have}</s> → <span>{d.want}</span></li>)}</ul>}
</div>
        <div className={styles.numberActions}>
          {r.canRepair && <button className="fx-btn fx-btn-sm fx-btn-primary" disabled={busy === r.key} onClick={() => act(r, "repair")} aria-label={`Repair ${r.label}`}>{busy === r.key ? "Repairing…" : "Repair"}</button>}
          {/* D11: the one bound Cape raises — its own profile's daily limit, up to its call budget and no further. */}
          {r.raise && <button className="fx-btn fx-btn-sm" disabled={busy === r.key} onClick={() => act(r, "raise-daily-limit")}>{busy === r.key ? "Raising…" : `Raise to USD ${r.raise.want}`}</button>}
          {r.canCreate && <button className="fx-btn fx-btn-sm" disabled={busy === r.key} onClick={() => act(r, "create")}>{busy === r.key ? "Creating…" : `Create Cape’s own ${r.key === "app" ? "app" : "connection"}`}</button>}
        </div>
      </li>; })}</ul>}
    </SettingsSection>
  </>;
}
