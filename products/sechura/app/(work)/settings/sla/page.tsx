import { typeLabels } from "@/lib/changesets/model";
import { SettingsPage } from "@/components/config/SettingsPage";
import { requirePageActor } from "@/lib/auth/page";
import { describeConfiguration } from "@/lib/changesets/proposals";
import type { ModelType } from "@/lib/changesets/model";
import { listCalendars, listSlaPolicies, type SlaPolicyView } from "@/lib/cfg/read";
import { isDomainError } from "@/lib/core/errors";
import { withReadSnapshot } from "@/lib/db/tx";
import { EmptyState } from "@/packages/brand/react/feedback";
import { ConfigForm, LifecycleButton } from "../ConfigForm";
import { CfgItem } from "@/components/config/CfgItem";
import { Timer } from "lucide-react";
import { FormSelect } from "@/components/ui/Select";
import { textParam } from "@codefox/shared/list/params.ts";
import { Field } from "@/packages/brand/react/Form";
import { Input, NumberInput } from "@/packages/brand/react/inputs";
import { List, ListItem } from "@/packages/brand/react/List";

export const dynamic = "force-dynamic";
export const metadata = { title: "SLA policies" };

type Obj = Record<string, unknown>;
const o = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

function hoursOf(t: unknown): string {
  const x = o(t);
  return typeof x.hours === "number" ? String(x.hours) : typeof x.minutes === "number" ? String(x.minutes / 60) : "";
}
/** A target as people say it: "30 min", "1 h 30 min", "8 h". */
function targetText(t: unknown): string {
  const min = Math.round(Number(hoursOf(t)) * 60);
  return [Math.floor(min / 60) && `${Math.floor(min / 60)} h`, min % 60 && `${min % 60} min`].filter(Boolean).join(" ") || "0 min";
}
function describe(p: SlaPolicyView, model: Awaited<ReturnType<typeof describeConfiguration>>["model"]): string {
  const d = p.definition;
  const parts: string[] = [];
  if (d.response) parts.push(`respond within ${targetText(o(d.response).target)} ${o(o(d.response).target).clock === "elapsed" ? "elapsed" : "business"}`);
  if (d.resolution) parts.push(`resolve within ${targetText(o(d.resolution).target)} ${o(o(d.resolution).target).clock === "elapsed" ? "elapsed" : "business"}`);
  const boards = o(d.match).boards as string[] | undefined;
  parts.push(boards?.length ? `on ${boards.map((key) => model.boards.find((b) => b.key === key)?.name ?? key).join(", ")}` : "on every non-private board");
  const type = model.types.find((t) => t.key === p.objectType);
  for (const match of (o(d.match).fields as Obj[] | undefined) ?? []) {
    const field = type?.fields.find((f) => f.key === match.field);
    parts.push(`${field?.name ?? match.field} is one of ${(match.anyOf as string[]).join(", ")}`);
  }
  if (d.calendar) parts.push(`calendar ${String(d.calendar)}`);
  return parts.join(" · ");
}

const CLOCKS = [{ id: "business", label: "business time" }, { id: "elapsed", label: "elapsed" }];

