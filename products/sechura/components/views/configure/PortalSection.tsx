"use client";

import { Loading, SkeletonText } from "@/packages/brand/react/Skeleton";
import { LoadFailed } from "@/components/views/ViewStates";
import { attempt } from "@/lib/ui/attempt";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Eye, EyeOff, Globe, Info, Lock, Palette } from "lucide-react";
import { Dialog, DialogContent, DrawerHeader, useConfirm } from "@/packages/brand/react/Dialog";
import type { Condition } from "@/lib/core/query/ast";
import type { ObjectTypeDef } from "@/lib/core/types";
import type { BoardPageData } from "@/lib/ui/board-data";
import type { PortalSettingsView } from "@/lib/ui/portal-settings";
import type { ClientAction } from "@/lib/portal/client-actions";
import { composeRules, parseRules, type RuleSet } from "@/lib/ui/filter-rules";
import { isCalculated } from "@/lib/ui/field-kinds";
import { kindLabel } from "@/lib/ui/board-builder";
import { boardClientContactsAction, inviteBoardClientContactAction, portalSettingsAction } from "@/app/(work)/configure-actions";
import { Segmented } from "@/packages/brand/react/Filter";
import { Select } from "@/components/ui/Select";
import { ICON_SM } from "@/components/ui/icons";
import { FilterBody } from "./ToolbarPanels";
import { useConfigure } from "./useConfigure";

const PortalPreview = dynamic(() => import("./PortalPreview").then((m) => m.PortalPreview), { ssr: false });
const PortalLayout = dynamic(() => import("./PortalLayout").then((m) => m.PortalLayout), { ssr: false });

/**
 * Every change is one `set_board_portal` change set: the owner (or an admin on a shared board) applies at once
 * with Undo, anyone else proposes. Toggles land optimistically and go out together after a short pause, so a
 * burst of clicks is one change and one rebuild of the portal's copy.
 */
type Patch = { enabled?: boolean; exposure?: Condition | null; fields?: string[]; actions?: ClientAction[]; requestForm?: string | null; layout?: Record<string, unknown> };

const ACTIONS: Array<{ id: ClientAction; label: string; hint: string }> = [
  { id: "comment", label: "Comment", hint: "Write in each record's conversation" },
  { id: "upload", label: "Upload files", hint: "Add files to file fields they see, and to their messages" },
  { id: "approve", label: "Approve", hint: "Answer approvals that ask them" },
  { id: "request", label: "Raise requests", hint: "Create a record through a form" },
  { id: "follow", label: "Follow", hint: "Hear about new messages and status changes, in the portal and by email" },
];
const ALL: Condition = { all: [] };
const FLUSH_MS = 600;

function Switch({ on, label, onChange, disabled }: { on: boolean; label: string; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
      className="sx-switch" onClick={() => onChange(!on)}><span className="sx-switch-knob" aria-hidden /></button>
  );
}

