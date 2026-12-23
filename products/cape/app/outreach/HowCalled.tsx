"use client";

import { useState } from "react";
import { RadioCards } from "@/packages/brand/react/Choice";
import { Button, Chip } from "@/packages/brand/react/controls";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Alert } from "@/packages/brand/react/Notice";
import { IdentCell, Table, TBody, Td, Th, THead, Tr } from "@/packages/brand/react/Table";
import { toast } from "@/packages/brand/react/Toaster";
import { POWER_GAP_LIMITS, type DialMode } from "@/lib/campaigns/power";
import type { CampaignDetail, CampaignLeadRow, CampaignLeadsPage, CampaignPost, CampaignsResponse, CampaignState, LeadHeldReason } from "@/lib/campaigns/types";
import { ApiError, Editor, EditorDialog, Field, Loading, request, toastFailure, useResource } from "../admin/ui";
import { setName } from "../admin/calling/outcome-flags";
import { count } from "./ManageLists";
import { refusalWords } from "./refusal";
import styles from "../admin/Admin.module.css";
import own from "./Lists.module.css";

const API = "/api/admin/campaigns";
const path = (id: string) => `${API}/${encodeURIComponent(id)}`;
const STATE: Record<CampaignState, { words: string; tone: "success" | "warning" | "quiet" | "info" }> = {
  draft: { words: "Not started", tone: "info" }, active: { words: "Running", tone: "success" }, paused: { words: "Paused", tone: "warning" }, archived: { words: "Finished", tone: "quiet" } };
const MOVED = { active: ["started", "didn’t start"], paused: ["paused", "wasn’t paused"], archived: ["finished", "wasn’t finished"] } as const;
const MODES: { value: DialMode; label: string; description: string }[] = [
  { value: "preview", label: "One at a time", description: "The agent sees who is next and presses Call." },
  { value: "power", label: "Auto-dial", description: "After each call the agent sees who is next, and that person is called after a short pause. The agent can pause or stop at any time." },
];
const HELD: Record<LeadHeldReason, string> = {
  unresolved: "It isn’t clear whether the last call went out, so they won’t be called again until someone checks.",
  "awaiting-disposition": "The last call was answered and has no outcome yet." };
const worded = (failure: unknown): never => { throw failure instanceof ApiError && failure.status === 409
  ? new ApiError(409, failure.code, failure.issues, { message: refusalWords(failure) }) : failure; };
const save = async (url: string, method: "POST" | "PATCH" | "PUT", body: unknown) => (await request<{ campaign: CampaignDetail }>(url, method, body).catch(worded)).campaign;

type Draft = { numberId: string; dialMode: DialMode; gap: string; lifetime: string; daily: string; outcomeSetId: string };

/**
 * A list nobody set up is worked one person at a time and each is called once. The first Save makes the campaign that carries
 * these settings and starts it. What a campaign already has is left as it is.
 */
export default function HowCalled({ listId, onChanged }: { listId: string; onChanged: () => void }) {
  const catalog = useResource<CampaignsResponse>(API);
  const list = catalog.data?.lists.find(l => l.id === listId);
  if (!catalog.data) return <Loading resource={catalog} />;
  if (!list?.clientId || !list.purpose) return null;
  const changed = () => { catalog.refresh(); onChanged(); };
  return list.campaignId ? <Campaign key={list.campaignId} id={list.campaignId} listId={listId} catalog={catalog.data} onChanged={changed} />
    : <Form catalog={catalog.data} clientId={list.clientId} campaign={null} onSave={async values => {
      const body: CampaignPost = { name: list.name.slice(0, 80), clientId: list.clientId!, purpose: list.purpose!,
        windowProfile: list.purpose === "sales" ? "za-cpa" : catalog.data!.defaults.windowProfile, ...values };
      const made = await save(API, "POST", body);
      try {
        const held = await save(`${path(made.id)}/lists`, "PUT", { version: made.version, listIds: [listId] });
        return await save(`${path(made.id)}/state`, "POST", { version: held.version, to: "active" });
      } finally { changed(); }
    }} />;
}