function Fields({ t, boards, calendars, p }: { t: ModelType; boards: Array<{ key: string; name: string }>; calendars: Array<{ key: string; name: string }>; p?: SlaPolicyView }) {
  const d = p?.definition ?? {};
  const statusFields = t.fields.filter((f) => f.type === "status" && !f.archived);
  const stages = statusFields.flatMap((f) => (f.stages ?? []).filter((s) => !s.archived).map((s) => ({ key: s.key, label: `${f.name}: ${s.label}` })));
  const people = t.fields.filter((f) => (f.type === "person" || f.type === "people") && !f.archived);
  const choiceFields = t.fields.filter((f) => ["select", "multi_select", "tags"].includes(f.type) && !f.archived);
  const resp = o(d.response), res = o(d.resolution);
  const mb = o(resp.metBy);
  const metBy = mb.kind === "assigned" ? `assigned:${String(mb.field)}` : mb.kind === "stage" ? `stage:${String(mb.stage)}` : String(mb.kind ?? "left_start_stage");
  const start = o(d.start).on === "stage" ? `stage:${String(o(d.start).stage)}` : "created";
  const named = new Set((o(d.match).boards as string[] | undefined) ?? []);
  const [mf, ...more] = (o(d.match).fields as Obj[] | undefined) ?? [];
  // A board it names that was archived since: left out of the form, saving would widen the policy to every board.
  const listed = [...boards, ...[...named].filter((k) => !boards.some((b) => b.key === k)).map((key) => ({ key, name: `${key} (archived)` }))];
  return (<>
    {!p && <>
      <Field label="Name"><Input name="name" required maxLength={120} placeholder="Priority 1" /></Field>
      <Field label="Key" optional><Input name="key" pattern="[a-z][a-z0-9_]{0,62}" placeholder="made from the name" /></Field>
    </>}
    {p && <Field label="Name"><Input name="name" required maxLength={120} defaultValue={p.name} /></Field>}
    <Field label="Rank (the lowest matching rank wins)"><NumberInput name="rank" min={0} defaultValue={String(p?.rank ?? 100)} /></Field>
    <fieldset className="wl-form-set"><legend>Boards (none: every board of the type that isn&apos;t private)</legend>
      {listed.length === 0 && <p className="wl-muted">No {t.name} boards you can see.</p>}
      {listed.map((b) => <label key={b.key} className="wl-row"><input type="checkbox" name="boards" value={b.key} defaultChecked={named.has(b.key)} /> {b.name}</label>)}
    </fieldset>
    <div className="wl-form-q">Only records where
      <span className="wl-row">
        <FormSelect name="matchField" label="Only records where" defaultValue={String(mf?.field ?? "")} options={[{ id: "", label: "(any record)" }, ...choiceFields.map((f) => ({ id: f.key, label: f.name }))]} />
        <span>is one of</span>
        <input className="fx-input" name="matchValues" aria-label="Matching values, separated by commas" placeholder="P1, Urgent" defaultValue={((mf?.anyOf as string[] | undefined) ?? []).join(", ")} />
      </span>
      {more.length > 0 && <><input type="hidden" name="moreFields" value={JSON.stringify(more)} />
        <span className="wl-muted">{more.map((m) => `and ${t.fields.find((f) => f.key === m.field)?.name ?? String(m.field)} is one of ${(m.anyOf as string[]).join(", ")}`).join(", ")}</span></>}
    </div>
    <label className="wl-form-q">Status field that controls it
      <FormSelect name="statusField" label="Status field that controls it" defaultValue={String(d.statusField ?? statusFields[0]?.key ?? "")} options={statusFields.map((f) => ({ id: f.key, label: f.name }))} />
    </label>
    <label className="wl-form-q">The clock starts
      <FormSelect name="start" label="The clock starts" defaultValue={start}
        options={[{ id: "created", label: "When the record is created" }, ...stages.map((s) => ({ id: `stage:${s.key}`, label: `When it enters ${s.label}` }))]} />
    </label>
    <fieldset className="wl-form-set"><legend>Response target</legend>
      <div className="wl-row">
        <input className="fx-input fx-input-sm" name="responseHours" type="number" step="any" min="0" aria-label="Response hours" defaultValue={hoursOf(resp.target)} /> hours
        <FormSelect name="responseClock" label="Response clock" defaultValue={String(o(resp.target).clock ?? "business")} options={CLOCKS} />
      </div>
      <label className="wl-form-q">Met when
        <FormSelect name="metBy" label="Met when" defaultValue={metBy} options={[
          { id: "left_start_stage", label: "It first leaves the stage it started in" },
          { id: "client_comment", label: "The client gets a first comment" },
          { id: "booking_scheduled", label: "A visit or booking is scheduled" },
          ...people.map((f) => ({ id: `assigned:${f.key}`, label: `${f.name} is assigned` })),
          ...stages.map((s) => ({ id: `stage:${s.key}`, label: `It enters ${s.label}` })),
        ]} />
      </label>
    </fieldset>
    <fieldset className="wl-form-set"><legend>Resolution target (met when the status reaches a done stage)</legend>
      <div className="wl-row">
        <input className="fx-input fx-input-sm" name="resolutionHours" type="number" step="any" min="0" aria-label="Resolution hours" defaultValue={hoursOf(res.target)} /> hours
        <FormSelect name="resolutionClock" label="Resolution clock" defaultValue={String(o(res.target).clock ?? "business")} options={CLOCKS} />
      </div>
    </fieldset>
    <label className="wl-form-q">When a done record is reopened
      <FormSelect name="reopen" label="When a done record is reopened" defaultValue={String(d.reopen ?? "restart")} options={[{ id: "restart", label: "The resolution clock restarts" }, { id: "stay_met", label: "It stays met" }]} />
    </label>
    <Field label="Warn at (% of the target, comma-separated)"><Input name="warnAt" defaultValue={((d.warnAt as number[] | undefined) ?? [0.75]).map((x) => Math.round(x * 100)).join(", ")} /></Field>
    <label className="wl-form-q">Calendar
      <FormSelect name="calendar" label="Calendar" defaultValue={String(d.calendar ?? "")} options={[{ id: "", label: "The workspace default" }, ...calendars.map((c) => ({ id: c.key, label: c.name }))]} />
    </label>
  </>);
}

