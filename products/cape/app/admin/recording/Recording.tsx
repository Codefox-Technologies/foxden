"use client";
import AdminPage from "../AdminPage";
import { ServerSettingsLink, useServerSettings } from "../InAdmin";
import { Alert, Meter } from "@/packages/brand/react/Notice";
import { Editor, Field, Loading, request, useResource } from "../ui";
import { Led, Readout } from "../Instruments";
import { displayNumber, retentionEnd } from "../readiness";
import type { RecordingCapture } from "@/lib/recording/capture";
import { captureWords } from "@/lib/recording/capture-words";
import { NOTICE_MAX_CHARS as NOTICE_MAX } from "@/lib/recording/notice";
import styles from "../Admin.module.css";
import Monitoring from "./Monitoring";
/** Stage 5d: `pauseLimitSeconds` — how long a sensitive-details pause runs before the agent is prompted and the lead alerted.
 * 0079: `notice` / `noticeText` — what an inbound caller is told before joining the queue; `capture` — what the line records. */
type Policy = { recordCalls: boolean; retentionDays: number; pauseLimitSeconds?: number; notice?: boolean; noticeText?: string };
/** `copies`: the copies retention does not reach — the provider's own (CAPE_PROVIDER_RECORDING_DELETE=off) and the box's off-server backups. */
type Copies = { providerKeeps: boolean; offBox: boolean };
type View = Policy & { capture?: RecordingCapture; copies?: Copies };
const PAUSE_MIN = 30, PAUSE_MAX = 900, PAUSE_DEFAULT = 180;
/** `MIN_RETENTION_DAYS` / `MAX_RETENTION_DAYS` (`lib/admin/recording-policy.ts`): the field takes what its hint says (review F5, M8). */
const RETENTION_MIN = 30, RETENTION_MAX = 3650;

const MIN = 30, MAX = 3650;
const at = (days: number) => Math.min(Math.max(Math.log(Math.max(days, MIN) / MIN) / Math.log(MAX / MIN), 0), 1);
const dayWords = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * How long a recording lives (design pass phase 7): the retention on a 30 days –
 * 10 years scale, the day a call recorded today is deleted, and which numbers
 * record at all — the policy and each number's own switch, together. 0079: what
 * the line actually records as saved (an older server sends no `capture`), and
 * what an inbound caller is told.
 */
function RetentionTape({ draft, numbers, capture, copies }: { draft: Policy; numbers: { e164: string; recordCalls: boolean }[] | null; capture: RecordingCapture | null; copies: Copies | null }) {
  const now = new Date(), today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const end = retentionEnd(today, draft.retentionDays), valid = end !== null && draft.retentionDays >= MIN && draft.retentionDays <= MAX;
  const recording = numbers?.filter(number => number.recordCalls) ?? [];
  // What is saved, not the draft: an unsaved switch records nothing yet.
  const words = capture ? captureWords(capture) : null;
  return <div className={styles.facts} data-off={!draft.recordCalls || undefined}>
    <p className={styles.state}><Led tone={words?.tone ?? (draft.recordCalls ? "on" : "off")} />{words?.label ?? (draft.recordCalls ? "Recording on" : "Recording off")}</p>
    {words && <p>{words.detail}</p>}
    {words?.notice && <p>{words.notice}</p>}
    {numbers && <p>{draft.recordCalls ? <>Records on <b>{recording.length}</b> of <b>{numbers.length}</b> numbers{numbers.length > recording.length && <>, off on {numbers.filter(number => !number.recordCalls).map(number => displayNumber(number.e164)).join(", ")}</>}</> : "No conversation is recorded, whatever each number says. Voicemails are still kept."}</p>}
    {/* 30 days to 10 years on a log scale, so a month and a decade both read. */}
    <Meter label="Kept for" value={valid ? Math.round(at(draft.retentionDays) * 100) : 0} tone={valid ? "accent" : "danger"} aria-valuetext={`${draft.retentionDays} days`} />
    <p><b data-retention>{Number.isFinite(draft.retentionDays) ? draft.retentionDays : "–"}</b> days. {valid ? <>A call recorded today, {dayWords(today)}, is deleted from Cape on <b>{dayWords(end!)}</b>.</> : "Choose 30–3650 days."}</p>
    {/* Retention deletes Cape's copy only: say which copies it does not reach, rather than promise a deletion. */}
    {copies?.providerKeeps && <p>Your phone provider keeps its own copy of each recording, as long as its own settings say: this server doesn’t delete it. Switching that on is a server setting.</p>}
    {copies?.offBox && <p>The copies this server’s backups make off the server are not deleted with it.</p>}
  </div>;
}

