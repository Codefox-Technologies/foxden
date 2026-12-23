"use client";
import AdminPage from "../AdminPage";
import { CUSTOMERS, PHONE, ServerSettingsLink, useServerSettings } from "../InAdmin";
import { Alert } from "@/packages/brand/react/Notice";
import { Switch } from "@/packages/brand/react/Choice";
import { Editor, Field, Loading, request, useResource } from "../ui";
import { Led, Readout } from "../Instruments";
import { displayNumber, retentionEnd } from "../readiness";
import type { RecordingCapture } from "@/lib/recording/capture";
import { captureWords } from "@/lib/recording/capture-words";
import { NOTICE_MAX_CHARS as NOTICE_MAX } from "@/lib/recording/notice";
import styles from "../Admin.module.css";
import Ai from "./Ai";
import Fennec from "./Fennec";
import Monitoring from "./Monitoring";
type Policy = { recordCalls: boolean; retentionDays: number; pauseLimitSeconds?: number; notice?: boolean; noticeText?: string };
type Copies = { providerKeeps: boolean; offBox: boolean };
type View = Policy & { capture?: RecordingCapture; copies?: Copies };
const PAUSE_MIN = 30, PAUSE_MAX = 900, PAUSE_DEFAULT = 180;
const RETENTION_MIN = 30, RETENTION_MAX = 3650;
const dayWords = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const policyOf = (view: View): Policy => ({ recordCalls: view.recordCalls, retentionDays: view.retentionDays,
  // Sent only where the server reads one back (an older server's policy has none, and its PUT would refuse it).
  ...(view.pauseLimitSeconds !== undefined ? { pauseLimitSeconds: view.pauseLimitSeconds } : {}),
  ...(view.notice !== undefined ? { notice: view.notice } : {}), ...(view.noticeText !== undefined ? { noticeText: view.noticeText } : {}) });

