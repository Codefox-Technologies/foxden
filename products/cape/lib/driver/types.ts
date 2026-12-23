import type { AgentDocumentPlan } from "@/lib/engine/plan/agent";
import type { InboundDocumentPlan } from "@/lib/engine/plan/inbound";
import type { MenuDocumentPlan } from "@/lib/engine/plan/menu";
import type { VoicemailDocumentPlan } from "@/lib/engine/plan/voicemail";
import type { SupervisorDocumentPlan } from "@/lib/engine/plan/supervisor";
import type { TerminationLookup } from "@/lib/outbound/billing";

/**
 * The engine, executor, reconciler, recording import and worker talk to a phone network only through these types.
 * `VoiceDriver` needs no credential and runs in the Next routes; `DriverConnection` holds the API key and exists only
 * in the worker.
 */
export const DRIVER_IDS = ["twilio", "telnyx"] as const;
export type DriverId = (typeof DRIVER_IDS)[number];

export const IMPLEMENTED_DRIVERS: readonly DriverId[] = ["twilio", "telnyx"];

export interface DeviceCredential {
  driver: DriverId;
  token: string;
  expiresAt: string;
  identity: string;
  ttlSeconds: number;
  edge: string | null;
  holds?: false;
}

export interface DocumentRenderer {
  contentType: string;
  inbound(plan: InboundDocumentPlan): string;
  agent(plan: AgentDocumentPlan): string;
  menu(plan: MenuDocumentPlan): string;
  voicemail(plan: VoicemailDocumentPlan): string;
  hangup(): string;
  supervisor(plan: SupervisorDocumentPlan): string;
}

/**
 * Each is sent behind `prepareSubmission` and the egress gate by its dispatcher; the driver only sends. `accountSid`
 * is the provider scope, `callSid` the provider's id for a leg, `conferenceSid` for a session.
 */
export type TerminateCall = (identity: { accountSid: string; callSid: string }) => Promise<void>;
/**
 * Participant hold on the customer's leg in its conference. A driver whose `holdEvidence` is `read-after-write`
 * supplies the hold audio itself (Telnyx: ours).
 */
export type HoldParticipant = (identity: { accountSid: string; conferenceSid: string; callSid: string; hold: boolean;
  /** Set only where a hold alone does not cut the caller off: the consult hold then mutes too, and every unhold unmutes. */
  mute?: boolean }) => Promise<void>;
/**
 * `purpose: "outbound-customer"` is an outbound call's customer, dialled into the agent's room: it ends the room on
 * exit. Absent: an external transfer's leg.
 */
export type OriginateParticipant = (identity: { accountSid: string; conferenceSid: string; to: string; from: string; label: string;
  ringTimeoutSeconds: number; maxSeconds: number; purpose?: "external-transfer" | "outbound-customer" }) => Promise<{ callSid: string }>;
/** A recording of one leg; the provider's recording id comes back. */
export type StartRecording = (identity: { accountSid: string; callSid: string; channels: number }) => Promise<{ recordingSid: string }>;
/** `stopCallRecordings`: a call recording of ours may be running on the leg. Telnyx stops it first; Twilio ignores it. */
export type RedirectCall = (identity: { accountSid: string; callSid: string; twiml: string; stopCallRecordings?: boolean;
  /** Stopped even where the provider's list does not show them: Telnyx never lists a running recording. */
  recordingSids?: string[] }) => Promise<void>;

/**
 * Pause or resume one call recording (Telnyx: `Status=paused
 * in-progress`). A 2xx proves only that the provider took the request; the executor reads the recording back for the
 * effect (`recording.pause`): up to `RECORDING_PAUSE_READS` reads `RECORDING_PAUSE_READ_GAP_MS` apart, which a
 * driver's send budget must cover.
 */
