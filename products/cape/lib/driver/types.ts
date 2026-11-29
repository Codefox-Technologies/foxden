import type { AgentDocumentPlan } from "@/lib/engine/plan/agent";
import type { InboundDocumentPlan } from "@/lib/engine/plan/inbound";
import type { MenuDocumentPlan } from "@/lib/engine/plan/menu";
import type { VoicemailDocumentPlan } from "@/lib/engine/plan/voicemail";
import type { SupervisorDocumentPlan } from "@/lib/engine/plan/supervisor";
import type { TerminationLookup } from "@/lib/outbound/billing";

/**
 * The provider-neutral voice driver interface (driver slice 0; DR §4.2, `05`
 * v3 §3.1). The engine, executor, reconciler, recording import and worker
 * talk to a phone network only through these types; `lib/driver/twilio/` is
 * the one implementation, and `lib/driver/index.ts` picks it.
 *
 * The split between `VoiceDriver` and `DriverConnection` is the trust split
 * `05` EX-6 already draws: rendering, identity checks and terminal-status
 * knowledge need no credential and run in the Next routes; the REST client,
 * the reads and the browser-credential mint hold the API key and exist only
 * in the worker, once `connect` has been given the environment.
 */
export const DRIVER_IDS = ["twilio", "telnyx"] as const;
export type DriverId = (typeof DRIVER_IDS)[number];

/** Drivers the engine can run on. `telnyx` since slice 2 (inbound, voicemail, outage fallback); its agent leg since slice 3. */
export const IMPLEMENTED_DRIVERS: readonly DriverId[] = ["twilio", "telnyx"];

/** A browser softphone credential, shared with the console's `SoftphoneAdapter`
 * (slice 0b). `identity`, `ttlSeconds` and `edge` are the fields the console
 * already reads; `edge` is Twilio's and `null` for a driver without one. */
export interface DeviceCredential {
  driver: DriverId;
  token: string;
  /** ISO 8601. */
  expiresAt: string;
  identity: string;
  ttlSeconds: number;
  edge: string | null;
  /** Review E0 A1: present (false) only where the instance driver cannot hold; the console then offers no Hold. */
  holds?: false;
}

/** Synchronous instruction documents, for drivers that answer calls with one
 * (TwiML, TeXML). Each renders only the committed plan it is given. */
export interface DocumentRenderer {
  contentType: string;
  inbound(plan: InboundDocumentPlan): string;
  agent(plan: AgentDocumentPlan): string;
  menu(plan: MenuDocumentPlan): string;
  voicemail(plan: VoicemailDocumentPlan): string;
  hangup(): string;
  /** Stage 5e: a lead's browser leg, joined MUTED to the caller's room (listen); whisper and barge are `setMember` updates. */
  supervisor(plan: SupervisorDocumentPlan): string;
}

/**
 * The executor's five mutations (`05` v3 §4; `lib/executor/cleanup.ts`). Each
 * is sent behind `prepareSubmission` and the egress gate by its dispatcher;
 * the driver only sends. The field names predate the seam and are kept, since
 * every dispatcher test injects these shapes: `accountSid` is the provider
 * scope, `callSid` the provider's id for a leg, `conferenceSid` for a session.
 */
export type TerminateCall = (identity: { accountSid: string; callSid: string }) => Promise<void>;
/** SP-4: participant hold on the customer's leg in its conference. A driver whose
 * `holdEvidence` is `read-after-write` supplies the hold audio itself (Telnyx: ours). */
export type HoldParticipant = (identity: { accountSid: string; conferenceSid: string; callSid: string; hold: boolean;
  /** Stage 5c: set only where the driver's `isolatesHeldMember.consultHoldMutes` says a hold alone does not cut the caller
   * off (the spike's fallback) — the consult hold then mutes too, and every unhold unmutes. Absent = hold alone. */
  mute?: boolean }) => Promise<void>;
/** 0018: the external party's leg, into the caller's session. The provider's id for the new leg comes back.
 * Plan 03 P1: `purpose: "outbound-customer"` is an outbound call's customer, dialled into the agent's room (CL-2: it
 * ends the room on exit; its answer is reported); absent = the external transfer's leg, as before. */