export default function Recording() {
  const resource = useResource<View>("/api/admin/recording-policy");
  const numbers = useResource<{ numbers: { e164: string; recordCalls: boolean }[] }>("/api/admin/numbers");
  const view = resource.data, words = view?.capture ? captureWords(view.capture) : null;
  const adminCape = useServerSettings();
  // "Recording on" with every number's own switch off records nothing: the header says so (the panel names the numbers).
  const noNumber = !!view?.recordCalls && !!numbers.data && !numbers.data.numbers.some(n => n.recordCalls) && words?.tone !== "warn";
  const head = { title: "Recording", description: "Whether calls are recorded, what callers are told, and how long recordings are kept before the retention job deletes their audio.",
    scope: view && <Readout tone={noNumber ? "warn" : words?.tone ?? (view.recordCalls ? "on" : "off")} value={view.retentionDays} unit="d"
      label={noNumber ? "Not recording" : words?.label ?? (view.recordCalls ? "Recording on" : "Recording off")} detail={noNumber ? "no number’s own switch is on" : "kept, then deleted"} /> };
  if (!view) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  return <AdminPage {...head}>
    {/* The nightly backup is the database's only. Recordings leave the
        server only by `deploy/backup.sh --recordings`, from their own disk to an off-server store, and until it has run once
        (its stamp, `copies.offBox`) they exist here alone. Said where the recordings are set, with the commands. */}
    {/* With Admin connected, both settings are drawn there (Server › Products › Cape), so the warning sends
        the manager to that page instead of to commands. */}
    {view.copies && !view.copies.offBox && <Alert tone="warning" live="off" title="Recordings aren’t backed up" data-recordings-backup>
      {adminCape
        ? <>The nightly backup holds the database, not the recordings: they stay only on this server. To copy them off it, set <b>Recordings folder</b> and <b>Off-server copy of recordings</b> in Codefox Admin under <ServerSettingsLink href={adminCape} />, and press Restart there. Whoever runs the server then schedules the copy every 15 minutes, as the backup guide shows.</>
        : <>The nightly backup holds the database, not the recordings: they stay only on this server. To copy them off it, give them a disk of their own and an off-server store, then restart Cape: <code className={styles.mono}>foxden config set CAPE_DATA_DIR /mnt/cape-recordings --product cape</code>, <code className={styles.mono}>foxden config set CAPE_RECORDINGS_REMOTE &lt;remote&gt; --product cape</code> and <code className={styles.mono}>foxden restart --product cape</code>.</>}
    </Alert>}
    <Editor title="Recording policy" description="A call is recorded only when this is on and its number records too; each number has its own switch in Numbers." initial={{ recordCalls: view.recordCalls, retentionDays: view.retentionDays,
      // Stage 5d / 0079: sent only where the server reads one back (an older server's policy has none, and its PUT would refuse it).
      ...(view.pauseLimitSeconds !== undefined ? { pauseLimitSeconds: view.pauseLimitSeconds } : {}),
      ...(view.notice !== undefined ? { notice: view.notice } : {}), ...(view.noticeText !== undefined ? { noticeText: view.noticeText } : {}) }}
    aside={draft => <RetentionTape draft={draft} numbers={numbers.data?.numbers ?? null} capture={view.capture ?? null} copies={view.copies ?? null} />}
    // The answer carries what the line now records; the form keeps only the policy (a PUT naming `capture` is refused).
    save={async draft => { const { capture, copies, ...saved } = await request<View>("/api/admin/recording-policy", "PUT", draft); resource.setData({ ...saved, capture, copies }); return saved; }}>{(draft, set) => <>
    <Field name="recordCalls" label="Record calls" width="short">{props => <select {...props} className="fx-select" value={String(draft.recordCalls)} onChange={e => set({ ...draft, recordCalls: e.target.value === "true" })}><option value="true">On</option><option value="false">Off</option></select>}</Field>
    {draft.notice !== undefined && <Field name="notice" label="Tell inbound callers" width="short"
      hint={draft.notice ? "Spoken to each inbound caller just before they join the queue, while their call is recorded. Outbound calls carry no spoken notice."
        : "Off: inbound callers are not told their call is recorded. Check that the law where your callers are allows that."}>
      {props => <select {...props} className="fx-select" value={String(draft.notice)} onChange={e => set({ ...draft, notice: e.target.value === "true" })}><option value="true">On</option><option value="false">Off</option></select>}</Field>}
    {draft.notice && draft.noticeText !== undefined && <Field name="noticeText" label="Recording notice" hint={`What the caller hears, read by the phone line's voice. Up to ${NOTICE_MAX} characters.`}>
      {props => <textarea {...props} className="fx-textarea" rows={2} maxLength={NOTICE_MAX} required value={draft.noticeText} onChange={e => set({ ...draft, noticeText: e.target.value })} />}</Field>}
    <Field name="retentionDays" label="Retention (days)" hint="30–3650 days. Older recordings are deleted; the call log marks them as deleted by retention." width="short">{props => <input {...props} className="fx-input" type="number" min={RETENTION_MIN} max={RETENTION_MAX} required value={draft.retentionDays} onChange={e => set({ ...draft, retentionDays: e.target.valueAsNumber })} />}</Field>
    {draft.pauseLimitSeconds !== undefined && <Field name="pauseLimitSeconds" label="Pause limit (seconds)" width="short"
      hint={`${PAUSE_MIN}–${PAUSE_MAX} seconds (default ${PAUSE_DEFAULT}). When a sensitive-details pause runs this long the agent is prompted and the lead alerted. Recording never resumes on its own.`}>
      {props => <input {...props} className="fx-input" type="number" min={PAUSE_MIN} max={PAUSE_MAX} step={1} required value={draft.pauseLimitSeconds}
        onChange={e => set({ ...draft, pauseLimitSeconds: e.target.valueAsNumber })} />}</Field>}
  </>}</Editor>
    {/* Stage 5e (D3): whether each client's agents are told when a lead listens in. */}
    <Monitoring /></AdminPage>;
}
