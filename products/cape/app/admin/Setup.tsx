"use client";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import AdminPage from "./AdminPage";
import { ScopeLine } from "@/packages/brand/react/Frame";
import { SettingsSection } from "@/packages/brand/react/Layouts";
import { Alert, Progress } from "@/packages/brand/react/Notice";
import { Chip } from "@/packages/brand/react/controls";
import { Checkbox } from "@/packages/brand/react/Choice";
import Linked from "../components/Linked";
import { ApiError, useResource } from "./ui";
import { Led } from "./Instruments";
import { AI_STEP_DETAIL, displayNumber, inviteStep, numberReadiness, peopleStep, signInStep, waitReading, type NumberLike } from "./readiness";
import type { ProductRole } from "@/lib/auth/roles";
import { roleCount } from "@/lib/role-words";
import { useInAdmin } from "./InAdmin";
import { closingWords, hoursNow } from "./hours/tape";
import type { RecordingCapture } from "@/lib/recording/capture";
import { captureWords } from "@/lib/recording/capture-words";
import { countryName, outboundLayers, type OutboundStatusView } from "./calling/outbound-layers";
import type { AiPolicyView } from "@/lib/ai/api-types";
import type { SignInView } from "@/lib/admin/sign-in";
import styles from "./Admin.module.css";
import { safeSession } from "@/packages/brand/react/storage";

type SetupNumber = NumberLike & { e164: string };
type HealthRow = { key: string; tone: "on" | "warn" | "danger" | "off"; word: string; label: string; why?: string; fix?: string | null };
type Hours = { timeZone: string; weekly: { day: number; open: string; close: string }[]; days: { date: string; kind: "open" | "closed"; reason: string | null }[]; holidays: { date: string; observed: string; name: string }[]; set?: boolean };

/**
 * Setup as a checklist being completed: how far it has got (the library's Progress), then each step as a settings
 * section — its state a chip (done is success, a step to do needs doing, never the accent), the one next step's action
 * the primary, and under it the reading that makes it done: the numbers' marks, the queue's wait, who is active,
 * whether the line is open now.
 */