export const RECORDING_PAUSE_READS = 2;
export const RECORDING_PAUSE_READ_GAP_MS = 500;
/**
 * The provider's own word on the recording after the update (`status`), where its response carries one: the proof on
 * a driver whose reads never show a pause (`RecordingPauseCapability.proof: "response"`).
 */
export type SetRecordingPaused = (identity: { accountSid: string; callSid: string; recordingSid: string; paused: boolean }) => Promise<void | { status: string }>;

/**
 * Listen: `muted`, not coaching. Whisper: unmuted, coaching `coachCallSid`, who alone hears the coach. Barge:
 * unmuted, not coaching. Convergent; a 2xx proves only that the provider took it, so the executor reads the
 * participant back.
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
  setMember: SetMember;
}

/**
 * Each mutation's worst-case wall time in ms, read-back included. The tick renews its leases before a send the
 * remaining lease could not cover, and the fence refuses one it still cannot: a send never starts with less lease
 * left than its budget.
 */
export type SendBudgets = Record<keyof ProviderMutations, number>;

/**
 * Reads only: nothing here can change provider state, so these calls do not pass the egress gate and may run while
 * dispatch is closed for recovery. A 404 or an empty list is `absent-now`, never `never-executed`; a timeout or a 5xx
 * throws and is `execution-unknown`.
 */
export interface ProviderReads {
  fetchCall(account: string, callSid: string): Promise<{ status: string } | null>;
  listCallRecordings(account: string, callSid: string): Promise<Array<{ sid: string; status: string }>>;
  /** `null` is the provider's 404: the call is not a participant now. */
  fetchParticipant(account: string, conferenceSid: string, callSid: string): Promise<ParticipantRead | null>;
  listInProgress(kind: "calls" | "conferences"): Promise<InventoryPage>;
  listParticipants?(account: string, conferenceSid: string): Promise<Array<{ callSid: string; label: string | null }> | null>;
  fetchParticipantByLabel?(account: string, conferenceSid: string, label: string): Promise<{ callSid: string; status: string } | null>;
  /**
   * One conference as the provider has it now: `completed` once it has ended (both providers keep an ended conference
   * readable); `null` is its 404, absent-now and never proof that it ended.
   */
  fetchConference?(account: string, conferenceSid: string): Promise<{ status: string } | null>;
  /**
   * The in-progress conference our committed document named (its `FriendlyName`, our `med_`), for a join whose room was
   * never bound (every callback lost). `null` when there is none, or more than one. A read, never a binding.
   */
  findConference?(account: string, friendlyName: string): Promise<string | null>;
  listCalls?(account: string, filter: { to: string; from: string; startedAfter: Date }): Promise<Array<{ sid: string; status: string }>>;
}
export interface InventoryPage { sids: string[]; next: (() => Promise<InventoryPage>) | null }
export interface ParticipantRead { hold: boolean; muted?: boolean; coaching?: boolean; coachingCallSid?: string | null }

/** One recording's audio, fetched from the provider's own host only. A 404 is "not ready yet". */
/** `status` 404 without a `fault` = not ready, ask again next pass. Any other non-200, or any `fault`, fails the import with that fault (else `http_<status>`). */
export type DownloadRecording = (ref: { scope: string; id: string }, channels: number) => Promise<{ status: number; body: Buffer; fault?: string }>;

export type DeleteRecording = (ref: { scope: string; id: string }) => Promise<"deleted" | "absent">;

/**
 * A voicemail the out-of-domain fallback recorded while we were down: a finished mono recording made by the fallback
 * document, on an ended call to one of our numbers.
 */
export interface OutageRecording {
  call: { id: string; from: string | null; startTime: Date | null; endTime: Date | null };
  recording: { id: string; durationSeconds: number | null; startTime: Date | null };
  /**
   * The provider's own records prove it routed this call to this instance, so its copy may be deleted after our
   * verified import. False wherever that is not proven.
   */
  routedHere: boolean;
}
export interface OutageListing {
  scope: string;
  /**
   * Lazy; every page followed. `known`: a call already read, long enough after it ended, with no fallback recording on
   * it, is not asked again.
   */
  list(args: { to: string; startedAfter: Date; limit: number }): AsyncIterable<{ kind: "call"; known?: boolean } | ({ kind: "recording" } & OutageRecording)>;
}