/**
 * Saving is a change set: a policy on a private board is its owner's to approve, any other an admin's. A
 * policy on boards you can't see isn't listed. Edits are new versions: running clocks keep theirs.
 */
export default async function SlaPoliciesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const actor = await requirePageActor("/settings/sla");
  const typeKey = textParam((await searchParams).type);
  const data = await withReadSnapshot(async (tx) => ({
    policies: await listSlaPolicies(tx, actor, { includeArchived: true }),
    calendars: (await listCalendars(tx, actor)).map((c) => ({ key: c.key, name: c.name })),
  })).catch((e) => { if (isDomainError(e) && e.code === "forbidden") return null; throw e; });
  if (!data) return <SettingsPage className="sx-cfg" title="SLA policies"><EmptyState title="Only a manager can see this page" hint="Ask a manager if something here needs to change." /></SettingsPage>;
  const { model } = await describeConfiguration(actor);
  const types = model.types.filter((t) => !t.archived && t.fields.some((f) => f.type === "status" && !f.archived));
  const boardsOf = (t: ModelType) => model.boards.filter((b) => b.objectType === t.key && !b.archived).map((b) => ({ key: b.key, name: b.name }));
  const typeOf = (k: string) => types.find((t) => t.key === k);
  const chosen = typeKey ? typeOf(typeKey) : undefined;
  const live = data.policies.filter((p) => !p.archived);
  const archived = data.policies.filter((p) => p.archived);
  return (
    <SettingsPage className="sx-cfg" title="SLA policies"
        description="Response and resolution targets. The first matching policy (lowest rank) starts a clock on each new record. Home lists the ones close to their deadline.">
      {live.length === 0 && <EmptyState title="No SLA policies yet" hint="Add one below for a record type with a status field." />}
      {live.map((p) => {
        const t = typeOf(p.objectType);
        return (
          <CfgItem key={p.id} label={`SLA policy ${p.name}`} icon={Timer} title={p.name}
            tags={[p.key, p.objectTypeName, `rank ${p.rank}`, `version ${p.version}`]} summary={describe(p, model)}
            actions={<LifecycleButton op="archive_sla_policy" keyName={p.key} label="Archive" />}
            edit={t && (
              <ConfigForm form="sla.update" label={`Edit SLA policy ${p.name}`} submit="Save policy" hidden={{ key: p.key }}>
                <Fields t={t} boards={boardsOf(t)} calendars={data.calendars} p={p} />
              </ConfigForm>
            )} />
        );
      })}
      <section aria-label="New SLA policy">
        <h2>New SLA policy</h2>
        {types.length === 0 ? <p className="wl-muted">An SLA needs a record type with a status field.</p> : (
          <form className="sx-filterbar-form" action="/settings/sla">
            <span className="wl-muted">For</span>
            <FormSelect name="type" label="Record type" placeholder="Pick a record type" defaultValue={chosen?.key ?? ""} options={types.map((t) => ({ id: t.key, label: typeLabels(model)(t.key) }))} />
            <button className="fx-btn fx-btn-sm" type="submit">Continue</button>
          </form>
        )}
        {chosen && (
          <ConfigForm form="sla.create" label="New SLA policy" submit="Add policy" hidden={{ objectType: chosen.key }}>
            <Fields t={chosen} boards={boardsOf(chosen)} calendars={data.calendars} />
          </ConfigForm>
        )}
      </section>
      {archived.length > 0 && (
        <section aria-label="Archived SLA policies" className="sx-archived">
          <h2>Archived</h2>
          <List className="sx-cfg-list">{archived.map((p) => <ListItem key={p.id} title={p.name} sub={p.key} trail={<LifecycleButton op="restore_sla_policy" keyName={p.key} label="Restore" />} />)}</List>
        </section>
      )}

    </SettingsPage>
  );
}