export type OriginateParticipant = (identity: { accountSid: string; conferenceSid: string; to: string; from: string; label: string;
  ringTimeoutSeconds: number; maxSeconds: number; purpose?: "external-transfer" | "outbound-customer" }) => Promise<{ callSid: string }>;
/** E4 / RP-5: a recording of one leg; the provider's recording id comes back. */
export type StartRecording = (identity: { accountSid: string; callSid: string; channels: number }) => Promise<{ recordingSid: string }>;
/** MW-1: a live leg moved to an enumerated document, already rendered (the submission records exactly what is sent).
 * `stopCallRecordings` (review E7 B2): a call recording of ours may be running on the leg (profile B); a driver that
 * cannot rely on the provider letting the document's `<Record>` run beside it stops it first (Telnyx). Twilio ignores it. */
export type RedirectCall = (identity: { accountSid: string; callSid: string; twiml: string; stopCallRecordings?: boolean;
  /** telnyx-recheck: the provider sids of our own call recordings that may still run on the leg — stopped even where the
   * provider's list does not show them (Telnyx never lists a running recording). */
  recordingSids?: string[] }) => Promise<void>;

/** Stage 5d (plan 04 Phase 3): pause or resume one call recording (Telnyx: `Status=paused|in-progress`). A 2xx proves
 * only that the provider took the request; the executor reads the recording back for the effect (`recording.pause`):
 * up to `RECORDING_PAUSE_READS` reads `RECORDING_PAUSE_READ_GAP_MS` apart, which a driver's send budget must cover. */
export const RECORDING_PAUSE_READS = 2;
export const RECORDING_PAUSE_READ_GAP_MS = 500;
/** Twilio parity: the provider's own word on the recording after the update (`status`), where its response carries one —
 * the proof on a driver whose reads never show a pause (`RecordingPauseCapability.proof: "response"`). */
export type SetRecordingPaused = (identity: { accountSid: string; callSid: string; recordingSid: string; paused: boolean }) => Promise<void | { status: string }>;

/**
 * Stage 5e (plan 04 Phase 4): a lead's participant in the caller's room, set to one supervision mode — listen
 * (`muted`, not coaching), whisper (unmuted, coaching `coachCallSid`: "the participant being coached is the only
 * participant who can hear the participant who is coaching"), barge (unmuted, not coaching). Convergent; a 2xx proves
 * only that the provider took it: the executor reads the participant back (`muted`, `coaching`, `coachingCallSid`).
 */
export type SetMember = (identity: { accountSid: string; conferenceSid: string; callSid: string; muted: boolean; coaching: boolean;
  coachCallSid: string | null }) => Promise<void>;

export interface ProviderMutations {
  terminate: TerminateCall;
  hold: HoldParticipant;
  originateIntoSession: OriginateParticipant;
  startRecording: StartRecording;
  redirect: RedirectCall;
  setRecordingPaused: SetRecordingPaused;
  /** Stage 5e: a supervisor's mode (both drivers since Twilio parity, ruling 18 reversed). */
  setMember: SetMember;
}

/**
 * Review E7 C4: each mutation's worst-case wall time in ms, as the driver's own
 * request timeouts bound it — every provider request the executor makes for that
 * one command, including a `read-after-write` hold's read-back. The serial tick
 * renews its leases before a send the remaining lease could not cover, and the
 * fence (`prepareSubmission`) refuses one it still cannot: a send never starts
 * with less lease left than its budget, and a hung one still loses authority.
 */
export type SendBudgets = Record<keyof ProviderMutations, number>;

/**
 * The driver's read API, as the reconciler (RN-8) and the takeover inventory
 * (FX-6) use it. Reads only: nothing here can change provider state, which is
 * why these calls do not pass the egress gate and may run while dispatch is
 * still closed for recovery.
 *
 * What a read can mean is fixed by `06` §4.2 and is the caller's business, not
 * the driver's: a 404 or an empty list is `absent-now` and never
 * `never-executed` (ES-5); a timeout or a 5xx throws and is
 * `execution-unknown`.
 */