/** `agentSessionId` is the lead's monitor session (`mon_`) for a `monitor` credential. */
export type CredentialPurpose = "call" | "preflight" | "monitor";
export interface DeviceCredentials {
  canMint(purpose: CredentialPurpose): boolean;
  mint(args: { agentSessionId: string; purpose: CredentialPurpose }): DeviceCredential | Promise<DeviceCredential>;
  /** Housekeeping the worker runs beside the tick, never in a mint (Telnyx: expired credentials); how many it removed. */
  sweepExpired?(opts?: { stopped?: () => boolean }): Promise<number>;
}

export interface InstructionIdentity {
  inbound(body: string, scope: string): { callId: string; to: string; from: string | null };
  menu(body: string, scope: string): { callId: string; digits: string | null };
  /**
   * `identity`: the device the provider asserts placed the leg (Twilio: `client:<agentSessionId>`), or null where the
   * provider asserts none it cannot be told by the page (Telnyx): the join token alone then names the session.
   */
  agentJoin(body: string, scope: string, joinApp: string | null): { callId: string; identity: string | null };
}

export interface ReceiptRedaction {
  tokenHashes: string[];
  bodyRedacted: boolean;
  fieldPolicy: { id: string } & Record<string, unknown>;
}

/** Persisted with the delivery, so never a secret. */
export interface VerificationEvidence {
  result: { valid: true; keyUsed: "current" | "previous" } | { valid: false; reason: string };
  validator: string;
  mode: string;
  keyIds: Record<string, string>;
  configId: string;
}

/**
 * The provider signs a URL we rebuild from our configured base, never from a request header. `null` from `verify` is
 * a body over the size bound. Nothing in it is trusted unless `result.valid`.
 */
export interface VerifiedDelivery {
  receivedAt: Date;
  rawBody: Uint8Array;
  contentType: string | null;
  params: URLSearchParams | null;
  url: string;
  result: VerificationEvidence["result"];
  evidence: VerificationEvidence;
  /**
   * The `providerScope` its adapter bindings are made under. Null without credentials, or where the driver's account is
   * not configured.
   */
  scope: string | null;
}

/**
 * Values the engine does arithmetic on stay the provider's raw strings, so that parsing is the engine's. `null` from
 * the reader is a malformed callback (quarantined).
 */
export interface RecordingStatusFact {
  scope: string;
  recordingId: string;
  callId: string | null;
  status: "in-progress" | "completed" | "absent";
  startedAt: string | null;
  endedAt: string | null;
  durationSeconds: string | null;
  channels: string | null;
  errorCode: string | null;
}

/**
 * A consult runs in the caller's own room, so it is safe only where a held member is cut off from the room BOTH ways.
 * Without an `evidenceRef` from a real call, consult is refused. `consultHoldMutes`: a hold alone is not enough, so
 * the consult's hold also sends `Muted=true`.
 */
interface HeldMemberIsolation { evidenceRef: string | null; consultHoldMutes: boolean }

interface ExternalConsultCapability { evidenceRef: string | null }

/**
 * Pausing a call's recording for sensitive details. Refused without an `evidenceRef` from a real call. The import
 * finds the gap whether the provider inserts silence or cuts it out (`lib/recording/pause-gap.ts`).
 */
interface RecordingPauseCapability {
  evidenceRef: string | null;
  /**
   * What proves a pause or resume took. `read` (absent; Telnyx): the recordings list read back. `response` (Twilio):
   * its list shows a paused recording as running, so the update's own response status is the proof.
   */
  proof?: "read" | "response";
}

/**
 * `"no"`: no path to evidence on this driver. `"unknown"`: documented but not proven on a real call, which behaves as
 * no. `{ evidenceRef }`: proven. Each mode stands on its own.
 */