export default function Recording() {
  const resource = useResource<View>("/api/admin/recording-policy");
  const numbers = useResource<{ numbers: { e164: string; recordCalls: boolean }[] }>("/api/admin/numbers");
  const view = resource.data, words = view?.capture ? captureWords(view.capture) : null;
  const adminCape = useServerSettings();
  const noNumber = !!view?.recordCalls && !!numbers.data && !numbers.data.numbers.some(n => n.recordCalls) && words?.tone !== "warn";
  const head = { title: "Recording and AI", description: `Which calls are recorded and for how long, what callers are told, and what happens to a call afterwards: its transcript, its summary and ${CUSTOMERS}.`,
    scope: view && <Readout tone={noNumber ? "warn" : words?.tone ?? (view.recordCalls ? "on" : "off")} value={noNumber ? "Not recording" : words?.label ?? (view.recordCalls ? "Recording on" : "Recording off")}
      label={`kept ${view.retentionDays} days`} detail={noNumber ? "no number records" : undefined} /> };
  if (!view) return <AdminPage {...head}><Loading resource={resource} /></AdminPage>;
  // One PUT carries the whole policy: each card sends its own part over what is saved.
  const put = async (part: Partial<Policy>) => {
    const { capture, copies, ...saved } = await request<View>("/api/admin/recording-policy", "PUT", { ...policyOf(resource.data!), ...part });
    resource.setData({ ...saved, capture, copies });
    return saved;
  };
  const list = numbers.data?.numbers ?? null, recording = list?.filter(n => n.recordCalls) ?? [];
  const now = new Date(), today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return <AdminPage {...head}>
    {/*
     * The nightly backup is the database's only. Recordings leave the server only by `deploy/backup.sh --recordings`, and
     * until it has run once (`copies.offBox`) they exist here alone.
     */}
    {view.copies && !view.copies.offBox && <Alert tone="warning" live="off" title="Recordings are not backed up" data-recordings-backup>
      <p>The nightly backup keeps your settings and call history, but not the recordings themselves. They are only on this server: if it is lost, so are they.</p>
      {adminCape
        ? <p>To copy them somewhere safe, set <b>Recordings folder</b> and <b>Off-server copy of recordings</b> in Foxden Admin under <ServerSettingsLink href={adminCape} />, then press Restart there.</p>
        : <p>Whoever runs the server can fix this: <code className={styles.mono}>foxden config set CAPE_DATA_DIR /mnt/cape-recordings --product cape</code>, <code className={styles.mono}>foxden config set CAPE_RECORDINGS_REMOTE &lt;remote&gt; --product cape</code>, then <code className={styles.mono}>foxden restart --product cape</code>.</p>}
    </Alert>}

    <Editor title="What is recorded" description="A call is recorded only while this is on and its number records too. Each number has its own switch under Numbers."
      initial={{ recordCalls: view.recordCalls, ...(view.notice !== undefined ? { notice: view.notice } : {}), ...(view.noticeText !== undefined ? { noticeText: view.noticeText } : {}) }}
      save={async draft => { const saved = await put(draft); return { recordCalls: saved.recordCalls, ...(saved.notice !== undefined ? { notice: saved.notice } : {}), ...(saved.noticeText !== undefined ? { noticeText: saved.noticeText } : {}) }; }}
      aside={() => <div className={styles.facts}>
        <p className={styles.state}><Led tone={noNumber ? "warn" : words?.tone ?? (view.recordCalls ? "on" : "off")} />{noNumber ? "Not recording" : words?.label ?? (view.recordCalls ? "Recording on" : "Recording off")}</p>
        {words && <p>{words.detail}</p>}
        {list && view.recordCalls && <p>Records on <b>{recording.length}</b> of <b>{list.length}</b> {list.length === 1 ? "number" : "numbers"}{list.length > recording.length && <>. Off on {list.filter(n => !n.recordCalls).map(n => displayNumber(n.e164)).join(", ")}</>}.</p>}
      </div>}>{(draft, set) => <>
      <Switch label="Record calls" description="Voicemails callers leave are always kept, even when this is off." checked={draft.recordCalls} onChange={e => set({ ...draft, recordCalls: e.target.checked })} />
      {draft.notice !== undefined && <Switch label="Tell callers their call is recorded" checked={draft.notice} onChange={e => set({ ...draft, notice: e.target.checked })}
        description={draft.notice ? "Callers hear the notice below before they join the queue. Calls you make carry no spoken notice."
          : "Off: callers are not told. Check that the law where your callers are allows that."} />}
      {draft.notice && draft.noticeText !== undefined && <Field name="noticeText" label="What callers hear" hint={`Read out by the standard phone voice. Up to ${NOTICE_MAX} characters.`}>
        {props => <textarea {...props} className="fx-textarea" rows={2} maxLength={NOTICE_MAX} required value={draft.noticeText} onChange={e => set({ ...draft, noticeText: e.target.value })} />}</Field>}
    </>}</Editor>

    <Editor title="How long recordings are kept" description="After this, a recording’s audio is deleted. The call stays in Calls, marked as deleted."
      initial={{ retentionDays: view.retentionDays }} save={async draft => ({ retentionDays: (await put(draft)).retentionDays })}>{(draft, set) => {
      const end = retentionEnd(today, draft.retentionDays), valid = end !== null && draft.retentionDays >= RETENTION_MIN && draft.retentionDays <= RETENTION_MAX;
      return <>
        <Field name="retentionDays" label="Keep recordings for (days)" width="short" hint={`${RETENTION_MIN} to ${RETENTION_MAX} days (10 years).`}>{props =>
          <input {...props} className="fx-input" type="number" min={RETENTION_MIN} max={RETENTION_MAX} required value={draft.retentionDays} onChange={e => set({ retentionDays: e.target.valueAsNumber })} />}</Field>
        {valid && <p className={styles.muted}>A call recorded today is deleted on <b>{dayWords(end!)}</b>.</p>}
        {/* Retention deletes Cape's copy only: say which copies it does not reach, rather than promise a deletion. */}
        {view.copies?.providerKeeps && <p className={styles.muted}>Your phone provider keeps its own copy of each recording, for as long as its own settings say. {PHONE} doesn’t delete that copy.</p>}
        {view.copies?.offBox && <p className={styles.muted}>Copies in this server’s off-server backups are not deleted with it.</p>}
      </>;
    }}</Editor>

    {view.pauseLimitSeconds !== undefined && <Editor title="Pausing for card details" description="An agent can pause the recording while a caller reads out card or ID numbers. Recording never starts again on its own."
      initial={{ pauseLimitSeconds: view.pauseLimitSeconds }} save={async draft => ({ pauseLimitSeconds: (await put(draft)).pauseLimitSeconds ?? draft.pauseLimitSeconds })}>{(draft, set) =>
      <Field name="pauseLimitSeconds" label="Remind after (seconds)" width="short" hint={`${PAUSE_MIN} to ${PAUSE_MAX} seconds. Default ${PAUSE_DEFAULT}. When a pause runs this long, the agent is reminded to start recording again and the team lead is told.`}>
        {props => <input {...props} className="fx-input" type="number" min={PAUSE_MIN} max={PAUSE_MAX} step={1} required value={draft.pauseLimitSeconds} onChange={e => set({ pauseLimitSeconds: e.target.valueAsNumber })} />}</Field>}</Editor>}

    <Monitoring />
    <Ai />
    <Fennec />
  </AdminPage>;
}
