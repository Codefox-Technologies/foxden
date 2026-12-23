"use client";
import { useState } from "react";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Alert } from "@/packages/brand/react/Notice";
import { Button, buttonClass, Chip } from "@/packages/brand/react/controls";
import { Switch } from "@/packages/brand/react/Choice";
import { SERVER_SETUP_COPY } from "@codefox/shared/access";
import { ApiError, Editor, errorMessage, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { CUSTOMERS, PHONE, useInAdmin } from "../InAdmin";
import styles from "../Admin.module.css";
import own from "./Fennec.module.css";
import { formatDateTime } from "@codefox/shared/format/index.ts";

/**
 * Nothing goes until this server has the pair secret AND a manager switches the client on, and only calls that end
 * after that.
 */
type Client = { id: string; name: string; enabled: boolean; orgId: string; enabledAt: string | null; updatedAt: string | null;
  test: { ok: boolean; detail: string | null; at: string } | null };
type Delivery = { id: string; type: "call.completed" | "call.analyzed" | "call.deleted"; interactionId: string; clientName: string;
  direction: "inbound" | "outbound"; number: string | null; trigger: string | null; state: "pending" | "delivered" | "dead"; attempts: number;
  lastCode: string | null; createdAt: string; deliveredAt: string | null; deadAt: string | null };
type View = { configured: boolean; fennecOrigin: string | null; capeOrigin: string; clients: Client[]; deliveries: Delivery[];
  counts: { pending: number; delivered: number; dead: number }; savedPeople: number };

const when = (iso: string) => formatDateTime(iso, { zone: true });
const CODE: Record<string, string> = {
  "400": `${CUSTOMERS} couldn’t read it. Check both are up to date.`, "401": `${CUSTOMERS} didn’t accept ${PHONE}’s key: the two shared secrets differ.`,
  "403": `${CUSTOMERS} refused this organisation. Check the ${CUSTOMERS} organisation above.`, "404": `${CUSTOMERS} has no ${PHONE} link at this address.`,
  "413": `Too large for ${CUSTOMERS}.`, "422": `${CUSTOMERS} couldn’t use it.`, timeout: `${CUSTOMERS} didn’t answer within 10 seconds.`,
  network: `Couldn’t reach ${CUSTOMERS}.`, link_off: "Sending was switched off before it went.", not_configured: `This server is no longer linked to ${CUSTOMERS}.`,
  not_sendable: `${CUSTOMERS} can’t take this call as ${PHONE} has it.`,
  gone: `${PHONE} deleted this call before it went.`, waiting_completed: "Waiting for the call itself to go first.", worker_crashed: `${PHONE} stopped while sending it.`,
};
function codeWords(code: string | null): string | null {
  if (!code || code.startsWith("2")) return null;
  return CODE[code] ?? (code.startsWith("5") ? `${CUSTOMERS} had a problem. ${PHONE} tries again.` : `${CUSTOMERS} answered ${code}.`);
}

export default function Fennec() {
  const resource = useResource<View>("/api/admin/fennec");
  const view = resource.data;
  const { setup } = useInAdmin();
  if (!view) return <Loading resource={resource} />;
  return <>
    <NotTaken view={view} onChanged={resource.setData} />
    <SettingsSection title={`${CUSTOMERS}, your CRM`} description={view.configured ? `Connected. Each call you send puts who called, the outcome and notes, the recording, and the transcript on the person’s record in ${CUSTOMERS}.`
      : "Not yet. The link is set up once for the whole server; until then no call goes anywhere."}
      actions={<Chip tone={view.configured ? "success" : "warning"}>{view.configured ? "Connected" : "Not connected"}</Chip>}>
      {view.configured ? <div className={styles.stack}>
        <p className={own.where}>{CUSTOMERS} is at <code>{view.fennecOrigin}</code>. It plays recordings from <code>{view.capeOrigin}</code>.</p>
        {/*
         * The link only puts Cape's calls on Fennec's timelines. Making Cape the dialler behind Fennec's call buttons is Fennec's
         * own switch, which nothing here can see.
         */}
        <p className={own.where} data-fennec-dial>To make {CUSTOMERS}’ own call buttons call through {PHONE}, switch on <b>Call with Cape</b> for {CUSTOMERS} in Foxden Admin, under {setup
          ? <a href={new URL("/products/fennec", setup).href} target="_blank" rel="noreferrer">Server › Products › Fennec</a> : "Server › Products › Fennec"}.</p>
      </div> : setup
        ? <p className={own.where}>Foxden Admin lists the links that are missing and how to fix each. <a className={buttonClass({ size: "sm" })} href={setup} target="_blank" rel="noreferrer">{SERVER_SETUP_COPY.link}</a></p>
        : <p className={own.where}>Whoever runs the server sets <code>CAPE_FENNEC_SECRET</code> (the same value {CUSTOMERS} has) and the {CUSTOMERS} address (<code>FENNEC_ORIGIN</code> or <code>CODEFOX_APEX</code>), then restarts {PHONE} with <code>foxden restart --product cape</code>. Or runs <code>foxden link set</code>, which does both.</p>}
    </SettingsSection>
    <SavedPeople view={view} onChanged={resource.setData} />
    {view.clients.filter(client => view.configured || client.enabled).map(client => <ClientLink key={client.id} client={client} configured={view.configured} only={view.clients.length === 1} onSaved={resource.setData} />)}
  </>;
}

function ClientLink({ client, configured, only, onSaved }: { client: Client; configured: boolean; only: boolean; onSaved: (v: View) => void }) {
  const [test, setTest] = useState(client.test);
  const [testing, setTesting] = useState(false);
  async function runTest() {
    setTesting(true);
    try { const r = await request<{ ok: boolean; detail: string }>(`/api/admin/fennec/${encodeURIComponent(client.id)}/test`, "POST");
      setTest({ ok: r.ok, detail: r.detail, at: new Date().toISOString() });
      toast(r.ok ? `${CUSTOMERS} answered` : `${CUSTOMERS} didn’t answer`, { tone: r.ok ? "success" : "danger", description: r.detail }); }
    catch (failure) { toastFailure("Connection not tested", failure); }
    finally { setTesting(false); }
  }
  return <Editor<{ enabled: boolean; orgId: string }> title={only ? `Send calls to ${CUSTOMERS}` : `Send ${client.name}’s calls to ${CUSTOMERS}`}
    description="Only calls that end after you switch this on are sent."
    initial={{ enabled: client.enabled, orgId: client.orgId }}
    save={async draft => { const v = await request<View>(`/api/admin/fennec/${encodeURIComponent(client.id)}`, "PUT", { enabled: draft.enabled, orgId: draft.orgId.trim() });
      onSaved(v); const saved = v.clients.find(c => c.id === client.id)!; return { enabled: saved.enabled, orgId: saved.orgId }; }}
    // The test is a signed contact lookup (`lib/fennec/lookup.ts`): it proves Fennec's address and the shared secret, never the organisation.
    extraActions={<button type="button" className="fx-btn" disabled={!configured || testing} title={!configured ? `Connect this server to ${CUSTOMERS} first` : undefined} onClick={() => void runTest()}>{testing ? "Testing…" : "Test connection"}</button>}>
    {(draft, set) => <>
      <Switch label={only ? `Send calls to ${CUSTOMERS}` : `Send ${client.name}’s calls to ${CUSTOMERS}`} checked={draft.enabled} disabled={!configured && !draft.enabled}
        description={!configured && !draft.enabled ? `Connect this server to ${CUSTOMERS} first (see above).`
          : client.enabled && client.enabledAt ? (configured ? `On since ${when(client.enabledAt)}.` : `On, but nothing is sent: this server isn’t connected to ${CUSTOMERS}.`) : undefined}
        onChange={e => set({ ...draft, enabled: e.target.checked })} />
      {/* Fennec answers nothing that names its org, so Test connection can't learn it. */}
      <Field name="orgId" label={`${CUSTOMERS} organisation`} width="medium" hint={`Filled in for you from this server’s sign-in domain: org_ and the domain with dots as underscores (example.com is org_example_com). ${CUSTOMERS} refuses calls for any other organisation, and Test connection can’t check this.`}>
        {props => <input {...props} className="fx-input" required maxLength={120} autoComplete="off" spellCheck={false} value={draft.orgId}
          onChange={e => set({ ...draft, orgId: e.target.value })} />}</Field>
      {test && <p className={styles.muted} data-ok={test.ok ? "yes" : "no"} data-fennec-test>Last tested {when(test.at)}: {CUSTOMERS} {test.ok ? "answered." : "didn’t answer."}</p>}
    </>}
  </Editor>;
}

/** The people Cape saved before the link are offered to Fennec by a manager's press, never on their own. */
function SavedPeople({ view, onChanged }: { view: View; onChanged: (v: View) => void }) {
  const [busy, setBusy] = useState(false);
  if (!view.configured || !view.savedPeople) return null;
  const many = view.savedPeople === 1 ? "one person" : `${view.savedPeople} people`;
  async function offer() {
    setBusy(true);
    try {
      const r = await request<{ added: number; known: number; left: number; view: View }>("/api/admin/fennec/contacts", "POST");
      onChanged(r.view);
      toast(r.added ? `Added ${r.added === 1 ? "one person" : `${r.added} people`} to ${CUSTOMERS}` : `${CUSTOMERS} already had them all`, { tone: "success",
        description: [r.known && r.added ? `${CUSTOMERS} already had ${r.known}.` : null, r.left ? `${r.left} still to add: press again.` : null].filter(Boolean).join(" ") || undefined });
    } catch (failure) { toastFailure(`Not added to ${CUSTOMERS}`, failure); await request<View>("/api/admin/fennec").then(onChanged, () => undefined); }
    finally { setBusy(false); }
  }
  return <Alert tone="info" live="off" title={`${PHONE} saved ${many} that ${CUSTOMERS} has not been offered`} data-saved-people
    action={<Button size="sm" loading={busy} onClick={() => void offer()}>Add to {CUSTOMERS}</Button>}>
    Your people are kept in {CUSTOMERS} now, so {PHONE} shows no Contacts page. Adding them changes nobody {CUSTOMERS} already has, and {PHONE} keeps its saved names.</Alert>;
}

function NotTaken({ view, onChanged }: { view: View; onChanged: (v: View) => void }) {
  const [busy, setBusy] = useState(false);
  const dead = view.deliveries.filter(d => d.state === "dead");
  if (!view.counts.dead || !dead.length) return null;
  // Sending again where nothing can go only fails again (`not_configured`, `link_off`).
  const able = dead.filter(d => view.configured && view.clients.find(c => c.name === d.clientName)?.enabled !== false);
  async function again() {
    setBusy(true);
    try { let next = view; for (const d of able) next = await request<View>(`/api/admin/fennec/deliveries/${encodeURIComponent(d.id)}/resend`, "POST"); onChanged(next); toast(`Sent to ${CUSTOMERS} again`, { tone: "success" }); }
    catch (failure) { toastFailure("Not sent again", failure, error => error instanceof ApiError && error.code === "gone" ? `${PHONE} has deleted one of these calls since, so there is nothing left to send.` : errorMessage(error));
      await request<View>("/api/admin/fennec").then(onChanged, () => undefined); }
    finally { setBusy(false); }
  }
  return <Alert tone="warning" live="off" title={`${CUSTOMERS} didn’t take ${view.counts.dead === 1 ? "one call" : `${view.counts.dead} calls`}`}
    action={able.length ? <Button size="sm" loading={busy} onClick={() => void again()}>Send again</Button> : undefined}>
    {codeWords(dead[0].lastCode) ?? `${CUSTOMERS} didn’t say why.`}{!able.length && " They can be sent again once sending is on."}</Alert>;
}