export interface ProviderReads {
  /** `null` is the provider's 404 for this CallSid. */
  fetchCall(account: string, callSid: string): Promise<{ status: string } | null>;
  listCallRecordings(account: string, callSid: string): Promise<Array<{ sid: string; status: string }>>;
  /** `null` is the provider's 404: the call is not (now) a participant. Stage 5e: `coaching` / `coachingCallSid` where the
   * read carries them (Telnyx TeXML's participant resource does: `coaching`, `coaching_call_sid`). */
  fetchParticipant(account: string, conferenceSid: string, callSid: string): Promise<ParticipantRead | null>;
  /** One page of in-progress resources; `next` fetches the following page, or is null on the last. */
  listInProgress(kind: "calls" | "conferences"): Promise<InventoryPage>;
  /** 0018: a conference's current participants with their labels (our `leg_` ids); `null` is the conference's 404. */
  listParticipants?(account: string, conferenceSid: string): Promise<Array<{ callSid: string; label: string | null }> | null>;
  /** Telnyx slice 6: the participant our `Label` names, where the provider addresses one by label (TeXML; its
   * list carries no labels). `null` is its 404; `status` is the participant's (connecting | connected | completed). */
  fetchParticipantByLabel?(account: string, conferenceSid: string, label: string): Promise<{ callSid: string; status: string } | null>;
  /** Review F1b: one conference as the provider has it now — `completed` once it has ended (both providers keep an ended
   * conference readable); `null` is its 404, absent-now and never proof that it ended (OB-19). */
  fetchConference?(account: string, conferenceSid: string): Promise<{ status: string } | null>;
  /** Telnyx slice 7: the in-progress conference our committed document named (its `FriendlyName`, our `med_`), for a
   * join whose room was never bound (every callback lost). `null` when there is none, or more than one. A read, never a binding. */
  findConference?(account: string, friendlyName: string): Promise<string | null>;
  /** 0018: calls to one number from one of ours, started after an instant — an origination whose response was lost. */
  listCalls?(account: string, filter: { to: string; from: string; startedAfter: Date }): Promise<Array<{ sid: string; status: string }>>;
}
export interface InventoryPage { sids: string[]; next: (() => Promise<InventoryPage>) | null }
export interface ParticipantRead { hold: boolean; muted?: boolean; coaching?: boolean; coachingCallSid?: string | null }

/** RC-5/RC-6: one recording's audio, fetched from the provider's own host only. A 404 is "not ready yet". */
/** `status` 404 without a `fault` = not ready, ask again next pass. Any other non-200, or any `fault`, fails the import with that fault (else `http_<status>`). */
export type DownloadRecording = (ref: { scope: string; id: string }, channels: number) => Promise<{ status: number; body: Buffer; fault?: string }>;

/** Telnyx slice 7: delete the provider's copy of a recording. `absent` is the provider's 404 (already gone); anything else throws. */
export type DeleteRecording = (ref: { scope: string; id: string }) => Promise<"deleted" | "absent">;

/** A voicemail the out-of-domain fallback recorded while we were down (`00` §2.4, VM-1): a finished
 * mono recording made by the fallback document, on an ended call to one of our numbers. */
export interface OutageRecording {
  call: { id: string; from: string | null; startTime: Date | null; endTime: Date | null };
  recording: { id: string; durationSeconds: number | null; startTime: Date | null };
  /** Decision D23: the provider's own records prove it routed this call to this instance, so the recording is
   * ours alone and its provider copy may be deleted after our verified import. False wherever that is not proven. */
  routedHere: boolean;
}
export interface OutageListing {
  /** The provider scope the ids live in (Twilio: the account). */
  scope: string;
  /**
   * Ended calls to `to` started after `startedAfter` (at most `limit` listed, every page followed), each announced, then
   * its fallback recordings. Lazy. `known` (stage 3d): a call already read, long enough after it ended, with no
   * fallback recording on it — not asked again.
   */
  list(args: { to: string; startedAfter: Date; limit: number }): AsyncIterable<{ kind: "call"; known?: boolean } | ({ kind: "recording" } & OutageRecording)>;
}

/** PO-4 / SP-2: browser credentials scoped to the join path (or the pre-flight echo), identity = the agent session.
 * Stage 5e: `monitor` is a lead's, for one supervision; `agentSessionId` is then the lead's monitor session (`mon_`). */