/** Asked for when wanted, because it needs a recent sign-in. */
function ClientPeople({ board }: { board: string }) {
  const [people, setPeople] = useState<Array<{ id: string; name: string; active: boolean }> | null>(null);
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const show = async () => {
    setBusy(true);
    const r = await attempt(boardClientContactsAction({ board }));
    setBusy(false);
    if (r.ok && r.data) { setPeople(r.data); setError(null); } else setError(r.error ?? "The client's people can't be read.");
  };
  const invite = async (id: string) => {
    setBusy(true);
    const r = await attempt(inviteBoardClientContactAction({ contact: id }));
    setBusy(false);
    if (r.ok) { setSent((x) => new Set(x).add(id)); setError(null); } else setError(r.error ?? "The invitation wasn't sent.");
  };
  return (
    <>
      {!people ? <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void show()}>Invite their people</button>
        : !people.length ? <p className="sx-panel-note">Nobody is added at this client yet. A manager adds people under Settings, Client accounts.</p> : (
        <ul className="sx-portal-actions" aria-label="People at this client">
          {people.map((p) => (
            <li key={p.id} className="sx-portal-field">
              <span className="sx-portal-field-name">{p.name}{!p.active && <span className="sx-portal-field-kind">Deactivated</span>}</span>
              {p.active && (sent.has(p.id) ? <span className="sx-panel-note" role="status">Invitation sent</span>
                : <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={() => void invite(p.id)}>Send invitation</button>)}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="sx-labels-error" role="alert">{error}</p>}
    </>
  );
}

const modeOf = (exposure: Condition | null): "none" | "all" | "where" =>
  exposure === null ? "none" : "all" in exposure && Array.isArray(exposure.all) && exposure.all.length === 0 ? "all" : "where";

export function PortalSection({ data }: { data: BoardPageData }) {
  const { board, defs } = data;
  const { change, undo, instant } = useConfigure();
  const ask = useConfirm();
  const [server, setServer] = useState<PortalSettingsView | null>(null);
  const [local, setLocal] = useState<PortalSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rules, setRules] = useState<RuleSet>(() => parseRules(null));
  const [preview, setPreview] = useState(false);
  const [query, setQuery] = useState("");
  const [layoutOpen, setLayoutOpen] = useState(false);
  // What the last change did, with its Undo, here in the drawer (a toast's Undo sits under the modal drawer).
  const [saved, setSaved] = useState<{ summary: string; undo?: () => void; notes?: string[] } | null>(null);
  const pending = useRef<Patch>({});
  /** Sends waiting or on their way (see `send`). */
  const queued = useRef(0);
  /** The layout as the pending patch leaves it (what the drawer shows until the server answers). */
  const pendingLayout = useRef<PortalSettingsView["layout"]>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const serverRef = useRef<PortalSettingsView | null>(null);

  const load = useCallback(async () => {
    const r = await attempt(portalSettingsAction({ board: board.key }));
    if (!r.ok || !r.data) return setError(r.error ?? "The client portal settings can't be read.");
    serverRef.current = r.data;
    setServer(r.data);
    // Anything changed since the last send and not sent yet stays on screen; so does everything while a later send
    // is still queued behind this one (what's on screen is newer than this answer).
    const p = pending.current;
    const data = r.data;
    if (queued.current > 1) return setLocal((cur) => (cur ? { ...data, enabled: cur.enabled, fields: cur.fields, actions: cur.actions, layout: cur.layout } : data));
    setLocal({ ...r.data, ...(p.enabled !== undefined ? { enabled: p.enabled } : {}), ...(p.fields ? { fields: p.fields } : {}), ...(p.actions ? { actions: p.actions } : {}),
      ...(p.layout ? { layout: pendingLayout.current } : {}) });
    setRules(parseRules(r.data.records.condition));
  }, [board.key]);
  useEffect(() => { void load(); }, [load]);
  // While the portal's copy is rebuilt, look again shortly (clients see "being updated" meanwhile).
  useEffect(() => {
    if (!server?.updating) return;
    const t = setTimeout(() => void load(), 2500);
    return () => clearTimeout(t);
  }, [server, load]);

  /** An undo of an undo isn't offered. */
  const undoIt = useCallback(async (revision: number, summary: string) => {
    setError(null);
    setSaved(null);
    const out = await undo(revision, summary, { quiet: true, silent: true });
    if (out.status === "error") setError(out.error ?? "That couldn't be undone.");
    else if (out.status === "applied") setSaved({ summary: `Undone: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}` });
    await load();
  }, [undo, load]);

  const sendNow = useCallback(async (patch: Patch, summary: string, before: PortalSettingsView) => {
    setError(null);
    setSaved(null);
    const out = await change([{ op: "set_board_portal", board: board.key, set: patch }], { summary, quiet: true, silent: true });
    if (out.status === "error") { setError(out.error ?? "That didn't go through."); setLocal(before); setRules(parseRules(before.records.condition)); return; }
    const revision = out.revision;
    if (out.status === "applied") setSaved({ summary, undo: revision ? () => void undoIt(revision, summary) : undefined });
    await load();
  }, [board.key, change, load, undoIt]);
  /**
   * One send at a time, in the order they were made: a part goes whole, so two sends crossing would leave the
   * earlier one standing.
   */
  const sendQueue = useRef<Promise<void>>(Promise.resolve());
  const send = useCallback((patch: Patch, summary: string, before: PortalSettingsView) => {
    queued.current += 1;
    sendQueue.current = sendQueue.current.then(() => sendNow(patch, summary, before)).finally(() => { queued.current -= 1; });
    return sendQueue.current;
  }, [sendNow]);

  /** The one client the board is for: a change of its own, since it says what becomes of the board's records. */
  const setClient = async (key: string | null, giveUnassigned = false) => {
    const from = serverRef.current;
    if (!from) return;
    const name = from.accounts?.find((a) => a.key === key)?.name;
    const opens = !key && from.enabled && from.actions.includes("request") && !!from.requestForm;
    if (opens && !(await ask({ title: "Show this board to every client?", message: "It takes client requests, so every client will see its name and can ask for things on it.", confirmLabel: "Show it" }))) return;
    if (timer.current) flush();
    await sendQueue.current;
    setError(null);
    setSaved(null);
    const summary = giveUnassigned ? `Records without a client given to ${name}` : name ? `Board set for ${name}` : "Board set for no one client";
    const out = await change([{ op: "set_board_client", board: board.key, client: key, ...(opens ? { openToAll: true } : {}), ...(giveUnassigned ? { giveUnassigned: true } : {}) }], { summary, quiet: true, silent: true });
    if (out.status === "error") setError(out.error ?? "That didn't go through.");
    const revision = out.revision;
    if (out.status === "applied") setSaved({ summary, undo: revision && !giveUnassigned ? () => void undoIt(revision, summary) : undefined, notes: out.records });
    await load();
  };

  const summaries = useRef<string[]>([]);
  const flush = () => {
    const p = pending.current;
    pending.current = {};
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const said = [...new Set(summaries.current)];
    summaries.current = [];
    if (Object.keys(p).length && serverRef.current) void send(p, summaryOf(p, defs, said), serverRef.current);
  };
  const stage = (patch: Patch, next: Partial<PortalSettingsView>, now = false) => {
    if (!local) return;
    setLocal({ ...local, ...next });
    // Layout parts sent together are one patch: each part its own key.
    pending.current = { ...pending.current, ...patch, ...(patch.layout ? { layout: { ...pending.current.layout, ...patch.layout } } : {}) };
    if (patch.layout) pendingLayout.current = next.layout ?? null;
    if (timer.current) clearTimeout(timer.current);
    if (now) flush(); else timer.current = setTimeout(flush, FLUSH_MS);
  };
  // Closing the drawer mid-pause still sends what was changed.
  useEffect(() => () => { if (timer.current) flush(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const fieldsShown = useMemo(() => (local?.options ?? []).filter((f) => !query || f.name.toLowerCase().includes(query.toLowerCase())), [local?.options, query]);
  // A records rule reads the record's own plain fields, never a calculation or a link.
  const ruleDefs = useMemo<ObjectTypeDef>(() => ({ ...defs, fields: defs.fields.filter((f) => !isCalculated(f)) }), [defs]);

  if (!local) {
    return (
      <section className="sx-settings-block sx-portal" aria-labelledby="portal-h" id="client-portal">
        <h3 id="portal-h" className="sx-settings-h">Client portal</h3>
        {error ? <LoadFailed onRetry={() => { setError(null); void load(); }}>{error}</LoadFailed> : <Loading label="Loading the client portal settings"><SkeletonText lines={3} /></Loading>}
      </section>
    );
  }
  const s = local;
  const verbOf = instant.board ? "" : "Your changes go to the board's owner or a manager to approve. ";
  const on = s.enabled;
  const ruleChanged = JSON.stringify(composeRules(rules)) !== JSON.stringify(server?.records.condition ?? null);

  return (
    <section className="sx-settings-block sx-portal" aria-labelledby="portal-h" id="client-portal">
      <div className="sx-portal-head">
        <span className="sx-portal-icon" aria-hidden><Globe size={16} strokeWidth={1.75} /></span>
        <div className="sx-portal-titles">
          <h3 id="portal-h" className="sx-settings-h">Client portal</h3>
          <p className="sx-panel-note">{on ? "Clients see this board in your portal, as below." : "Show this board's work to your clients, in your branded portal."}</p>
        </div>
        <Switch on={on} label="Show this board in the client portal"
          onChange={(v) => {
            // A board's first time in the portal: clients may talk and follow; records and fields stay theirs to pick.
            const first = v && !s.actions.length && !s.reference && s.records.mode === "none" && !s.fields.length;
            const patch: Patch = first ? { enabled: v, actions: ["comment", "follow"] } : { enabled: v };
            stage(patch, patch as Partial<PortalSettingsView>, true);
          }} />
      </div>

      {!s.portalOn && (
        <p className="sx-portal-note" role="note"><Info {...ICON_SM} aria-hidden />
          <span>The client portal is off for the workspace, so nobody sees this yet. {s.admin ? <Link href="/settings/portal">Turn it on in Settings</Link> : "A manager turns it on in Settings."}</span>
        </p>
      )}
      {verbOf && <p className="sx-panel-note">{verbOf}</p>}

      {on && (
        <>
          <div className="sx-portal-look">
            <span className="sx-portal-field-name">How clients see it
              <span className="sx-portal-field-kind">{s.layout ? "Laid out for your clients" : "The board's own names and the portal's first layout"}: names, columns, cards and the record page.</span>
            </span>
            <button type="button" className="fx-btn fx-btn-sm" onClick={() => setLayoutOpen(true)}><Palette {...ICON_SM} aria-hidden />Customise</button>
          </div>
          {s.accounts && !s.reference && (
            <fieldset className="sx-portal-group">
              <legend className="sx-perm-legend">Who this board is for</legend>
              <p className="sx-panel-note">{s.client ? `Only ${s.client.name} sees this board. New records on it belong to them and stay hidden until someone shows them.` : "Set one client, and no other client sees this board or its name."}</p>
              {!s.admin ? <p className="sx-panel-note">{s.client ? "" : "No one client yet. "}A manager sets this.</p> : <Select label="Who this board is for" value={s.client?.key ?? ""} options={[{ id: "", label: "No one client" }, ...s.accounts.map((a) => ({ id: a.key, label: a.name }))]}
                onChange={(k) => { if (k !== (s.client?.key ?? "")) void setClient(k || null); }} />}
              {s.client && s.client.hidden > 0 && <p className="sx-portal-note"><EyeOff {...ICON_SM} aria-hidden /><span>{s.client.hidden === 1 ? "1 record is" : `${s.client.hidden.toLocaleString("en-GB")} records are`} hidden from {s.client.name}.{s.client.may ? " Select records in a table to show them together, or open one and change its Client line." : ""}</span></p>}
              {s.client && s.unassigned > 0 && s.admin && <button type="button" className="fx-btn fx-btn-sm" onClick={() => void setClient(s.client!.key, true)}>Give {s.client.name} the {s.unassigned === 1 ? "record" : `${s.unassigned.toLocaleString("en-GB")} records`} with no client</button>}
              {s.client?.may && <ClientPeople key={s.client.id} board={board.key} />}
            </fieldset>
          )}
          <fieldset className="sx-portal-group">
            <legend className="sx-perm-legend">Which records clients see</legend>
            <p className="sx-panel-note">Only ever records of their own account.</p>
            {s.records.locked ? (
              <p className="sx-portal-note"><Lock {...ICON_SM} aria-hidden /><span>A rule that reads a field you can't see decides this. Someone who can see it changes it.</span></p>
            ) : (
              <>
                <Segmented size="sm" label="Which records clients see" value={s.records.mode}
                  options={[{ value: "none", label: "None yet" }, { value: "all", label: "All of theirs" }, { value: "where", label: "Only some" }]}
                  onValueChange={(v) => {
                    const mode = v as "none" | "all" | "where";
                    if (mode === "where") return setLocal({ ...s, records: { ...s.records, mode } });
                    stage({ exposure: mode === "all" ? ALL : null }, { records: { mode, condition: null, locked: false } });
                  }} />
                {s.records.mode === "where" && (
                  <div className="sx-portal-rules">
                    <FilterBody defs={ruleDefs} people={data.people} set={rules} update={setRules} title="Show clients the records where" bindings={false} />
                    <div className="sx-settings-foot">
                      <button type="button" className="fx-btn fx-btn-primary fx-btn-sm" disabled={!ruleChanged || !composeRules(rules)}
                        onClick={() => { const c = composeRules(rules); if (c) stage({ exposure: c }, { records: { mode: "where", condition: c, locked: false } }, true); }}>
                        {instant.board ? "Save rule" : "Propose rule"}
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </fieldset>

          <fieldset className="sx-portal-group">
            <legend className="sx-perm-legend">Fields clients see</legend>
            <p className="sx-panel-note">The title and ID always show. Links show on each record's page.</p>
            {s.options.length > 8 && (
              <input className="fx-input fx-input-sm sx-portal-search" type="search" placeholder="Find a field" aria-label="Find a field" value={query} onChange={(e) => setQuery(e.target.value)} />
            )}
            <ul className="sx-portal-fields" aria-label="Fields clients see">
              {fieldsShown.map((f) => {
                const shown = s.fields.includes(f.key);
                const why = s.blocked[f.key];
                return (
                  <li key={f.key} className="sx-portal-field" data-on={shown || undefined}>
                    <span className="sx-portal-field-name">{f.name}<span className="sx-portal-field-kind">{kindLabel(f.type)}</span>{why && <span className="sx-portal-field-why">{why}</span>}</span>
                    <Switch on={shown} label={`Clients see ${f.name}`} disabled={!!why && !shown}
                      onChange={(v) => { const fields = v ? [...s.fields, f.key] : s.fields.filter((k) => k !== f.key); stage({ fields }, { fields }); }} />
                  </li>
                );
              })}
            </ul>
            {!query && (
              <div className="sx-portal-quick">
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => { const fields = s.options.filter((f) => !s.blocked[f.key]).map((f) => f.key); stage({ fields }, { fields }); }}>Show all</button>
                <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={() => stage({ fields: [] }, { fields: [] })}>Hide all</button>
              </div>
            )}
          </fieldset>

          <fieldset className="sx-portal-group">
            <legend className="sx-perm-legend">What clients can do</legend>
            {s.reference
              ? <p className="sx-panel-note">This board is a catalogue: clients reach its records only through a link, so they can't act on them.</p>
              : (
                <ul className="sx-portal-actions" aria-label="What clients can do">
                  {ACTIONS.map((a) => {
                    const yes = s.actions.includes(a.id);
                    return (
                      <li key={a.id} className="sx-portal-field" data-on={yes || undefined}>
                        <span className="sx-portal-field-name">{a.label}<span className="sx-portal-field-kind">{a.hint}</span></span>
                        <Switch on={yes} label={`Clients can ${a.label.toLowerCase()}`}
                          onChange={(v) => { const actions = v ? [...s.actions, a.id] : s.actions.filter((x) => x !== a.id); stage({ actions }, { actions }); }} />
                      </li>
                    );
                  })}
                </ul>
              )}
            {s.actions.includes("request") && (
              <div className="sx-field-label">Request form
                {s.requestForm && "hidden" in s.requestForm ? (
                  <p className="sx-portal-note"><Lock {...ICON_SM} aria-hidden /><span>A form asking a field you can't see is bound. Someone who can see it changes it.</span></p>
                ) : s.forms.length ? (
                  <>
                    <Select label="Request form" value={s.requestForm && "key" in s.requestForm ? s.requestForm.key : ""} placeholder="Choose a form…"
                      options={s.forms.map((f) => ({ id: f.key, label: f.name }))}
                      onChange={(k) => { const f = s.forms.find((x) => x.key === k); if (f) stage({ requestForm: k }, { requestForm: { key: k, name: f.name } }, true); }} />
                    {(() => {
                      const cur = s.requestForm && "key" in s.requestForm ? s.forms.find((f) => f.key === (s.requestForm as { key: string }).key) : undefined;
                      return cur?.problems.length ? <ul className="sx-portal-problems">{cur.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null;
                    })()}
                  </>
                ) : <p className="sx-panel-note">This board has no shared form yet. Add a Form view, then choose it here.</p>}
              </div>
            )}
          </fieldset>

          {saved?.notes?.map((n) => <p key={n} className="sx-panel-note" role="status">{n}</p>)}
          <div className="sx-portal-foot">
            {saved
              ? <span className="sx-portal-saved" role="status"><Check {...ICON_SM} aria-hidden />{saved.summary}.{saved.undo && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={saved.undo}>Undo</button>}</span>
              : s.updating && <span className="sx-portal-status" role="status">Updating what clients see…</span>}
            <span className="wl-spacer" />
            {s.accounts && (
              <button type="button" className="fx-btn fx-btn-sm" disabled={!s.accounts.length} title={s.accounts.length ? undefined : "There are no client accounts yet"}
                onClick={() => setPreview(true)}><Eye {...ICON_SM} aria-hidden />Preview as a client</button>
            )}
          </div>
        </>
      )}
      {error && <p className="sx-labels-error" role="alert">{error}</p>}
      {preview && s.accounts && <PortalPreview board={board.key} accounts={s.client ? s.accounts.filter((a) => a.id === s.client!.id) : s.accounts} onClose={() => setPreview(false)} />}
      {layoutOpen && on && (
        <Dialog open onClose={() => { if (timer.current) flush(); setLayoutOpen(false); }}>
          <DialogContent variant="drawer" side="right" size="xl" className="sx-portal-look-drawer" aria-label="How clients see it">
            <DrawerHeader title="How clients see it" subtitle={`${board.name} in your client portal`} />
            {verbOf && <p className="sx-panel-note">{verbOf}</p>}
            <PortalLayout s={s} boardKey={board.key} boardName={board.name}
              onLayout={(part, value, next, summary) => { summaries.current.push(summary); stage({ layout: { [part]: value } }, { layout: next }); }} />
            <div className="sx-portal-foot sx-portal-look-foot">
              {saved
                ? <span className="sx-portal-saved" role="status"><Check {...ICON_SM} aria-hidden />{saved.summary}.{saved.undo && <button type="button" className="fx-btn fx-btn-ghost fx-btn-xs" onClick={saved.undo}>Undo</button>}</span>
                : <span className="sx-panel-note">{instant.board ? "Each change is saved as you make it." : "Each change goes to the board's owner or a manager to approve."}</span>}
              {error && <p className="sx-labels-error" role="alert">{error}</p>}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

function summaryOf(p: Patch, defs: ObjectTypeDef, layoutSaid: string[] = []): string {
  const parts: string[] = [];
  if (p.enabled !== undefined) parts.push(p.enabled ? "Showed the board in the client portal" : "Took the board out of the client portal");
  if (p.exposure !== undefined) parts.push(p.exposure === null ? "Clients see none of its records yet" : modeOf(p.exposure) === "all" ? "Clients see all their records" : "Changed which records clients see");
  if (p.fields !== undefined) parts.push(p.fields.length ? `Clients see ${p.fields.length === 1 ? defs.fields.find((f) => f.key === p.fields![0])?.name ?? "1 field" : `${p.fields.length} fields`}` : "Clients see no fields but the title");
  if (p.actions !== undefined) parts.push("Changed what clients can do");
  if (p.requestForm !== undefined) parts.push("Changed the request form");
  if (p.layout !== undefined) parts.push(layoutSaid.length === 1 ? layoutSaid[0]! : "Changed how clients see the board");
  return parts.join("; ") || "Changed the client portal";
}
