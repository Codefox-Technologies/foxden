"use client";
import { Editor, Field, Loading, request, useResource } from "../ui";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { RadioGroup } from "@/packages/brand/react/Choice";
import { Alert } from "@/packages/brand/react/Notice";
import { EmptyState } from "../../components/States";

/**
 * Agents are told when a team lead listens in, by default. Silent listening is allowed for a client only once an admin
 * writes down how its agents were told in writing that leads may listen without notice (POPIA). Coach and Join the call
 * always tell the agent, whatever this says.
 */
type Notice = "always" | "silent-listen-allowed";
type Client = { id: string; name: string; notice: Notice; confirmedBy: string | null; confirmedAt: string | null; confirmation: string | null };
type Draft = { notice: Notice; confirmation: string };
const CONFIRM_MIN = 20, CONFIRM_MAX = 500;
const DESCRIPTION = "When a team lead uses Listen in, the agent is told, unless you allow listening without telling them. Coach and Join the call always tell the agent.";

export default function Monitoring() {
  const resource = useResource<{ clients: Client[] }>("/api/admin/monitoring");
  const clients = resource.data?.clients;
  if (!clients || !clients.length) return <SettingsSection title="Listening in without telling the agent" description={DESCRIPTION}>
    {!clients ? <Loading resource={resource} shape="inline" /> : <EmptyState bare headingLevel={3} title="No lines yet." hint="This can be set once a number is connected under Phone provider." />}
  </SettingsSection>;
  return <>{clients.map(client => <ClientNotice key={client.id} client={client} only={clients.length === 1} onSaved={resource.refresh} />)}</>;
}

function ClientNotice({ client, only, onSaved }: { client: Client; only: boolean; onSaved: () => void }) {
  const initial: Draft = { notice: client.notice, confirmation: "" };
  return <Editor<Draft> title={only ? "Listening in without telling the agent" : `Listening in on ${client.name}’s calls`} description={DESCRIPTION} initial={initial} onSaved={onSaved}
    save={async draft => {
      await request(`/api/admin/monitoring/${encodeURIComponent(client.id)}`, "PUT",
        draft.notice === "always" ? { notice: "always" } : { notice: draft.notice, confirmation: draft.confirmation.trim() });
      return { notice: draft.notice, confirmation: "" };
    }}>{(draft, set) => <>
      <RadioGroup label="When a team lead listens in" name={`notice-${client.id}`} value={draft.notice} onValueChange={notice => set({ ...draft, notice: notice as Notice })}
        options={[{ value: "always", label: "Tell the agent (recommended)" }, { value: "silent-listen-allowed", label: "Don’t tell the agent" }]} />
      {client.notice === "silent-listen-allowed" && client.confirmation && <Alert tone="plain" live="off" data-monitoring-confirmed>
        Allowed by {client.confirmedBy ?? "a manager"}{client.confirmedAt ? ` on ${new Date(client.confirmedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}` : ""}: <q>{client.confirmation}</q></Alert>}
      {draft.notice === "silent-listen-allowed" && client.notice !== "silent-listen-allowed" && <Field name="confirmation"
        label="How were the agents told, in writing, that a team lead may listen without telling them?"
        hint={`${CONFIRM_MIN} to ${CONFIRM_MAX} characters, for example “Clause 7 of the employment contract, signed by every agent.” Saved and logged with this change.`}>
        {props => <textarea {...props} className="fx-textarea" rows={3} required minLength={CONFIRM_MIN} maxLength={CONFIRM_MAX} value={draft.confirmation}
          onChange={e => { e.target.setCustomValidity(e.target.value.trim().length >= CONFIRM_MIN ? "" : `Write at least ${CONFIRM_MIN} characters.`); set({ ...draft, confirmation: e.target.value }); }} />}
      </Field>}
    </>}</Editor>;
}