export type CredentialPurpose = "call" | "preflight" | "monitor";
export interface DeviceCredentials {
  /** False when this instance has nowhere for that purpose to reach (Twilio: no pre-flight App configured). */
  canMint(purpose: CredentialPurpose): boolean;
  /** Twilio signs locally; Telnyx asks its API for a telephony credential and its token (slice 3). */
  mint(args: { agentSessionId: string; purpose: CredentialPurpose }): DeviceCredential | Promise<DeviceCredential>;
  /** Housekeeping the worker runs beside the tick, never in a mint (Telnyx: expired credentials); how many it removed. */
  sweepExpired?(opts?: { stopped?: () => boolean }): Promise<number>;
}

/** Identity read from a verified instruction request's own fields (OB-6 / 9L A3): exactly one of each, or it throws. */
export interface InstructionIdentity {
  inbound(body: string, scope: string): { callId: string; to: string; from: string | null };
  menu(body: string, scope: string): { callId: string; digits: string | null };
  /** `identity`: the device the provider asserts placed the leg (Twilio: `client:<agentSessionId>`), or null where the
   * provider asserts none it cannot be told by the page (Telnyx) — the join token alone then names the session. */
  agentJoin(body: string, scope: string, joinApp: string | null): { callId: string; identity: string | null };
}

/** OB-9 / rulings 27–28: what a bearer-carrying receipt kept and omitted. Each driver names its own field policy. */
export interface ReceiptRedaction {
  tokenHashes: string[];
  bodyRedacted: boolean;
  fieldPolicy: { id: string } & Record<string, unknown>;
}

/** 9L A7: how a delivery was verified, persisted with it — never a secret. */
export interface VerificationEvidence {
  result: { valid: true; keyUsed: "current" | "previous" } | { valid: false; reason: string };
  validator: string;
  mode: string;
  keyIds: Record<string, string>;
  configId: string;
}

/** A webhook after the driver's own verification (OB-6: against a URL rebuilt
 * from our configured base, never a request header). `null` from `verify` is
 * a body over the size bound. Nothing in it is trusted unless `result.valid`. */
export interface VerifiedDelivery {
  receivedAt: Date;
  rawBody: Uint8Array;
  contentType: string | null;
  /** The form fields, when the body was a form. */
  params: URLSearchParams | null;
  /** The URL the signature covered. */
  url: string;
  result: VerificationEvidence["result"];
  evidence: VerificationEvidence;
  /** This instance's configured provider scope — the `providerScope` its adapter
   * bindings are made under (Twilio: the account SID). Null without credentials,
   * or where the driver's account is not configured (Telnyx, until slice 2). */
  scope: string | null;
}

/**
 * A verified recording-status callback, read (E4, profile V). Values the
 * engine does arithmetic on stay the provider's raw strings so that parsing
 * is the engine's, exactly as before the seam. `null` from the reader is a
 * malformed callback (quarantined).
 */
export interface RecordingStatusFact {
  scope: string;
  recordingId: string;
  callId: string | null;
  status: "in-progress" | "completed" | "absent";
  startedAt: string | null;
  /** Reliability B: when capture ended, where the callback says (Telnyx's `RecordingEndTime`; Twilio sends none).
   * With `startedAt` it is the provider's millisecond length, where `durationSeconds` is whole seconds. */
  endedAt: string | null;
  durationSeconds: string | null;
  channels: string | null;
  errorCode: string | null;
}

/**
 * Stage 5c (plan 04 Phase 2, §5 risk 1): a consult runs in the caller's own room with the caller on participant hold
 * (decision D1), so it is safe only where a held member is cut off from the room BOTH ways — the caller hears neither
 * agent, and neither agent hears the caller. Phase 0's spike item 1 is the real call that says so; until its result is
 * recorded here as `evidenceRef`, consult is refused (`consult_unproven`, PRODUCT.md rule 4: no evidence = no).
 * If the spike says a hold alone is NOT enough, set `consultHoldMutes: true` with the evidence for hold + mute: the
 * consult's hold then also sends `Muted=true` (and every unhold `Muted=false`), proven by the same read-back.
 */
export interface HeldMemberIsolation { evidenceRef: string | null; consultHoldMutes: boolean }

/**
 * Stage 5f (plan 04 Phase 5): consulting an allowlisted OUTSIDE number — the destination dialled into the caller's room
 * while the agent stays in it and the caller is on the consult's hold. It rests on `isolatesHeldMember` too, but a
 * phone line in the room (not a browser) is its own claim: the house proof rule switches it on only by citing its own
 * passing real run (`warm-external`, with busy and no-answer). Until then it is refused (`consult_external_unproven`)
 * and the consult picker offers no outside numbers.
 */