function Campaign({ id, listId, catalog, onChanged }: { id: string; listId: string; catalog: CampaignsResponse; onChanged: () => void }) {
  const resource = useResource<{ campaign: CampaignDetail }>(path(id));
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const c = resource.data?.campaign;
  if (!c) return <Loading resource={resource} />;
  const take = (next: CampaignDetail) => { resource.setData({ campaign: next }); onChanged(); };
  async function move(to: "active" | "paused" | "archived") {
    if (to === "archived" && !await confirm({ title: `Finish “${c!.name}”?`, message: "Its tries stop for good: people waiting for a next try can be called at once, one at a time.",
      confirmLabel: "Finish", cancelLabel: "Keep it", tone: "danger" })) return;
    setBusy(true);
    try { take(await save(`${path(id)}/state`, "POST", { version: c!.version, to })); toast(`“${c!.name}” ${MOVED[to][0]}`, { tone: "success" }); }
    catch (failure) { toastFailure(`“${c!.name}” ${MOVED[to][1]}`, failure, refusalWords); }
    finally { setBusy(false); }
  }
  const others = c.listsDetail.filter(l => l.id !== listId);
  return <>
    <SettingsSection title={<span className={own.title}>How it is going<Chip tone={STATE[c.state].tone} size="sm">{STATE[c.state].words}</Chip></span>}
      description={`${count(c.today.dials)} calls today, ${count(c.today.contacts)} reached the person.`}
      actions={<span className={own.actions}>
        {c.state === "active" ? <Button size="sm" disabled={busy} onClick={() => void move("paused")}>Pause</Button>
          : <Button size="sm" variant="primary" disabled={busy} onClick={() => void move("active")}>{c.state === "draft" ? "Start" : "Start again"}</Button>}
        <Button size="sm" disabled={busy} onClick={() => void move("archived")}>Finish</Button>
      </span>}>
      <p className={styles.explain}>{count(c.leads.new + c.leads.due)} can be called now, {count(c.leads.resting)} are waiting for a next try.
        {others.length > 0 && ` The same settings also call ${others.length === 1 ? `“${others[0].name}”` : `${others.length} other lists`}: what you change here changes for them too.`}</p>
    </SettingsSection>
    {c.leads.blocked > 0 && <Held campaign={c} onReleased={() => { resource.refresh(); onChanged(); }} />}
    <Form catalog={catalog} clientId={c.clientId} campaign={c} onSave={async ({ caps, ...values }) => {
      // The 24-hour limit has no field: it follows the daily one where they were the same, and is left alone where not.
      const next = await save(path(id), "PATCH", { version: c.version, ...values, caps: { ...caps, rolling24h: c.caps.rolling24h === c.caps.daily ? caps.daily : c.caps.rolling24h } });
      take(next);
      return next;
    }} />
  </>;
}