export type SupervisionModeName = "listen" | "whisper" | "barge";
type SupervisionEvidence = "no" | "unknown" | { evidenceRef: string };

export interface VoiceDriver {
  id: DriverId;
  /** Verify a webhook before anything reads it. */
  verify(req: Request): Promise<VerifiedDelivery | null>;
  isTerminalCallStatus(status: string): boolean;
  render?: DocumentRenderer;
  instruction: InstructionIdentity;
  /** Strict on purpose: a control on what may be stored and matched, not decoration. */
  ids: { call(value: string): boolean; recording(value: string): boolean };
  readRecordingStatus(body: string): RecordingStatusFact | null;
  /**
   * False = no line on this instance is ever "staffed", whatever `agent_sessions` says: a session left active across a
   * driver switch must not send a caller into a queue nobody can answer.
   */
  joinsAgents: boolean;
  /**
   * False = the agent's Hold is refused before anything is decided, and a lost agent leg re-queues the caller instead
   * of holding them.
   */
  holdsMembers: boolean;
  /**
   * `event`: the provider's own hold callback (Twilio). `read-after-write`: the provider sends none (Telnyx), so the
   * participant is fetched back and its `hold` is the evidence. Such a hold's time is "confirmed by a read at", never a
   * provider-asserted instant.
   */
  holdEvidence: "event" | "read-after-write";
  /** False = a menu-routed number that would queue gets the no-agents voicemail instead. */
  answersMenus: boolean;
  /**
   * False = it is only an upper bound (Telnyx has reported 11 s for a 6.5 s file), so the importer refuses only a file
   * longer than it by more than 1 s.
   */
  recordingDurationExact: boolean;
  /**
   * False = the dial decision refuses (`outbound_unsupported`) and the fence refuses any such command: a capability
   * with no evidence behaves as "no".
   */
  placesOutboundCalls: boolean;
  /**
   * The customer is in the room while their phone still rings (early media), so a join says nothing about an answer:
   * the lost-callback fallback waits for the ring to run out instead (`sweepOutbound`).
   */
  outboundJoinsWhileRinging: boolean;
  isolatesHeldMember: HeldMemberIsolation | "unsupported";
  consultsExternal: ExternalConsultCapability | "unsupported";
  recordingPause: RecordingPauseCapability | "unsupported";
  supervises: Record<SupervisionModeName, SupervisionEvidence>;
}

export interface DriverConnection {
  driver: DriverId;
  scope: string;
  region: string | null;
  mutations: ProviderMutations;
  sendBudgets: SendBudgets;
  reads: ProviderReads;
  downloadRecording: DownloadRecording;
  deleteRecording?: DeleteRecording;
  outage: OutageListing;
  joinApp: string | null;
  deviceCredentials: DeviceCredentials | null;
  /** `null` is the provider's 404. Absent where bills are read another way (Telnyx). */
  callPrice?: (callSid: string) => Promise<{ status: string; price: string | null; priceUnit: string | null; duration: string | null } | null>;
  /** Absent where the unrated bound is a ceiling (Telnyx). */
  terminationPrices?: TerminationLookup;
  /**
   * Whether the account may call a country's ordinary numbers: read in the background, never in a dial. Absent where
   * the countries are Cape's own setting (Telnyx).
   */
  countryPermission?: CountryPermissionRead;
  /** One receipt that cannot be normalized never stops the tick. */
  normalizePending(each?: EachItem): Promise<void>;
}

/** One country as the provider says it (`unknown`: the read failed, and `why` says how). Never throws. */
export type CountryPermissionRead = (country: string) => Promise<{ state: "allowed" | "blocked" | "unknown"; why: string | null }>;

/** False when it failed and was skipped. */
export type EachItem = (sweep: string, itemId: string, work: () => Promise<unknown>) => Promise<boolean>;