export interface ExternalConsultCapability { evidenceRef: string | null }

/**
 * Stage 5d (plan 04 Phase 3, §5 risk 2): pausing a call's recording for sensitive details. Telnyx pauses a call-leg
 * recording (`Status=paused`) and its recordings list reads the status back, so the pause is proven by that read — but
 * what the gap becomes in the file (silence inserted, or cut out) and whether a hold keeps it paused are undocumented.
 * Plan 04 Phase 0 spike item 2 (`scripts/harness/spike-04.ts`) is the real call that says; until its run is recorded
 * here as `evidenceRef`, Pause recording is refused (`pause_unproven`, PRODUCT.md rule 4: no evidence = no) and the
 * console says "This line can't pause recording yet". The import finds the gap either way (`lib/recording/pause-gap.ts`).
 */
export interface RecordingPauseCapability {
  evidenceRef: string | null;
  /**
   * Twilio parity (first real Twilio pause, `int_r2EYVJFvvDrqd0pQ`): what proves a pause or resume took.
   * `read` (absent; Telnyx): the call's recordings list read back shows `paused` / `in-progress`. `response`
   * (Twilio): its list shows a running recording as running whether paused or not (`05` RC-12 v2), so the update's
   * own response status is the proof, and a list read can only say the recording is over.
   */
  proof?: "read" | "response";
}

/**
 * Stage 5e (plan 04 Phase 4, §5 risk 3; `05` v3 SV-1 … SV-3): what each supervision mode rests on, as the register says
 * it. `"no"` — no path to evidence on this driver (neither driver today; ruling 18 was reversed); `"unknown"` — the provider documents it but no
 * real call has proven it, which behaves as no (PRODUCT.md rule 4): the mode is refused visibly; `{ evidenceRef }` —
 * the harness's `supervise` hear-matrix passed for it on a real call (the run's call ids). Each mode flips on its own:
 * if whisper fails its matrix, listen and barge still ship and whisper stays refused.
 */
export type SupervisionModeName = "listen" | "whisper" | "barge";
export type SupervisionEvidence = "no" | "unknown" | { evidenceRef: string };

export interface VoiceDriver {
  id: DriverId;
  /** Verify a webhook before anything reads it. Each driver's routes call their own (DR §4.5). */
  verify(req: Request): Promise<VerifiedDelivery | null>;
  /** The provider's terminal call statuses: the reconciler's "the leg is over". */
  isTerminalCallStatus(status: string): boolean;
  /** Present for drivers whose calls fetch synchronous instruction documents. */
  render?: DocumentRenderer;
  instruction: InstructionIdentity;
  /** G7: the provider's id formats. Strict on purpose — OBS-2/24 controls, not decoration. */
  ids: { call(value: string): boolean; recording(value: string): boolean };
  readRecordingStatus(body: string): RecordingStatusFact | null;
  /**
   * Whether an agent can be joined to this driver's calls. False = no line on
   * this instance is ever "staffed" (MW-2), whatever `agent_sessions` says — a
   * session left active across a driver switch must not send a caller into a
   * queue nobody can answer (DY A1). Telnyx flips it in slice 3.
   */
  joinsAgents: boolean;
  /**
   * Whether the executor can put a conference member on hold (`member.hold`).
   * False = the agent's Hold is refused before anything is decided
   * (`hold_unsupported`, review E0 A1), and a lost agent leg re-queues the
   * caller instead of holding them (E0 A2). Telnyx holds since slice 4.
   */
  holdsMembers: boolean;
  /**
   * What proves a `member.hold` took effect (DR G2). `event`: the provider's own
   * conference hold callback (Twilio's `participant-hold` → `member.held`).
   * `read-after-write`: the provider sends none (Telnyx), so the participant is
   * fetched back after the update and its `hold` is the evidence — the executor
   * reads once after an accepted update, the RN-8 reconciler thereafter
   * (`lib/engine/reattach.ts` `onHoldRead`). Such a hold's time is "confirmed by
   * a read at", never a provider-asserted instant.
   */
  holdEvidence: "event" | "read-after-write";
  /** Whether `render.menu` can spell the DTMF menu (0013). False = a menu-routed
   * number that would queue gets the no-agents voicemail instead (E0 B3). */
  answersMenus: boolean;
  /** Whether the provider's recording duration is the delivered file's length.
   * False = it is only an upper bound (Telnyx reported 7 s for a 5.58 s WAV and
   * 11 s for 6.5 s), so the importer refuses only a file longer than it
   * (by more than 1 s: the bound is `endedAt − startedAt` where the callback has both). */
  recordingDurationExact: boolean;
  /**
   * Plan 03 P1: whether an agent can place an outbound call on this driver — the customer dialled into the agent's
   * room by `originateIntoSession` with purpose `outbound-customer`. False = the dial decision refuses
   * (`outbound_unsupported`) and the fence refuses any such command, so nothing is ever sent (PRODUCT.md rule 4: a
   * capability with no evidence behaves as "no"). Telnyx since P1; Twilio is built and waits for its first real outbound run
   * (the spike's `CAPE_TEST_ONLY_ASSUME_OUTBOUND` until then: `lib/engine/outbound.ts` `placesOutbound`).
   */
  placesOutboundCalls: boolean;
  /** Stage 5c: what consult relies on (`HeldMemberIsolation`); `unsupported` = no path to evidence on this driver. */
  isolatesHeldMember: HeldMemberIsolation | "unsupported";
  /** Stage 5f: what consulting an outside number relies on (`ExternalConsultCapability`). */
  consultsExternal: ExternalConsultCapability | "unsupported";
  /** Stage 5d: what Pause recording relies on (`RecordingPauseCapability`); `unsupported` = no path to evidence on this driver. */
  recordingPause: RecordingPauseCapability | "unsupported";
  /** Stage 5e: what each supervision mode rests on (`SupervisionEvidence`). */
  supervises: Record<SupervisionModeName, SupervisionEvidence>;
}