export default function Setup() {
  // Stage 6 B5: the phone provider comes first — nothing else matters until calls can reach Cape.
  // `health: null` — the checklist is Telnyx's; on Twilio the account is the server's environment (`configured`: its keys are set).
  const provider = useResource<{ health: { rows: HealthRow[] } | null; driver?: string; configured?: boolean }>("/api/admin/provider/health");
  // #1715: Twilio's own checklist, the same one Settings → Provider shows (its keys, numbers, both TwiML Apps, the engine).
  // Asked on every driver: on Telnyx it answers 409 `driver_setup_unsupported`, and is not read.
  const twilioCheck = useResource<{ health: { rows: HealthRow[] } }>("/api/admin/provider/twilio/health");
  const numbers = useResource<{ numbers: SetupNumber[]; instanceDriver?: string }>("/api/admin/numbers");
  const queue = useResource<{ queue: { name: string; maxWaitSeconds: number } }>("/api/admin/queue");
  const users = useResource<{ users: { role: ProductRole; active: boolean; invitedAt?: string | null }[] }>("/api/admin/users");
  const ai = useResource<AiPolicyView>("/api/admin/ai-policy");
  const signIn = useResource<SignInView>("/api/admin/sign-in");
  const hours = useResource<Hours>("/api/admin/hours");
  const policy = useResource<{ recordCalls: boolean; retentionDays: number; capture?: RecordingCapture }>("/api/admin/recording-policy");
  // 0079: what the line actually records — never "Recording on" while no call could be.
  const recordingWords = policy.data?.capture ? captureWords(policy.data.capture) : null;
  // 0081: every layer an outbound call passes — the engine's own switch first (`/api/admin/calling/status`).
  const outbound = useResource<{ status: OutboundStatusView }>("/api/admin/calling/status");
  const me = useResource<{ id: string }>("/api/me");
  const [tested, setTested] = useState(false);
  const key = me.data ? `cape-setup-test:${me.data.id}` : null;
  useEffect(() => { if (key) setTested(safeSession.get(key) === "1"); }, [key]);
  const hoursSet = hours.data ? hours.data.weekly.length > 0 : null;
  const readiness = (numbers.data?.numbers ?? []).map(number => ({ number, ...numberReadiness(number, { instanceDriver: numbers.data?.instanceDriver ?? null, hoursSet }) }));
  // Who takes calls: everyone active, Managers too; an unopened invitation counted apart, as invited (`peopleStep`).
  const people = peopleStep(users.data?.users ?? []);
  // AI is optional: off is a finished choice. On, it is set up only if what it needs is there to run.
  const aiOn = !!ai.data?.policy.transcribe;
  const aiRecorded = !ai.data?.recording || ai.data.recording.inbound || ai.data.recording.outbound;
  const aiFault = !!ai.data && aiOn && (!ai.data.gate.canEnable || !aiRecorded || !ai.data.transcription.reach.ok || (ai.data.policy.summarise && !ai.data.summaries.reach.ok));
  const aiConnected = ai.data?.transcription.reach.problem !== "not_connected";
  const now = hours.data ? hoursNow(hours.data, new Date()) : null;
  // Twilio has no in-app account setup: configured by the server's environment; its numbers are attached in Settings → Provider.
  const environmentOnly = provider.data?.health === null;
  const environmentConfigured = environmentOnly && provider.data?.configured !== false;
  // One rule on both drivers: the provider is set up when its checklist's key, numbers and engine rows are healthy — and
  // on Twilio its two TwiML Apps too, without which no agent can answer (softphone) or go available (headset check).
  const healthRows = (environmentOnly ? twilioCheck.data?.health.rows : provider.data?.health?.rows) ?? [];
  const needed = (environmentOnly ? ["key", "resources", "join-app", "preflight-app", "engine"] : ["key", "resources", "engine"]).map(key => healthRows.find(r => r.key === key));
  const notConnected = provider.error instanceof ApiError && ["provider_not_connected", "provider_credentials_unreadable"].includes(provider.error.code);
  const providerResource = notConnected ? { loading: false, error: null }
    : environmentOnly && environmentConfigured ? { loading: provider.loading || twilioCheck.loading, error: twilioCheck.error } : provider;
  // 0081: outbound calling is optional — off for the whole install is a finished choice; once switched on, every layer must let a call through.
  const out = outbound.data?.status;
  const outboundOff = out?.server.on === false;
  const geoRow = environmentOnly ? healthRows.find(r => r.key === "geo" && r.tone !== "on" && r.tone !== "off") : undefined;
  const providerLayer = out && out.provider?.driver === "telnyx" ? outboundLayers(out).find(l => l.key === "provider") : undefined;
  const providerWords = providerLayer && providerLayer.tone !== "on" ? providerLayer.words : null;
  const inAdmin = useInAdmin();
  const invite = inviteStep(inAdmin.people), signInWords = signInStep(inAdmin.setup);
  const steps: { path: string; label: string; action: string; detail: string; resource: { loading: boolean; error: unknown }; complete: boolean; reading?: ReactNode;
    chip?: string; href?: string; url?: string | null }[] = [
    { path: "provider", label: "Phone provider", action: "Set up provider",
      detail: environmentOnly ? "Your own Twilio account, set on the server. Point a number on it at Cape in Provider."
        : "Connect your own Telnyx account and let Cape check the number, the app and the engine are ready for calls.",
      resource: providerResource, complete: (!environmentOnly || environmentConfigured) && needed.every(r => r?.tone === "on"),
      reading: environmentOnly && !environmentConfigured ? <span><Led tone="off" />No Twilio account is set on the server</span>
        : notConnected ? <span><Led tone="off" />No Telnyx account connected</span>
        : healthRows.length ? <><span className={styles.readingLeds}>{healthRows.map(r => <span key={r.key}><Led tone={r.tone} />{r.label} · {r.word}</span>)}</span>
          {/* A country the account's geo permissions block is fixed in the Twilio Console, not in Cape: the row's words and fix in full. */}
          {geoRow && <span className={styles.readingNote} data-geo-row><Linked text={`${geoRow.why}.${geoRow.fix ? ` Fix: ${geoRow.fix}` : ""}`} /></span>}</> : null },
    { path: "home", href: "calling#where", label: "Home country", action: "Choose country",
      detail: "Where your numbers and the people you call are: a number typed without its country code is read as one of its numbers, and sales calls go only there.",
      resource: outbound, complete: !!out && out.home?.chosen !== false,
      reading: out?.home && <span><Led tone={out.home.chosen ? "on" : "off"} />{countryName(out.home.country)}{!out.home.chosen && " · not chosen yet"}</span> },
    { path: "numbers", label: "Number, brand and greeting", action: "Review numbers", detail: "Give each number the brand and greeting agents see when it rings, and choose its menu.", resource: numbers,
      complete: readiness.length > 0 && readiness.every(item => item.ready),
      reading: readiness.length ? <><span className={styles.readingLeds}>{readiness.map(item => <span key={item.number.e164}><Led tone={item.ready ? "on" : "off"} />{displayNumber(item.number.e164)}</span>)}</span><span>{readiness.filter(item => item.ready).length} of {readiness.length} ready</span></> : numbers.data ? <span>No numbers yet</span> : null },
    { path: "queue", label: "Queue", action: "Set up queue", detail: "Name the queue and choose how long callers wait before voicemail.", resource: queue, complete: !!queue.data?.queue.name,
      reading: queue.data && <><span><Led tone="on" />{queue.data.queue.name}</span><span>max wait <b>{waitReading(queue.data.queue.maxWaitSeconds)}</b></span></> },
    { path: "users", label: "Invite your agents", ...invite, resource: users, complete: people.complete, chip: people.chip,
      reading: users.data && <><span><Led tone={people.active ? "on" : "off"} /><b>{people.active}</b> {people.active === 1 ? "person takes" : "people take"} calls</span>
        {(["agent", "lead", "admin"] as const).map(role => <span key={role}>{roleCount(role, people.count(role))}</span>)}
        {people.invited > 0 && <span><b>{people.invited}</b> invited, not joined yet</span>}</> },
    { path: "hours", label: "Hours and holidays", action: "Set hours", detail: "Set the weekly schedule and any dated exceptions.", resource: hours, complete: !!hours.data?.timeZone && !!hours.data.weekly.length && hours.data.set !== false,
      // No calendar yet: answered at any time, but no outbound call until hours are saved (`no_line_hours`).
      reading: hours.data?.set === false ? <span><Led tone="off" />Not set · calls in answered at any time · outbound calling off</span> : now && <span><Led tone={now.open ? "on" : "off"} />{now.open ? "Open now" : "Closed now"}{now.change && <> · {closingWords(now.open, now.change)}</>}</span> },
    { path: "recording", label: "Recording", action: "Review recording", detail: "Choose whether calls are recorded, what callers are told, and how long recordings are kept.", resource: policy,
      // On, but no call this line could record (its profile unproven), is not configured.
      complete: !!policy.data && policy.data.retentionDays > 0 && recordingWords?.tone !== "warn",
      reading: policy.data && <><span><Led tone={recordingWords?.tone ?? (policy.data.recordCalls ? "on" : "off")} />{recordingWords?.label ?? (policy.data.recordCalls ? "Recording on" : "Recording off")}</span>
        {policy.data.capture?.inbound && <span>{policy.data.capture.outbound ? "inbound and outbound" : "inbound calls"}{policy.data.capture.notice ? " · callers told" : " · callers not told"}</span>}
        <span>kept <b>{policy.data.retentionDays}</b> days</span></> },
    { path: "calling", label: "Outbound calling", action: "Review calling",
      detail: outboundOff ? "Optional, only if your agents call out. It is off for this whole server: whoever runs the server can switch it on from the server’s settings, and then every layer below must let a call through."
        : "Every layer an outbound call passes must let it through: the server’s switch, a line, where calls may go, the phone provider’s own countries, who may make them, the line’s hours and the budget.",
      resource: outbound, complete: !!out && (out.ready || outboundOff), chip: outboundOff ? "Off" : undefined,
      reading: out && <><span className={styles.readingLeds}>{outboundLayers(out).map(l => <span key={l.key} title={l.words}><Led tone={l.tone} />{l.label}</span>)}</span>
        {/* Telnyx's profile countries in full (on Twilio, the Phone provider step above says its geo permissions). */}
        {providerWords && <span className={styles.readingNote} data-provider-layer><Linked text={providerWords} /></span>}</> },
    { path: "ai", label: "AI transcripts and summaries", action: "Review AI",
      detail: AI_STEP_DETAIL,
      resource: ai, complete: !!ai.data && !aiFault, chip: aiOn ? undefined : "Off",
      reading: ai.data && (aiOn
        ? <><span><Led tone={aiFault ? "warn" : "on"} />{aiFault ? "On, but not running" : ai.data.policy.summarise ? "Transcribing and summarising calls" : "Transcribing calls"}</span>
          {!ai.data.gate.canEnable && ai.data.gate.why && <span>{ai.data.gate.why}</span>}
          {!aiRecorded && <span>no call is recorded, so there is nothing to transcribe</span>}
          {!ai.data.transcription.reach.ok && <span>transcripts: <Linked text={ai.data.transcription.reach.detail} /></span>}
          {ai.data.policy.summarise && !ai.data.summaries.reach.ok && <span>summaries: <Linked text={ai.data.summaries.reach.detail} /></span>}</>
        : <><span><Led tone="off" />Off · nothing about a call leaves this server</span>
          {aiConnected ? <span>transcripts {ai.data.transcription.reach.ok ? "ready to switch on" : "can’t run yet"} · summaries {ai.data.summaries.reach.ok ? "ready to switch on" : "can’t run yet"}</span>
            : <span>{ai.data.transcription.reach.detail}</span>}</>) },
    { path: "sign-in", href: "users", label: "Sign-in", ...signInWords,
      resource: signIn, complete: !!signIn.data,
      // The doors and the grants are the server's facts: with Admin connected its setup page says them, not this step.
      reading: signInWords.url ? <span>Set for the whole suite in Codefox Admin</span> : signIn.data && <><span><Led tone="on" />{signIn.data.codefox ? "Passwords and single sign-on" : "Passwords and invite links"}</span>
        <span>Codefox Admin’s grants {signIn.data.access === "enforce" ? "enforced" : signIn.data.access === "shadow" ? "logged, nobody refused" : "not used"}</span></> },
  ];
  const checked = steps.every(step => !step.resource.loading);
  const done = steps.filter(step => step.complete).length + (tested ? 1 : 0);
  const total = steps.length + 1;
  const next = checked ? steps.find(step => !step.complete && !step.resource.error)?.path ?? (tested ? null : "test") : null;
  const all = checked && done === total;
  const state = (step: { complete: boolean; chip?: string; resource: { loading: boolean; error: unknown } }) =>
    step.resource.loading ? <Chip tone="quiet">Checking…</Chip> : step.resource.error ? <Chip tone="danger">Unable to check</Chip>
      : step.complete ? <Chip tone={step.chip ? "quiet" : "success"}>{step.chip ?? "Configured"}</Chip> : <Chip tone="warning">Needs attention</Chip>;
  const mark = (index: number) => <span className={styles.stepIndex}>{index + 1}</span>;
  return <AdminPage title="Set up your call centre" description="Work through these in order, then make a test call. “Configured” means the settings are saved. Only a real call proves the journey."
    scope={<ScopeLine scope={checked ? `${done} of ${total} done` : "Checking…"}>{all ? "· Ready for calls" : checked ? `· ${total - done} to go` : undefined}</ScopeLine>}>
    <Progress label="Setup progress" value={checked ? done : 0} max={total} indeterminate={!checked} />
    <div className={styles.live} aria-live="polite">{all && <Alert tone="success" live="off" title="Your centre is ready for calls.">Every step is configured and you made a test call. Agents can go available in the console.</Alert>}</div>
    <ol className={styles.steps}>
    {steps.map((step, index) => <li key={step.path} data-done={(checked && step.complete) || undefined} data-next={next === step.path || undefined}>
      <SettingsSection icon={mark(index)} title={step.label} description={step.detail}
        actions={<>{state(step)}{step.url
          ? <a className={`fx-btn fx-btn-sm ${next === step.path ? "fx-btn-primary" : ""}`} href={step.url}>{step.action}</a>
          : <Link className={`fx-btn fx-btn-sm ${next === step.path ? "fx-btn-primary" : ""}`} href={`/admin/${step.href ?? step.path}`}>{step.action}</Link>}</>}>
        {step.reading && <p className={styles.reading}>{step.reading}</p>}
      </SettingsSection>
    </li>)}
    <li data-done={tested || undefined} data-next={next === "test" || undefined}>
      <SettingsSection icon={mark(steps.length)} title="Test call" description="Go available in the console, call your number from a phone, and check the greeting, routing and recording."
        actions={<Link className={`fx-btn fx-btn-sm ${next === "test" ? "fx-btn-primary" : ""}`} href="/console">Open console</Link>}>
        <Checkbox label="I completed an inbound test call" description="Remembered for you in this browser tab only." checked={tested} disabled={!key} onChange={event => { setTested(event.target.checked); try { sessionStorage.setItem(key!, event.target.checked ? "1" : "0"); } catch { /* In-memory fallback. */ } }} />
      </SettingsSection>
    </li>
  </ol></AdminPage>;
}
