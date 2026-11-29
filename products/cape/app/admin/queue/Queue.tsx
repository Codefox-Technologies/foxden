"use client";
import AdminPage from "../AdminPage";
import { Meter } from "@/packages/brand/react/Notice";
import { ToggleGroup } from "@/packages/brand/react/Toggle";
import { Editor, Field, Loading, request, useResource } from "../ui";
import { Readout } from "../Instruments";
import { waitReading } from "../readiness";
import { VOICEMAIL_LENGTH_LIMITS, WRAPUP_LIMITS } from "@/lib/engine/tenant-limits";
import styles from "../Admin.module.css";
type QueueConfig = { id: string; name: string; maxWaitSeconds: number; slThresholdSeconds: number; shortAbandonSeconds: number; aiEnabled?: boolean;
  missedOfferLimit?: number; voicemailMaxSeconds?: number; wrapupSeconds?: number };

/**
 * The queue's maximum wait against the ten minutes it may be (the library's Meter), redrawn as it is typed: the field
 * beside it stays the control.
 */
function WaitDial({ seconds }: { seconds: number }) {
  const valid = Number.isFinite(seconds) && seconds >= 30 && seconds <= 600;
  return <div className={styles.waitMeter} data-invalid={!valid || undefined}>
    <Meter label="Maximum wait" value={Number.isFinite(seconds) ? seconds : 0} min={0} max={600} tone={valid ? "accent" : "danger"} aria-valuetext={waitReading(seconds)} />
    <p className={styles.muted}>{valid ? <>A caller still waiting at <b data-wait>{waitReading(seconds)}</b> goes to voicemail.</> : "Choose 30–600 seconds."}</p>
  </div>;
}