export interface DriverConnection {
  driver: DriverId;
  /** The provider scope every binding this connection makes lives in (Twilio: the account SID). */
  scope: string;
  /** The media region committed into plans and originations; null = the provider's own default. */
  region: string | null;
  mutations: ProviderMutations;
  /** What each of `mutations` can take at worst (review E7 C4). */
  sendBudgets: SendBudgets;
  reads: ProviderReads;
  downloadRecording: DownloadRecording;
  /** Telnyx slice 7 (Twilio since Twilio parity): absent on a driver that does not delete provider copies. */
  deleteRecording?: DeleteRecording;
  outage: OutageListing;
  /** The join app a browser leg must arrive through (Twilio: the TwiML App); null = no softphone on this instance. */
  joinApp: string | null;
  /** Null exactly when `joinApp` is. */
  deviceCredentials: DeviceCredentials | null;
  /** tw-parity review I1 (Twilio): one Call resource's price, for the ledger's bill (`twilioLegBill`); null is its 404.
   * Absent where bills are read another way (Telnyx: `lib/provider` `billReads`). */
  callPrice?: (callSid: string) => Promise<{ status: string; price: string | null; priceUnit: string | null; duration: string | null } | null>;
  /** Review I2 / 0081 (Twilio): a country's outbound price list, prefix by prefix (`lib/outbound/rate-warm.ts` keeps it in
   * `call_rate_prefixes`). Absent where the unrated bound is a ceiling (Telnyx). */
  terminationPrices?: TerminationLookup;
  /** Whether the account's geo permissions let it call a country's ordinary numbers — read in the
   * background for each country Settings → Calling allows (`lib/outbound/country-permissions.ts`), never in a dial. Absent
   * where the countries are Cape's own setting (Telnyx: its outbound profile). */
  countryPermission?: CountryPermissionRead;
  /** Recover verified status callbacks stranded between intake and normalization, each receipt through `each`
   * (review EB B2: the worker's `tickItem`, so one receipt that cannot be normalized never stops the tick). */
  normalizePending(each?: EachItem): Promise<void>;
}

/** One country as the provider says it (`unknown`: the read failed, and `why` says how). Never throws. */
export type CountryPermissionRead = (country: string) => Promise<{ state: "allowed" | "blocked" | "unknown"; why: string | null }>;

/** Runs one item of a sweep; false when it failed and was skipped (review EB B2, the engine's `tickItem`). */
export type EachItem = (sweep: string, itemId: string, work: () => Promise<unknown>) => Promise<boolean>;
