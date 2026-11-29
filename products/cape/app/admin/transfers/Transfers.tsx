"use client";
import { typedNumberHint } from "@/lib/outbound/rule-words";
import AdminPage from "../AdminPage";
import { EmptyState } from "../../components/States";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { SectionHead } from "@/packages/brand/react/Frame";
import { Meter } from "@/packages/brand/react/Notice";
import { ApiError, Editor, Field, Loading, request, toastFailure, useResource } from "../ui";
import { toast } from "@/packages/brand/react/Toaster";
import { Readout } from "../Instruments";
import { displayNumber } from "../readiness";
import styles from "../Admin.module.css";
type Destination = { id: string; label: string; e164: string; maxMinutes: number; createdAt: string };
type Draft = { label: string; e164: string; maxMinutes: number };
const blank: Draft = { label: "", e164: "", maxMinutes: 30 };
const minutes = (value: number) => value >= 60 && value % 60 === 0 ? `${value / 60} h` : `${value} min`;

/** A destination's time limit on the 1–120 minute scale every limit shares (the library's Meter), so the list compares at a glance. */
function LimitGauge({ maxMinutes }: { maxMinutes: number }) {
  return <div className={styles.limit}>
    <Meter inline label="Time limit" value={maxMinutes} min={0} max={120} tone="accent" aria-valuetext={minutes(maxMinutes)} />
    <p className={styles.muted}><b data-limit>{minutes(maxMinutes)}</b> then the outside party is cut off</p>
  </div>;
}

/** 0018: the only numbers an agent can transfer a caller to. Agents pick one by name; nobody types a number on a call. */
export default function Transfers() {
  const resource = useResource<{ destinations: Destination[]; homeCountry?: string }>("/api/admin/destinations");
  const confirm = useConfirm();
  const list = resource.data?.destinations;
  const head = { title: "Transfers", description: "External numbers agents may transfer a caller to. The caller stays on this call centre’s line. At the time limit the outside party is disconnected and the caller goes back into the queue.",
    scope: list && <Readout tone={list.length ? "on" : undefined} value={list.length} label={list.length === 1 ? "destination" : "destinations"} detail={list.length ? `limits ${minutes(Math.min(...list.map(d => d.maxMinutes)))}–${minutes(Math.max(...list.map(d => d.maxMinutes)))}` : "transfers stay inside"} /> };
  if (!resource.data) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  const destinations = resource.data.destinations;
  async function remove(destination: Destination) {
    if (!await confirm({ title: `Remove ${destination.label}?`, message: `Agents will no longer see ${destination.label} (${displayNumber(destination.e164)}) under External in the Transfer picker. A call already transferred there is not cut off.`, confirmLabel: `Confirm remove ${destination.label}`, cancelLabel: "Keep", tone: "danger" })) return;
    try {
      await request(`/api/admin/destinations/${encodeURIComponent(destination.id)}`, "DELETE");
      resource.setData(current => current ? { ...current, destinations: current.destinations.filter(item => item.id !== destination.id) } : current);
      toast(`${destination.label} removed`, { tone: "success" });
    } catch (failure) { toastFailure(`${destination.label} wasn’t removed`, failure); }
  }
  return <AdminPage {...head}>
    <Editor title="Add external destination" submitLabel="Add destination" savedLabel="Destination added." description="Agents see it in the Transfer picker under External, by its name." initial={blank} save={async draft => {
      try {
        const result = await request<{ destination: Destination }>("/api/admin/destinations", "POST", draft);
        resource.setData(current => current ? { ...current, destinations: [...current.destinations, result.destination].sort((a, b) => a.label.localeCompare(b.label)) } : current);
        return blank;
      } catch (failure) {
        if (failure instanceof ApiError && failure.code === "destination_exists") throw new ApiError(400, "invalid_request", [{ path: "e164", message: "This number is already on the list." }]);
        if (failure instanceof ApiError && failure.code === "own_number") throw new ApiError(400, "invalid_request", [{ path: "e164", message: "This is one of your own numbers. Transfer to a queue instead." }]);
        throw failure;
      }
    }}>{(draft, set) => <div className={styles.destinationGrid}>
      <Field name="label" label="Destination name" hint="What agents see, e.g. “Billing partner”.">{props => <input {...props} className="fx-input" required maxLength={80} autoComplete="off" value={draft.label} onChange={e => set({ ...draft, label: e.target.value })} />}</Field>
      <Field name="e164" label="Phone number" hint={typedNumberHint(resource.data?.homeCountry ?? "ZA")}>{props => <input {...props} className="fx-input" required type="tel" inputMode="tel" autoComplete="off" value={draft.e164} onChange={e => set({ ...draft, e164: e.target.value })} />}</Field>
      <Field name="maxMinutes" label="Time limit (minutes)" hint="1–120. After this the outside party is disconnected and the caller returns to the queue.">{props => <input {...props} className="fx-input" type="number" min={1} max={120} required value={draft.maxMinutes} onChange={e => set({ ...draft, maxMinutes: e.target.valueAsNumber })} />}</Field>
    </div>}</Editor>
    <div className={styles.stack}><SectionHead title="Destinations" count={destinations.length} />
    {destinations.length === 0 && <EmptyState headingLevel={3} title="No external destinations yet." hint="Until you add one, agents can transfer only to colleagues and queues." />}
    {/* The bounds every outside transfer and consult meets (`lib/engine/external-transfer.ts`), which agents met only as a refusal. */}
    {destinations.length > 0 && <p className={styles.explain}>An outside number takes only calls that came in (it is shown the number the caller dialled). Each client can have a few outside calls at once, at most 50 in any 24 hours, and none past today’s outside-call budget in Settings → Calling.</p>}
    {destinations.map(destination => <Editor key={destination.id} title={destination.label}
      description={<span className={styles.mono}>{displayNumber(destination.e164)}</span>}
      initial={{ label: destination.label, maxMinutes: destination.maxMinutes }} save={async draft => {
        const result = await request<{ destination: Destination }>(`/api/admin/destinations/${encodeURIComponent(destination.id)}`, "PATCH", draft);
        resource.setData(current => current ? { ...current, destinations: current.destinations.map(item => item.id === destination.id ? result.destination : item) } : current);
        return { label: result.destination.label, maxMinutes: result.destination.maxMinutes };
      }}
      extraActions={<button type="button" className="fx-btn" onClick={() => void remove(destination)}>Remove {destination.label}</button>}
    >{(draft, set) => <><LimitGauge maxMinutes={destination.maxMinutes} /><div className={styles.pair}>
      <Field name="label" label="Name" hiddenSuffix={`for ${destination.e164}`}>{props => <input {...props} className="fx-input" required maxLength={80} value={draft.label} onChange={e => set({ ...draft, label: e.target.value })} />}</Field>
      <Field name="maxMinutes" label="Time limit (minutes)" hiddenSuffix={`for ${destination.e164}`}>{props => <input {...props} className="fx-input" type="number" min={1} max={120} required value={draft.maxMinutes} onChange={e => set({ ...draft, maxMinutes: e.target.valueAsNumber })} />}</Field>
    </div></>}</Editor>)}</div>
  </AdminPage>;
}