function Form({ catalog, clientId, campaign, onSave }: { catalog: CampaignsResponse; clientId: string; campaign: CampaignDetail | null;
  onSave: (values: Required<Pick<CampaignPost, "numberId" | "dialMode" | "powerGapSeconds" | "outcomeSetId" | "caps">>) => Promise<CampaignDetail> }) {
  const { limits, defaults, outcomeSets } = catalog;
  const lines = catalog.clients.find(c => c.id === clientId)?.lines ?? [];
  const toDraft = (c: CampaignDetail | null): Draft => ({ numberId: c?.numberId ?? "", dialMode: c?.dialMode ?? "preview", gap: String(c?.powerGapSeconds ?? POWER_GAP_LIMITS.default),
    lifetime: String((c?.caps ?? defaults.caps).lifetime), daily: String((c?.caps ?? defaults.caps).daily), outcomeSetId: c?.outcomeSet.id ?? outcomeSets.find(s => s.builtin)?.id ?? outcomeSets[0]?.id ?? "" });
  return <Editor key={campaign?.id ?? "new"} title="How it is called" savedLabel={campaign ? "Saved. It applies from the next call." : "Saved, and calling has started."} submitLabel={campaign ? "Save" : "Save and start"}
    description={campaign ? "Changes apply from the next call." : "Until you set this, agents call each person once, one at a time. Set it to try people again, or to have calls dialled for the agent."}
    allowUnchanged={!campaign} initial={toDraft(campaign)} save={async draft => toDraft(await onSave({ numberId: draft.numberId || null, dialMode: draft.dialMode, powerGapSeconds: Number(draft.gap),
      outcomeSetId: draft.outcomeSetId, caps: { lifetime: Number(draft.lifetime), daily: Number(draft.daily), rolling24h: Number(draft.daily) } }))}>{(draft, set) => <>
    <RadioCards legend="How are people called?" value={draft.dialMode} onValueChange={value => set({ ...draft, dialMode: value as DialMode })} options={MODES} />
    <div className={styles.grid}>
      {draft.dialMode === "power" && <Field name="powerGapSeconds" label="Pause before the next call (seconds)" hint={`${limits.powerGap.min} to ${limits.powerGap.max}, after the agent saves the notes and outcome.`}>{props =>
        <input {...props} className="fx-input" type="number" min={limits.powerGap.min} max={limits.powerGap.max} value={draft.gap} onChange={e => set({ ...draft, gap: e.target.value })} />}</Field>}
      <Field name="caps.lifetime" label="Tries per person, in all" hint={`${limits.caps.lifetime[0]} to ${limits.caps.lifetime[1]}. Someone who asks not to be called is never tried again.`}>{props =>
        <input {...props} className="fx-input" type="number" min={limits.caps.lifetime[0]} max={limits.caps.lifetime[1]} value={draft.lifetime} onChange={e => set({ ...draft, lifetime: e.target.value })} />}</Field>
      <Field name="caps.daily" label="Tries per person, a day" hint={`${limits.caps.daily[0]} to ${limits.caps.daily[1]}.`}>{props =>
        <input {...props} className="fx-input" type="number" min={limits.caps.daily[0]} max={limits.caps.daily[1]} value={draft.daily} onChange={e => set({ ...draft, daily: e.target.value })} />}</Field>
      <Field name="numberId" label="Calling from" hint="The number people see.">{props => <select {...props} className="fx-select" value={draft.numberId} onChange={e => set({ ...draft, numberId: e.target.value })}>
        <option value="">Your number in their country, or the cheapest</option>{lines.map(l => <option key={l.id} value={l.id}>{l.label ? `${l.label} (${l.number})` : l.number}</option>)}</select>}</Field>
      {outcomeSets.length > 1 && <Field name="outcomeSetId" label="Call outcomes" hint="What agents choose after each call.">{props => <select {...props} className="fx-select" value={draft.outcomeSetId} onChange={e => set({ ...draft, outcomeSetId: e.target.value })}>
        {outcomeSets.map(s => <option key={s.id} value={s.id}>{setName(s)}</option>)}</select>}</Field>}
    </div>
  </>}</Editor>;
}

function Held({ campaign, onReleased }: { campaign: CampaignDetail; onReleased: () => void }) {
  const resource = useResource<CampaignLeadsPage>(`${path(campaign.id)}/leads?state=blocked`);
  const [releasing, setReleasing] = useState<CampaignLeadRow | null>(null);
  const leads = resource.data?.leads ?? [];
  return <SettingsSection title="Needs a check" description={`${count(campaign.leads.blocked)} ${campaign.leads.blocked === 1 ? "person is" : "people are"} not called again until someone has checked their last call.`}>
    {!resource.data ? <Loading resource={resource} shape="inline" /> : !leads.length ? <Alert tone="success" live="polite">Nobody needs a check any more.</Alert>
      : <Table embedded stack caption="People who need a check"><THead><Tr><Th>Name</Th><Th numeric>Calls</Th><Th><span className="fx-sr-only">Actions</span></Th></Tr></THead>
        <TBody>{leads.map(l => <Tr key={l.id}><Td><IdentCell title={l.name} sub={HELD[l.heldReason ?? "unresolved"]} /></Td><Td numeric>{l.attempts}</Td>
          <Td align="end"><Button size="sm" onClick={() => setReleasing(l)}>Release</Button></Td></Tr>)}</TBody></Table>}
    <EditorDialog key={releasing?.id ?? "none"} open={!!releasing} onClose={() => setReleasing(null)} title={releasing ? `Release ${releasing.name}?` : ""}
      description="Say why they may be called again, for example that you checked with your phone provider and the call never rang. It is kept in the Activity log."
      submitLabel="Release" savedLabel={releasing ? `${releasing.name} can be called again.` : null} initial={{ reason: "" }} save={async draft => {
        if (draft.reason.trim().length < 3) throw new ApiError(400, "invalid_request", [{ path: "reason", message: "Say why, in a few words." }]);
        await request(`${path(campaign.id)}/leads/${encodeURIComponent(releasing!.id)}`, "PATCH", { release: { reason: draft.reason.trim() } }).catch(worded);
        resource.refresh(); onReleased();
        return draft;
      }}>{(draft, set) =>
      <Field name="reason" label="Why they may be called again">{props => <textarea {...props} className="fx-textarea" rows={2} maxLength={300} value={draft.reason} onChange={e => set({ reason: e.target.value })} />}</Field>}</EditorDialog>
  </SettingsSection>;
}