export default function Queue() {
  const resource = useResource<{ queue: QueueConfig }>("/api/admin/queue");
  const head = { title: "Queue", description: "Where answered-by-an-agent callers wait; every available agent is offered every waiting caller.",
    scope: resource.data && <Readout value={waitReading(resource.data.queue.maxWaitSeconds)} label="max wait" detail={`then voicemail · ${resource.data.queue.name}`} /> };
  if (!resource.data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  return <AdminPage {...head}><Editor title="Queue settings" description="The name agents and transfer targets see, and the longest a caller waits before voicemail." initial={resource.data.queue}
    onSaved={queue => resource.setData({ queue })} aside={draft => <WaitDial seconds={draft.maxWaitSeconds} />}
    save={async ({ name, maxWaitSeconds }) => (await request<{ queue: QueueConfig }>("/api/admin/queue", "PATCH", { name, maxWaitSeconds })).queue}>{(draft, set) => <>
    <Field name="name" label="Queue name" width="medium">{props => <input {...props} className="fx-input" required value={draft.name} onChange={e => set({ ...draft, name: e.target.value })} />}</Field>
    <Field name="maxWaitSeconds" label="Maximum wait (seconds)" hint="30–600 seconds; after this, callers go to voicemail." width="short">{props => <input {...props} className="fx-input" type="number" min={30} max={600} required value={draft.maxWaitSeconds} onChange={e => set({ ...draft, maxWaitSeconds: e.target.valueAsNumber })} />}</Field>
    <ToggleGroup type="single" size="sm" label="Common waits" value={String(draft.maxWaitSeconds)} onValueChange={value => { if (value) set({ ...draft, maxWaitSeconds: Number(value) }); }}
      items={[60, 120, 180, 300, 600].map(s => ({ value: String(s), label: `${s / 60} min` }))} />
  </>}</Editor><Voicemail queue={resource.data.queue} /><ServiceLevel queue={resource.data.queue} /><MissedOffers queue={resource.data.queue} />
    <WrapUp queue={resource.data.queue} /><QueueAi queue={resource.data.queue} /></AdminPage>;
}

/**
 * 0080: the longest message a caller can leave — closed hours, nobody available, max wait or a menu's voicemail option.
 * The tenant's (every number's), stamped into each voicemail as it is planned, so a change applies to the next caller.
 */
function Voicemail({ queue }: { queue: QueueConfig }) {
  const { min, max, default: fallback } = VOICEMAIL_LENGTH_LIMITS;
  return <Editor title="Voicemail" submitLabel="Save voicemail" description="The longest message a caller can leave, on every number. The recording also stops after 5 seconds of silence."
    initial={{ voicemailMaxSeconds: queue.voicemailMaxSeconds ?? fallback }}
    save={async ({ voicemailMaxSeconds }) => ({ voicemailMaxSeconds: (await request<{ queue: QueueConfig }>("/api/admin/queue", "PATCH", { voicemailMaxSeconds })).queue.voicemailMaxSeconds ?? voicemailMaxSeconds })}>{(draft, set) =>
    <Field name="voicemailMaxSeconds" label="Longest message (seconds)" hint={`${min}–${max} seconds. ${fallback} unless you change it.`} width="short">{props =>
      <input {...props} className="fx-input" type="number" min={min} max={max} required value={draft.voicemailMaxSeconds} onChange={e => set({ voicemailMaxSeconds: e.target.valueAsNumber })} />}</Field>
  }</Editor>;
}

/**
 * 0080: how long after a call an agent stays in wrap-up unless she records it sooner. While she is in it she still staffs
 * the line, is busy to transfers and the power dialler, and Team shows her in wrap-up; Reports counts it as her wrap.
 */
function WrapUp({ queue }: { queue: QueueConfig }) {
  const { min, max, default: fallback } = WRAPUP_LIMITS;
  return <Editor title="Wrap-up" submitLabel="Save wrap-up" description="How long after a call an agent stays in wrap-up; they still count as staffing the line, and no transfer or power-dialled call reaches them."
    initial={{ wrapupSeconds: queue.wrapupSeconds ?? fallback }}
    save={async ({ wrapupSeconds }) => ({ wrapupSeconds: (await request<{ queue: QueueConfig }>("/api/admin/queue", "PATCH", { wrapupSeconds })).queue.wrapupSeconds ?? wrapupSeconds })}>{(draft, set) =>
    <Field name="wrapupSeconds" label="Longest wrap-up (seconds)" hint={`${min}–${max} seconds. ${fallback} (five minutes) unless you change it.`} width="short">{props =>
      <input {...props} className="fx-input" type="number" min={min} max={max} required value={draft.wrapupSeconds} onChange={e => set({ wrapupSeconds: e.target.valueAsNumber })} />}</Field>
  }</Editor>;
}

/**
 * Stage 4b: the service-level threshold T and short abandon S Reports measures
 * this queue by (`02` §4.7 Service; founder D5: 20 s by default). Each visit
 * keeps the values it entered under (CV-2), so a change applies to new calls
 * only, and a report spanning it says "mixed definitions". Logged as
 * `admin.queue.update` like the rest of the queue.
 */
function ServiceLevel({ queue }: { queue: QueueConfig }) {
  const initial = { slThresholdSeconds: queue.slThresholdSeconds, shortAbandonSeconds: queue.shortAbandonSeconds };
  return <Editor title="Service level" submitLabel="Save service level" description="How Reports counts this queue; a change applies to calls that arrive after it." initial={initial}
    save={async draft => { const q = (await request<{ queue: QueueConfig }>("/api/admin/queue", "PATCH", draft)).queue; return { slThresholdSeconds: q.slThresholdSeconds, shortAbandonSeconds: q.shortAbandonSeconds }; }}>{(draft, set) => <>
    <Field name="slThresholdSeconds" label="Answered within (seconds)" hint="5–600 seconds. A call answered within this counts towards the service level." width="short">{props => <input {...props} className="fx-input" type="number" min={5} max={600} required value={draft.slThresholdSeconds} onChange={e => set({ ...draft, slThresholdSeconds: e.target.valueAsNumber })} />}</Field>
    <Field name="shortAbandonSeconds" label="Short abandon (seconds)" hint="0–60 seconds. A caller who hangs up sooner is a short abandon, left out of both rates." width="short">{props => <input {...props} className="fx-input" type="number" min={0} max={60} required value={draft.shortAbandonSeconds} onChange={e => set({ ...draft, shortAbandonSeconds: e.target.valueAsNumber })} />}</Field>
  </>}</Editor>;
}

/**
 * 0037 MS-4: how many offers in a row an agent may let ring out before Cape sets her Away (missed calls) and stops
 * offering her calls until she says "I'm back" — 1–5, 2 unless an admin changes it. Every queue's, logged with what it was.
 * Only calls put to her alone count (a lead's Assign, a transfer to her: `classifyMiss`, MS-6) — a waiting caller every
 * available agent is offered never does, so the words say which.
 */
function MissedOffers({ queue }: { queue: QueueConfig }) {
  return <Editor title="Missed offers" submitLabel="Save missed offers" description="How many calls put to the agent alone they can let ring out in a row before Cape sets them Away and stops offering them calls."
    initial={{ missedOfferLimit: queue.missedOfferLimit ?? 2 }}
    save={async ({ missedOfferLimit }) => ({ missedOfferLimit: (await request<{ queue: QueueConfig }>("/api/admin/queue", "PATCH", { missedOfferLimit })).queue.missedOfferLimit ?? missedOfferLimit })}>{(draft, set) =>
    <Field name="missedOfferLimit" label="Missed calls in a row" hint="1–5. With 2, the second such call the agent lets ring out sets them Away." width="short">{props =>
      <select {...props} className="fx-select" value={String(draft.missedOfferLimit)} onChange={e => set({ missedOfferLimit: Number(e.target.value) })}>
        {[1, 2, 3, 4, 5].map(n => <option key={n} value={n}>{n}{n === 2 ? " (default)" : ""}</option>)}
      </select>}</Field>
  }</Editor>;
}

/** Plan 05 A1: whether calls through this queue may be transcribed — only while Settings → AI is on and the number sends too. */
function QueueAi({ queue }: { queue: QueueConfig }) {
  return <Editor title="AI for this queue" submitLabel="Save AI setting" description="Whether calls through this queue are sent to AI (which also needs AI on in Settings → AI)." initial={{ aiEnabled: queue.aiEnabled !== false }}
    save={async ({ aiEnabled }) => ({ aiEnabled: (await request<{ queue: QueueConfig }>("/api/admin/queue", "PATCH", { aiEnabled })).queue.aiEnabled !== false })}>{(draft, set) =>
    <Field name="aiEnabled" label="Send calls to AI" width="short">{props => <select {...props} className="fx-select" value={String(draft.aiEnabled)} onChange={e => set({ aiEnabled: e.target.value === "true" })}><option value="true">On</option><option value="false">Off</option></select>}</Field>
  }</Editor>;
}
