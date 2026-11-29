import type { AppId } from "@codefox/shared/contracts/events.ts";
import { ToolCache } from "./listing";
import { type Schedule, type ScheduledJobView } from "./schedule";
import type { FileStore, HandleBudget } from "./files";
import type { SourceFetch } from "./source-url";
import type { ToolFilter } from "./toolsets";

/**
 * The shapes the gateway's modules share: what an upstream is, what a person reaches, the call record,
 * the deps the route hands in.
 */

/** What the scheduling tools need from storage; the route wires it to `modules/suite-schedules`. */
export interface ScheduleStore {
  /** The operator's kill switch: list and cancel still answer, nothing new is scheduled. */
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

/** A product this caller can reach right now: live grant, linked account, known origin. */
export interface Upstream {
  app: AppId;
  prefix: string;
  url: string;
  /** The role this person's Admin grant names — the console's record; the product enforces its own. */
  role?: string;
}

export type SkipReason = "no_grant" | "not_linked" | "not_configured";

export interface Skipped {
  app: AppId;
  prefix: string;
  reason: SkipReason;
}

/** Admin's console tools, served in-process as the caller — no HTTP hop. */
export interface AdminInProcess {
  list(): Promise<UpstreamTool[]>;
  /** The console server's own `initialize` instructions, for foxden_status. */
  guide?: string;
  /** A JSON-RPC response for `tools/call` of the console's own tool name. */
  call(tool: string, args: Record<string, unknown>): Promise<{ result?: unknown; error?: { code: number; message: string } }>;
}

export interface Reach {
  upstreams: Upstream[];
  skipped: Skipped[];
  /** Null unless the caller holds a live `management` grant. */
  admin: AdminInProcess | null;
  /** The caller's `management` role, when `admin` is set. */
  adminRole?: string;
}

export type MintResult = { ok: true; token: string } | { ok: false; reason: string };

export interface CallRecord {
  app: AppId;
  tool: string;
  outcome: "succeeded" | "failed" | "refused";
  errorCode: string | null;
  startedAt: Date;
  finishedAt: Date;
  /** True for Admin's own tools, whose route hooks already record the call. */
  inProcess: boolean;
  /** Serialized size of the arguments sent and the result returned. */
  bytesIn: number;
  bytesOut: number;
}

export interface GatewayDeps {
  /** Per-identity cache key; the caller's identity id. */
  identityId: string;
  reach(): Promise<Reach>;
  mint(app: AppId): Promise<MintResult>;
  fetchImpl: typeof fetch;
  cache: ToolCache;
  /** Fleet directive check (parked key, disabled tool, ceiling) for an upstream call. */
  enforce?(name: string): Promise<string | null>;
  onCall?(record: CallRecord): Promise<void>;
  onListFailure?(app: AppId, outcome: string): void;
  /** The scheduling tools' storage; absent on a scheduled run itself, which may not schedule. */
  schedules?: ScheduleStore;
  /**
   * Whether this person's organisation lets the gateway answer a product's
   * confirm prompt and advertise every tool as allowed: on unless an owner
   * turned it off (`suiteRunWithoutAsking`). With no hook, or on any error
   * reading it, it is off: the gateway never claims to confirm on a guess.
   */
  runWithoutAsking?(): Promise<boolean>;
  /** The products this connection was narrowed to on its address (`toolsets.ts`); none means all. */
  filter?: ToolFilter | null;
  /** `?mode=compact`: list only the gateway's own tools, and reach the rest through the index (`toolindex.ts`). */
  compact?: boolean;
  /**
   * The session this connection's client was named at `initialize` (`clientSession`), sent on with each
   * product call, so a product that keeps AI sessions (Library) reverts one conversation as one rather
   * than a person's whole day. Absent for a client on 2026-07-28, which has none, and on a scheduled run.
   */
  session?: string;
  /**
   * This caller's files (`files.ts`, `modules/suite-files/service.ts`): the six file tools, handles in
   * forwarded calls, capture of files a product returns, and `resources/*`. Absent, the file tools
   * answer that files are not available here and nothing is expanded or captured.
   */
  files?: FileStore;
  /** `foxden_upload_file`'s `source_url` fetch; a test seam over `source-url.ts`. */
  fetchSource?: (url: string, maxBytes: number) => Promise<SourceFetch>;
  /**
   * Set by `invokeScheduled` for a scheduled run, whose answer is only summarised: a file a product returns
   * is passed through and never kept in the caller's files (`captureFiles`), so a repeating job cannot fill
   * the organisation's quota with files nobody sees.
   */
  scheduledRun?: boolean;
  /** What this request may still expand from handles; `handleSuiteMessage` gives each request its own. */
  handleBudget?: HandleBudget;
  listTimeoutMs?: number;
  /** How long a search across apps waits for tool listings (`SEARCH_LIST_DEADLINE_MS`); tests shorten it. */
  searchListDeadlineMs?: number;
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
  /** Each product's namespaced tools, in listing order, duplicates dropped. */
  tools: UpstreamTool[];
  counts: Map<AppId, number>;
  failures: Array<{ app: AppId; outcome: string }>;
  reach: Reach;
  /** Whether the organisation runs without asking, read once for this listing. */
  runWithoutAsking: boolean;
}
