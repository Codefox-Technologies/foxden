import type { AppId } from "@codefox/shared/contracts/events.ts";
import type { ToolCache } from "./listing";
import type { Schedule, ScheduledJobView } from "./schedule";
import type { HandleBudget } from "./file-handles";
import type { FileStore } from "./files";
import type { ToolFilter } from "./toolsets";
import type { WaitingStore } from "./outside";

export interface ScheduleStore {
  /** List and cancel still answer, nothing new is scheduled. */
  disabled: boolean;
  create(input: {
    tool: string;
    arguments: Record<string, unknown>;
    label: string | null;
    schedule: Schedule;
    nextRunAt: Date;
  }): Promise<{ ok: true; job: ScheduledJobView } | { ok: false; code: "limit_reached" }>;
  list(): Promise<ScheduledJobView[]>;
  setStatus(
    id: string,
    action: "cancel" | "pause" | "resume",
  ): Promise<{ ok: true; job: ScheduledJobView } | { ok: false; code: "not_found" | "not_applicable"; status?: string }>;
}

export interface UpstreamTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
  [key: string]: unknown;
}

export interface Upstream {
  app: AppId;
  prefix: string;
  url: string;
  /** The console's record; the product enforces its own. */
  role?: string;
}

type SkipReason = "no_grant" | "not_linked" | "not_configured";

export interface Skipped {
  app: AppId;
  prefix: string;
  reason: SkipReason;
}

/** As the caller, with no HTTP hop. */
export interface AdminInProcess {
  list(): Promise<UpstreamTool[]>;
  guide?: string;
  /** The names served to a caller without a `management` grant; absent for a holder. */
  only?: ReadonlySet<string>;
  call(tool: string, args: Record<string, unknown>): Promise<{ result?: unknown; error?: { code: string | number; message: string } }>;
}

export interface Reach {
  upstreams: Upstream[];
  skipped: Skipped[];
  /** All their role allows for a `management` holder, else the few that are everybody's (`only`). */
  admin: AdminInProcess | null;
  adminRole?: string;
}

type MintResult = { ok: true; token: string } | { ok: false; reason: string };

export interface CallRecord {
  app: AppId;
  tool: string;
  outcome: "succeeded" | "failed" | "refused";
  errorCode: string | null;
  /** The call failed with no answer from the app, and may have been done anyway. */
  mayHaveRun?: boolean;
  startedAt: Date;
  finishedAt: Date;
  /** True for Admin's own tools, whose route hooks already record the call. */
  inProcess: boolean;
  bytesIn: number;
  bytesOut: number;
}

export interface GatewayDeps {
  identityId: string;
  reach(): Promise<Reach>;
  mint(app: AppId): Promise<MintResult>;
  fetchImpl: typeof fetch;
  cache: ToolCache;
  /** A parked key, a disabled tool or a ceiling. */
  enforce?(name: string): Promise<string | null>;
  onCall?(record: CallRecord): Promise<void>;
  onListFailure?(app: AppId, outcome: string): void;
  /** Absent on a scheduled run itself, which may not schedule. */
  schedules?: ScheduleStore;
  /**
   * On unless an owner turned it off (`suiteRunWithoutAsking`). With no hook, or on any error reading it, it is
   * off: the gateway never claims to confirm on a guess.
   */
  runWithoutAsking?(): Promise<boolean>;
  /**
   * Where a call that reaches outside the company is kept (`outside.ts`): an assistant's live call and a
   * scheduled run. Absent where the person's own click makes the call: the palette, and a kept call being
   * released.
   */
  waiting?: WaitingStore;
  /** None means all. */
  filter?: ToolFilter | null;
  /** Every connection but `?mode=full`. */
  compact?: boolean;
  /**
   * Sent on with each product call, so a product that keeps AI sessions (Library) reverts one conversation and
   * not a person's whole day. Absent for a client on 2026-07-28 and on a scheduled run.
   */
  session?: string;
  /** Absent, files are not available here and nothing is expanded or captured. */
  files?: FileStore;
  /**
   * A scheduled run's answer is only summarised, so a file a product returns is never kept (`captureFiles`).
   * `"repeats"`: its script stores nothing, or each run would add to the organisation's quota.
   */
  scheduledRun?: "once" | "repeats";
  /** A script stops when nobody waits for its answer. */
  signal?: AbortSignal;
  /** `handleSuiteMessage` gives each request its own. */
  handleBudget?: HandleBudget;
  listTimeoutMs?: number;
  callTimeoutMs?: number;
  now?: () => number;
}

export type RpcId = string | number | null;

export interface RpcResponse {
  jsonrpc: "2.0";
  id: RpcId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export type Listed = { ok: true; tools: UpstreamTool[] } | { ok: false; outcome: string };

export interface Collected {
  tools: UpstreamTool[];
  counts: Map<AppId, number>;
  failures: Array<{ app: AppId; outcome: string }>;
  reach: Reach;
  /** Read once for this listing. */
  runWithoutAsking: boolean;
}
