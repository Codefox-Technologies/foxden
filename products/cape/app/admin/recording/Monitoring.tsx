"use client";
import { Editor, Field, Loading, request, useResource } from "../ui";
import { EmptyState } from "../../components/States";
import { SectionHead } from "@/packages/brand/react/Frame";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Alert } from "@/packages/brand/react/Notice";
import styles from "../Admin.module.css";

/**
 * Stage 5e (plan 04 Phase 4, founder decision D3): whether a client's agents are told when a team lead listens in.
 * Told, by default. Silent listening is allowed for one client only once an admin writes down how its agents were told
 * in writing that leads may listen without notice (POPIA); the statement is saved and logged with the change. Whisper
 * and barge always tell the agent, whatever this says.
 */
type Notice = "always" | "silent-listen-allowed";
type Client = { id: string; name: string; notice: Notice; confirmedBy: string | null; confirmedAt: string | null; confirmation: string | null };
type Draft = { notice: Notice; confirmation: string };
export const CONFIRM_MIN = 20, CONFIRM_MAX = 500;

export default function Monitoring() {
  const resource = useResource<{ clients: Client[] }>("/api/admin/monitoring");
  return <section className={styles.stack} aria-label="Monitoring">
    <SectionHead title="Monitoring" aside="When a team lead listens in on a call, the agent is told, unless you switch one client to silent listening. Whisper and barge always tell the agent." />
    {!resource.data ? <Loading resource={resource} shape="inline" /> : resource.data.clients.length === 0 ? <EmptyState headingLevel={3} title="No clients yet." />
      : resource.data.clients.map(client => <ClientNotice key={client.id} client={client} onSaved={resource.refresh} />)}
  </section>;
}

function ClientNotice({ client, onSaved }: { client: Client; onSaved: () => void }) {
  const initial: Draft = { notice: client.notice, confirmation: "" };
  return <Editor<Draft> title={`Monitoring for ${client.name}`} heading={client.name} initial={initial} onSaved={onSaved} submitLabel={`Save for ${client.name}`}
    save={async draft => {
      await request(`/api/admin/monitoring/${encodeURIComponent(client.id)}`, "PUT",
        draft.notice === "always" ? { notice: "always" } : { notice: draft.notice, confirmation: draft.confirmation.trim() });
      return { notice: draft.notice, confirmation: "" };
    }}>{(draft, set) => <>
      <RadioGroup label="When a lead only listens" name={`notice-${client.id}`} value={draft.notice} onValueChange={notice => set({ ...draft, notice: notice as Notice })}
        options={[{ value: "always", label: "Tell agents when a lead listens (recommended)" }, { value: "silent-listen-allowed", label: "Silent listening: the agent isn’t told while a lead only listens" }]} />
      <p className={styles.muted}>Whisper and barge always tell the agent.</p>
      {client.notice === "silent-listen-allowed" && client.confirmation && <Alert tone="plain" live="off" data-monitoring-confirmed>
        Confirmed by {client.confirmedBy ?? "a manager"}{client.confirmedAt ? ` on ${new Date(client.confirmedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""}: <q>{client.confirmation}</q></Alert>}
      {draft.notice === "silent-listen-allowed" && client.notice !== "silent-listen-allowed" && <Field name="confirmation"
        label={`Confirm in writing that ${client.name}’s agents were told leads may listen without notice`}
        hint={`${CONFIRM_MIN}–${CONFIRM_MAX} characters: how and when they were told. Saved and logged with this change.`}>
        {props => <textarea {...props} className="fx-textarea" rows={3} required minLength={CONFIRM_MIN} maxLength={CONFIRM_MAX} value={draft.confirmation}
          onChange={e => { e.target.setCustomValidity(e.target.value.trim().length >= CONFIRM_MIN ? "" : `Write at least ${CONFIRM_MIN} characters.`); set({ ...draft, confirmation: e.target.value }); }} />}
      </Field>}
    </>}</Editor>;
}
