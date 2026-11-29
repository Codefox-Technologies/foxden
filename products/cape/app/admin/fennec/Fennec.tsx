"use client";
import { useState } from "react";
import AdminPage from "../AdminPage";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Alert } from "@/packages/brand/react/Notice";
import { buttonClass, Chip } from "@/packages/brand/react/controls";
import { Checkbox } from "@/packages/brand/react/Choice";
import { SERVER_SETUP_COPY } from "@codefox/shared/access";
import { Table, THead, TBody, Tr, Th, Td } from "@/packages/brand/react/Table";
import { EmptyState } from "../../components/States";
import { ApiError, Editor, errorMessage, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { Readout } from "../Instruments";
import { useInAdmin } from "../InAdmin";
import styles from "../Admin.module.css";
import own from "./Fennec.module.css";
import { formatDateTime } from "@codefox/shared/format/index.ts";

/**
 * Plan 06 P1 (stage 9): Settings → Fennec. A client switched on sends every call to Fennec — the number, the agent, the
 * outcome and note from wrap-up, a recording Fennec plays from Cape, then the transcript and summary. Nothing goes until
 * this server has the pair secret AND an admin switches the client on, and only calls that end after that. A delivery
 * Fennec refused, or that ran out of retries, waits here for Send again.
 */
type Client = { id: string; name: string; enabled: boolean; orgId: string; enabledAt: string | null; updatedAt: string | null;
  test: { ok: boolean; detail: string | null; at: string } | null };
type Delivery = { id: string; type: "call.completed" | "call.analyzed" | "call.deleted"; interactionId: string; clientName: string;
  direction: "inbound" | "outbound"; number: string | null; trigger: string | null; state: "pending" | "delivered" | "dead"; attempts: number;
  lastCode: string | null; createdAt: string; deliveredAt: string | null; deadAt: string | null };
type View = { configured: boolean; fennecOrigin: string | null; capeOrigin: string; clients: Client[]; deliveries: Delivery[];
  counts: { pending: number; delivered: number; dead: number } };

const when = (iso: string) => formatDateTime(iso, { zone: true });
const TYPE: Record<Delivery["type"], string> = { "call.completed": "Call", "call.analyzed": "Transcript and summary", "call.deleted": "Deletion" };
const TRIGGER: Record<string, string> = { "wrap-up": "after wrap-up", unanswered: "not answered", missed: "missed", "no-wrap-up": "no wrap-up after an hour" };
const CODE: Record<string, string> = {
  "400": "Fennec refused it as malformed (400). Check both are up to date.", "401": "Fennec refused the signature (401): the two secrets differ.",
  "403": "Fennec refused this org id (403). Check the org id above.", "404": "Fennec has no Cape link at this address (404).",
  "413": "Too large for Fennec (413).", "422": "Fennec couldn't use it (422).", timeout: "Fennec didn't answer within 10 seconds.",
  network: "Couldn't reach Fennec.", link_off: "The client was switched off before it went.", not_configured: "This server has no Fennec secret any more.",
  gone: "Cape deleted this call's data before it went.", waiting_completed: "Waiting for its call to be taken first.", worker_crashed: "Cape stopped while sending it.",
};
const RESEND_REFUSED: Record<string, string> = {
  gone: "Cape has deleted this call’s data since, so there is nothing left to send.",
  not_dead: "This one is already on its way or in Fennec. The list has been refreshed.",
};
function codeWords(code: string | null): string | null {
  if (!code || code.startsWith("2")) return null;
  return CODE[code] ?? (code.startsWith("5") ? `Fennec failed (${code}). Cape tries again.` : `Fennec answered ${code}.`);
}

export default function Fennec() {
  const resource = useResource<View>("/api/admin/fennec");
  const view = resource.data;
  const head = { title: "Fennec", description: "Send each client's calls to Fennec, your CRM: who called, the outcome and note from wrap-up, a recording that plays from Cape, then the transcript and summary. Everyone who uses Fennec can read them there. A Cape set up on a server already linked to Fennec sends its first client’s calls from the first day; switch a client off here.",
    scope: view && <Readout tone={view.counts.dead ? "warn" : view.counts.delivered ? "on" : undefined} value={view.counts.delivered}
      label={view.counts.delivered === 1 ? "call in Fennec" : "calls in Fennec"} detail={view.counts.dead ? `${view.counts.dead} not taken` : view.counts.pending ? `${view.counts.pending} on the way` : undefined} /> };
  // The link between two products is the server's fact. With Codefox Admin connected, its setup page lists the links
  // that are missing and the command that fixes each, so the alert leads there; running alone, it names the keys to set.
  const { setup } = useInAdmin();
  if (!view) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  return <AdminPage {...head}>
    {view.configured
      ? <>
        <p className={own.where}>Fennec is at <code>{view.fennecOrigin}</code>. It plays recordings from <code>{view.capeOrigin}</code>.</p>
        {/* The link only puts Cape's calls on Fennec's timelines. Making
            Cape the dialler behind Fennec's call buttons is Fennec's own switch, off by default, which nothing here can see. */}
        <p className={own.where} data-fennec-dial>Fennec’s own call buttons stay as they are until <b>Call with Cape</b> is switched on for Fennec in Foxden Admin, under {setup
          ? <a href={new URL("/products/fennec", setup).href} target="_blank" rel="noreferrer">Server › Products › Fennec</a> : "Server, Products, Fennec"}.</p>
      </>
      : <Alert className={own.notLinked} tone="warning" live="off" title={<h2 className={own.alertTitle}>This server isn’t linked to Fennec yet</h2>}
        action={setup ? <a className={buttonClass({ size: "sm" })} href={setup} target="_blank" rel="noreferrer">{SERVER_SETUP_COPY.link}</a> : undefined}>
        {setup ? <>The links between products are set up once for the whole server. Codefox Admin lists the ones that are missing and the command that fixes each. Until then no call goes anywhere.</>
          : <>Set <code>CAPE_FENNEC_SECRET</code> (the same value Fennec has) and Fennec’s address (<code>FENNEC_ORIGIN</code>, or <code>CODEFOX_APEX</code>) on this server and restart Cape (<code>foxden restart --product cape</code>), or run <code>foxden link set</code>, which does both. Until then no call goes anywhere.</>}
      </Alert>}
    {view.clients.map(client => <ClientLink key={client.id} client={client} configured={view.configured} onSaved={resource.setData} />)}
    <Deliveries view={view} onChanged={resource.setData} />
  </AdminPage>;
}

function ClientLink({ client, configured, onSaved }: { client: Client; configured: boolean; onSaved: (v: View) => void }) {
  const [test, setTest] = useState(client.test);
  const [testing, setTesting] = useState(false);
  // CC-32: the test answers with a toast; the line under the form keeps only when it last ran and what it found.
  async function runTest() {
    setTesting(true);
    try { const r = await request<{ ok: boolean; detail: string }>(`/api/admin/fennec/${encodeURIComponent(client.id)}/test`, "POST");
      setTest({ ok: r.ok, detail: r.detail, at: new Date().toISOString() });
      toast(r.ok ? "Connected to Fennec" : "Not connected to Fennec", { tone: r.ok ? "success" : "danger", description: r.detail }); }
    catch (failure) { toastFailure("Connection not tested", failure); }
    finally { setTesting(false); }
  }
  return <Editor<{ enabled: boolean; orgId: string }> title={`Fennec for ${client.name}`} heading={client.name}
    initial={{ enabled: client.enabled, orgId: client.orgId }} submitLabel={`Save for ${client.name}`}
    save={async draft => { const v = await request<View>(`/api/admin/fennec/${encodeURIComponent(client.id)}`, "PUT", { enabled: draft.enabled, orgId: draft.orgId.trim() });
      onSaved(v); const saved = v.clients.find(c => c.id === client.id)!; return { enabled: saved.enabled, orgId: saved.orgId }; }}
    // The test is a signed contact lookup (`lib/fennec/lookup.ts`): it proves Fennec's address and the shared secret, and
    // never the org id — Fennec checks that only on the calls it receives. It said "checks the saved org id" before.
    extraActions={<button type="button" className="fx-btn" disabled={!configured || testing} onClick={() => void runTest()}>{testing ? "Testing…" : "Test connection"}</button>}>
    {(draft, set) => <>
      <Checkbox label={`Send ${client.name}’s calls to Fennec`} checked={draft.enabled} disabled={!configured && !draft.enabled}
        onChange={e => set({ ...draft, enabled: e.target.checked })} />
      {/* A link left on while the server's half went away sends nothing (`activeLink`): it says so, not "on since". */}
      {client.enabled && client.enabledAt && (configured
        ? <p className={styles.muted}>On since {when(client.enabledAt)}. Calls that end from then on go to Fennec; earlier ones don’t.</p>
        : <p className={styles.muted}>Switched on, but nothing is sent: this server isn’t linked to Fennec (see above).</p>)}
      {/* Fennec answers nothing that names its org, so Test connection can't learn it. Fennec's org is
          org_ and its first sign-in domain (`orgIdForDomain`), the field is filled in from this server's own, which foxden
          init gives both, and the hint says where to read Fennec's when the two differ or this server has none. */}
      <Field name="orgId" label="Fennec org id" width="medium" hint="org_ and Fennec’s first sign-in domain, dots as underscores (example.com is org_example_com). Filled in from this server’s sign-in domain; to read Fennec’s, run foxden config get ALLOWED_EMAIL_DOMAINS --product fennec. Fennec refuses calls for any other org, and Test connection can’t check it.">

        {props => <input {...props} className="fx-input" required maxLength={120} autoComplete="off" spellCheck={false} value={draft.orgId}
          onChange={e => set({ ...draft, orgId: e.target.value })} />}</Field>
      {test && <p className={styles.muted} data-ok={test.ok ? "yes" : "no"} data-fennec-test>Last tested {when(test.at)}: {test.ok ? "connected." : "not connected."}</p>}
    </>}
  </Editor>;
}

function Deliveries({ view, onChanged }: { view: View; onChanged: (v: View) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  async function again(d: Delivery) {
    setBusy(d.id);
    try { onChanged(await request<View>(`/api/admin/fennec/deliveries/${encodeURIComponent(d.id)}/resend`, "POST")); toast("Sent to Fennec again", { tone: "success" }); }
    catch (failure) {
      // The route's two 409s, in words (they read "That change wasn't made" before).
      toastFailure("Not sent again", failure, error => (error instanceof ApiError && RESEND_REFUSED[error.code]) || errorMessage(error));
    }
    finally { setBusy(null); }
  }
  // Sending again where nothing can go only dies again (`not_configured`, `link_off`): say why instead of offering it.
  const blocked = (d: Delivery) => !view.configured ? "Send again once this server is linked to Fennec."
    : view.clients.find(c => c.name === d.clientName)?.enabled === false ? `Switch ${d.clientName}’s link on above to send it again.` : null;
  return <div className={styles.stack}>
    <SectionHead title="Deliveries" count={view.deliveries.length} />
    {view.deliveries.length === 0 && <EmptyState headingLevel={3} title="Nothing sent yet." hint="Once a client is on, each call appears here when it settles." />}
    {view.deliveries.length > 0 && <Table stack caption="Deliveries to Fennec"><THead><Tr><Th>Call</Th><Th>What was sent</Th><Th>State</Th></Tr></THead>
      <TBody>{view.deliveries.map(d => {
        const why = codeWords(d.lastCode);
        return <Tr key={d.id} data-state={d.state}>
          <Td><span className={styles.mono}>{d.number ?? (d.direction === "inbound" ? "Withheld number" : "Unknown number")}</span></Td>
          <Td>{TYPE[d.type]} · {d.direction === "inbound" ? "inbound" : "outbound"}{d.trigger ? `, ${TRIGGER[d.trigger] ?? d.trigger}` : ""} · {d.clientName} · {when(d.createdAt)}
            {why && <span className={own.why}>{why}</span>}</Td>
          <Td><span className={styles.row}>
            {d.state === "delivered" ? <Chip tone="success">In Fennec</Chip>
              : d.state === "dead" ? <Chip tone="danger">Not taken</Chip>
              : <Chip tone="quiet">{d.attempts ? `Retrying (${d.attempts})` : "On the way"}</Chip>}
            {d.state === "dead" && (blocked(d) ? <span className={own.why}>{blocked(d)}</span>
              : <button type="button" className="fx-btn fx-btn-sm" disabled={busy === d.id} onClick={() => void again(d)}>{busy === d.id ? "Sending…" : "Send again"}</button>)}
          </span></Td>
        </Tr>;
      })}</TBody></Table>}
  </div>;
}
