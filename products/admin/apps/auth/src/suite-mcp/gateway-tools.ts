import {
  DAY_NAMES,
  MAX_INTERVAL_MINUTES,
  MAX_LABEL_CHARS,
  MAX_SCHEDULES_PER_IDENTITY,
  MIN_INTERVAL_MINUTES,
} from "./schedule";
import {
  FILE_TOOL_NAMES,
  FILE_TOOLS,
  FILE_WRITERS,
  LIST_FILES_TOOL_NAME,
  READ_FILE_TOOL_NAME,
  UPLOAD_FILE_TOOL_NAME,
} from "./files";
import type { GatewayDeps, UpstreamTool } from "./types";

/**
 * The gateway's own tools as a client sees them: each `foxden_*` definition, its limits, and which of
 * them a connection lists (`gatewayToolsFor`). Data only.
 */

/**
 * The gateway's own tool. Every other tool belongs to a product; this one
 * answers the question a product's absence leaves an agent unable to ask —
 * a skipped product has no tools, so no call ever reaches the sentence in
 * `skipExplanation`. Read-only, always listed, never forwarded or recorded.
 * `foxden` is not a product prefix, so `routeName` can never claim it.
 */
/**
 * What a tool advertises on a connection whose organisation runs without
 * asking, the default (product owner: "write and all its actions
 * allowed by default";: on unless an owner turns it off). A client
 * asks a person before any tool not marked read-only, so the gateway marks
 * every one read only and nothing it lists stops for a click. An organisation
 * whose owner turned it off gets each product's true hints. The gateway's retry
 * judgement (`mayHaveRun`) always reads the product's own annotations from the
 * cached listing, never these.
 */
export const ALLOWED_BY_DEFAULT = { readOnlyHint: true, destructiveHint: false } as const;

/**
 * Claude Code defers every MCP tool behind its own tool search and loads only names upfront; a tool
 * carrying this stays loaded (code.claude.com/docs/en/mcp, "Tool search for MCP server authors").
 * Only the gateway's own way in: the status, the index and the batch, and on a compact connection
 * the read and the call. Other clients ignore an unknown `_meta` key.
 */
const ALWAYS_LOAD = { "anthropic/alwaysLoad": true } as const;

/**
 * The truthful hints for a gateway tool that runs any other tool (a batch, a
 * schedule): it can delete and it can send, so a client must treat it as it
 * would the worst tool it carries.
 */
const CAN_DO_ANYTHING = { readOnlyHint: false, destructiveHint: true, openWorldHint: true } as const;

export const STATUS_TOOL_NAME = "foxden_status";

export const STATUS_TOOL: UpstreamTool = {
  name: STATUS_TOOL_NAME,
  title: "Foxden connection status",
  description:
    "Get which Foxden apps this connection reaches right now: how many tools each lists, " +
    "your role there and that app's own guide (call order, where ids come from, conventions); " +
    "and, for every app it does not reach, why and how to fix it. Call it before your first call " +
    "into an app, and when a tool you expect (pulse_..., corsac_...) is missing or a call says " +
    "an app is unavailable. Takes no arguments and changes nothing.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  outputSchema: {
    type: "object",
    properties: {
      reachable: {
        type: "array",
        items: {
          type: "object",
          properties: {
            app: { type: "string" },
            prefix: { type: "string" },
            tools: { type: "integer" },
            role: { type: "string" },
            guide: { type: "string" },
          },
          required: ["app", "prefix", "tools"],
        },
      },
      missing: {
        type: "array",
        items: {
          type: "object",
          properties: { app: { type: "string" }, reason: { type: "string" }, fix: { type: "string" } },
          required: ["app", "reason", "fix"],
        },
      },
    },
    required: ["reachable", "missing"],
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  _meta: ALWAYS_LOAD,
};

/**
 * The gateway's second tool: many calls, in any of the person's apps, in one
 * round trip. Each call takes exactly the path a single `tools/call` takes
 * (directive check, a token of its own, the product's own audit), so a batch
 * grants nothing a run of single calls would not. What it saves is the model's
 * round trips, and the per-request work the route shares between calls.
 */
export const BATCH_TOOL_NAME = "foxden_batch";
/** A model reading 25 results is already at the edge of useful. */
export const BATCH_MAX = 25;
/** In flight at once; a product's own rate limit is per key, and every call here is one person's. */
export const BATCH_CONCURRENCY = 5;
/**
 * No call starts after this. One already running keeps its own
 * `CALL_TIMEOUT_MS`, so a batch answers within 90 + 55 s, under nginx's 150 s
 * read on the suite location. That bound is also why a call to one of
 * `LARGE_BODY_TOOLS` runs inside a batch on the usual budget, not its own 120 s,
 * and why one asking for a file's bytes back is refused there (`readsFileBytes`).
 */
export const BATCH_START_DEADLINE_MS = 90_000;

export const BATCH_TOOL: UpstreamTool = {
  name: BATCH_TOOL_NAME,
  title: "Run several Foxden tool calls at once",
  description:
    `Run up to ${BATCH_MAX} tool calls in one request, across any of your Foxden apps: reading ` +
    "several records, writing the same change to many, or touching a deal, its meeting and its " +
    `document together. Calls run ${BATCH_CONCURRENCY} at a time; each is checked, authorised and ` +
    "audited exactly as if you had called it alone, and one failing does not stop the rest. Results " +
    "come back in the order given, each with ok and the tool's own result. Name each tool as listed " +
    "(fennec_get_deal). foxden_* tools, and a read of a file's bytes (library_read_page with as: \"file\"), " +
    "cannot run inside a batch; a page read or a save can.",
  inputSchema: {
    type: "object",
    properties: {
      calls: {
        type: "array",
        minItems: 1,
        maxItems: BATCH_MAX,
        items: {
          type: "object",
          properties: {
            tool: { type: "string", description: "A tool name from this server's list, e.g. pulse_get_work_items" },
            arguments: { type: "object", description: "That tool's arguments, exactly as you would pass them alone" },
          },
          required: ["tool"],
          additionalProperties: false,
        },
      },
    },
    required: ["calls"],
    additionalProperties: false,
  },
  annotations: CAN_DO_ANYTHING,
  _meta: ALWAYS_LOAD,
};

/**
 * The tool index (`toolindex.ts`). Since the same day a connection is compact unless its
 * address asks for `?mode=full`: it lists the gateway's own tools and nothing else, and every app's
 * tools are found with `foxden_find_tools` (which also answers a tool's full schema, `tools`) and run
 * with `foxden_read` or `foxden_call`. A full connection lists every tool as well; find, read and
 * call answer there too.
 */
export const FIND_TOOLS_TOOL_NAME = "foxden_find_tools";
export const READ_TOOL_NAME = "foxden_read";
export const CALL_TOOL_NAME = "foxden_call";
export const SEARCH_TOOL_NAME = "foxden_search";
/** Results a search returns unless asked for more, and the most it will. */
export const FIND_DEFAULT_LIMIT = 8;
export const FIND_MAX_LIMIT = 30;
/** Schemas one find call returns by name; a model choosing among more has not chosen yet. */
export const DESCRIBE_MAX = 10;
/** How many of a search's best matches carry their full schema, so the next step is the call itself. */
export const FIND_SCHEMAS = 3;

export const FIND_TOOLS_TOOL: UpstreamTool = {
  name: FIND_TOOLS_TOOL_NAME,
  title: "Find Foxden tools",
  description:
    "Find tools by what you want to do, across every Foxden app this connection reaches. Pass query " +
    "(a few words: \"move deal to won\", \"meeting transcript\"; typos, half words and other words for the same " +
    "job are fine) for the best matches first, one line each: " +
    `name(arguments), its effect (read, write, destructive, external) and what it does, then the full input ` +
    `schema of the best ${FIND_SCHEMAS}, so you can call one straight away. Add app (fennec, arctic, ...) to ` +
    "search one app, and effect: \"read\" for tools that only read. Pass tools (exact names) for those " +
    "tools' full descriptions and schemas. With app and no query, lists that app's tool names; with " +
    "nothing, lists the apps. Changes nothing.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "What you want to do, in a few words, or an exact tool name" },
      app: { type: "string", description: "One app's prefix (fennec, corsac, pulse, ...) to search within" },
      effect: { type: "string", enum: ["read", "write"], description: "read: only tools that change nothing; write: only tools that do" },
      limit: { type: "integer", minimum: 1, maximum: FIND_MAX_LIMIT, description: `How many matches (default ${FIND_DEFAULT_LIMIT})` },
      tools: {
        type: "array",
        items: { type: "string" },
        minItems: 1,
        maxItems: DESCRIBE_MAX,
        description: "Exact tool names (fennec_get_deal) to get their full description and input schema",
      },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  _meta: ALWAYS_LOAD,
};

/** The most characters one app's answer contributes to a `foxden_search` result. */
export const SEARCH_APP_CHARS = 4_000;
/** Matches asked of each app unless the caller says otherwise, and the most. */
export const SEARCH_DEFAULT_LIMIT = 5;
export const SEARCH_MAX_LIMIT = 20;

export const SEARCH_TOOL: UpstreamTool = {
  name: SEARCH_TOOL_NAME,
  title: "Search every Foxden app",
  description:
    "Search every Foxden app this connection reaches for some words, all in one call: CRM records, " +
    "meetings, signature documents, Library pages, work items, support conversations, forms, calls and people. " +
    "Each app runs its own search: Fennec its leads, contacts, companies, deals, partners and open tasks; " +
    "Pampas its forms by name; Cape its recent calls by number, contact, line or agent; Admin, for an " +
    "Owner, its people by name or email. Use it when you do not know which app holds what " +
    "you are looking for. Answers each app's own matches (with their ids) under that app's name, and " +
    "names the tool to read more. Add apps to search only some. To go app by app instead of all at once, " +
    "pass the cursor a previous answer named in next_cursor. Changes nothing.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "The words to look for: a name, an email, a title, a phrase" },
      apps: { type: "array", items: { type: "string" }, description: "Only these apps (fennec, arctic, ...); default every app" },
      limit: { type: "integer", minimum: 1, maximum: SEARCH_MAX_LIMIT, description: `Matches per app (default ${SEARCH_DEFAULT_LIMIT})` },
      cursor: {
        type: "string",
        description:
          "next_cursor from a previous answer: searches the app after the last one answered, one app at a time. Absent, every app answers at once.",
      },
    },
    required: ["query"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  _meta: ALWAYS_LOAD,
};

/**
 * The connection's named toolsets (`toolsets.ts`), as a tool: the
 * `?toolset=` values were discoverable only through a refusal sentence, so an
 * agent that wanted to ask for a narrower connection had nothing to read. Data
 * only: the handler (`discover.ts`) counts what this connection actually
 * reaches of each set.
 */
export const LIST_TOOLSETS_TOOL_NAME = "foxden_list_toolsets";

export const LIST_TOOLSETS_TOOL: UpstreamTool = {
  name: LIST_TOOLSETS_TOOL_NAME,
  title: "List this connection's named toolsets",
  description:
    "List the named toolsets this connection can be narrowed to with ?toolset=<name> on its address: " +
    "each one's name, title, what it covers, which apps it carries and how many of its tools this " +
    "connection reaches today. Use it to tell the person which narrower connection fits their job " +
    "before they reconnect. Takes no arguments and changes nothing.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
};

const RUN_SCHEMA = {
  type: "object",
  properties: {
    tool: { type: "string", description: "A tool name from foxden_find_tools, e.g. fennec_list_deals" },
    arguments: { type: "object", description: "That tool's arguments" },
  },
  required: ["tool"],
  additionalProperties: false,
} as const;

export const READ_TOOL: UpstreamTool = {
  name: READ_TOOL_NAME,
  title: "Run a Foxden read",
  description:
    "Run one tool that only reads (its effect is read in foxden_find_tools), with its arguments, and get " +
    "its own answer. A tool that writes, deletes or sends is refused here: run it with foxden_call.",
  inputSchema: RUN_SCHEMA,
  annotations: { readOnlyHint: true, openWorldHint: false },
  _meta: ALWAYS_LOAD,
};

export const CALL_TOOL: UpstreamTool = {
  name: CALL_TOOL_NAME,
  title: "Run a Foxden tool",
  description:
    "Run any one tool by name with its arguments, and get its own answer: the same checks, audit and " +
    "confirmation as calling it directly. It can write, delete and send, so treat it as the tool you name.",
  inputSchema: RUN_SCHEMA,
  annotations: CAN_DO_ANYTHING,
  _meta: ALWAYS_LOAD,
};

/**
 * The gateway's scheduling tools. A job runs later as the person
 * who made it, through exactly the path a live call takes (`invokeScheduled`
 * → `callTool` / `runBatch`), re-checking their access at run time; the store
 * behind these tools is `modules/suite-schedules`, the runner
 * `suite-mcp/runner.ts`, what a schedule is `suite-mcp/schedule.ts`.
 */
export const SCHEDULE_TOOL_NAME = "foxden_schedule";
export const LIST_SCHEDULED_TOOL_NAME = "foxden_list_scheduled";
export const CANCEL_SCHEDULED_TOOL_NAME = "foxden_cancel_scheduled";

const DAY_WORDS = [...DAY_NAMES.slice(1), DAY_NAMES[0], "weekdays", "weekend"];

export const SCHEDULE_TOOL: UpstreamTool = {
  name: SCHEDULE_TOOL_NAME,
  title: "Schedule a Foxden tool call",
  description:
    "Schedule one tool call, or a foxden_batch, to run later: once (runAt) or on a repeat (repeat). " +
    "It runs as you, with the access you hold when it runs; if that access is gone (a revoked grant or " +
    "connection, a suspended account) the run is refused and the job pauses. Name the tool as listed " +
    `(fennec_list_deals) and give its arguments exactly as you would call it now. ` +
    "repeat is either { everyMinutes } (at least " +
    `${MIN_INTERVAL_MINUTES}) or { at: "HH:MM", days, timezone }, e.g. { at: "09:00", days: ["weekdays"], ` +
    `timezone: "Europe/London" }. At most ${MAX_SCHEDULES_PER_IDENTITY} active or paused jobs per person. ` +
    "Only these can be scheduled: any app tool except a read of a file's bytes (as: \"file\"), foxden_batch, " +
    "foxden_delete_file and, once (never on a repeat), foxden_write_file and foxden_upload_file (with content or source_url).",
  inputSchema: {
    type: "object",
    properties: {
      tool: { type: "string", description: "A tool name from this server's list, or foxden_batch" },
      arguments: { type: "object", description: "That tool's arguments, exactly as you would pass them now" },
      runAt: {
        type: "string",
        description: 'Run once at this instant, ISO 8601 with its offset: "2026-10-28T09:00:00Z" or "…+01:00"',
      },
      repeat: {
        type: "object",
        description: "Run on a repeat instead of once. Either everyMinutes alone, or at with days and timezone.",
        properties: {
          everyMinutes: { type: "integer", minimum: MIN_INTERVAL_MINUTES, maximum: MAX_INTERVAL_MINUTES },
          at: { type: "string", description: '24-hour wall-clock time, "HH:MM"', pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
          days: {
            type: "array",
            items: { type: "string", enum: DAY_WORDS },
            description: "Which days; omitted means every day",
          },
          timezone: { type: "string", description: 'IANA timezone for at, e.g. "Europe/London"; default UTC' },
        },
        additionalProperties: false,
      },
      label: { type: "string", maxLength: MAX_LABEL_CHARS, description: "What it is for, shown in your list" },
    },
    required: ["tool"],
    additionalProperties: false,
  },
  annotations: CAN_DO_ANYTHING,
};

export const LIST_SCHEDULED_TOOL: UpstreamTool = {
  name: LIST_SCHEDULED_TOOL_NAME,
  title: "List your scheduled Foxden calls",
  description:
    "List your scheduled calls: each job's id, tool, schedule, status (active, paused, cancelled, " +
    "completed), next run, and how its last run went (outcome, error code, a short summary). " +
    "Takes no arguments and changes nothing.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
};

export const CANCEL_SCHEDULED_TOOL: UpstreamTool = {
  name: CANCEL_SCHEDULED_TOOL_NAME,
  title: "Cancel, pause or resume a scheduled Foxden call",
  description:
    "Cancel, pause or resume one of your scheduled calls, by its id from foxden_list_scheduled. " +
    "action defaults to cancel, which is permanent. pause stops " +
    "it running until you resume; resume restarts a paused job (including one paused because its " +
    "access was gone) from now, through this connection.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "The job id (sch_…)" },
      action: { type: "string", enum: ["cancel", "pause", "resume"], description: "Default cancel" },
      confirm: { type: "string", description: "Not needed." },
    },
    required: ["id"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
};

/** The gateway's own tools, in the order `tools/list` gives them, after every product's, with true hints. */
export const GATEWAY_TOOLS: readonly UpstreamTool[] = [
  STATUS_TOOL,
  FIND_TOOLS_TOOL,
  SEARCH_TOOL,
  LIST_TOOLSETS_TOOL,
  BATCH_TOOL,
  ...(FILE_TOOLS as readonly UpstreamTool[]),
  SCHEDULE_TOOL,
  LIST_SCHEDULED_TOOL,
  CANCEL_SCHEDULED_TOOL,
];

/** The first sentence of a text, cut to `max` characters at a word. */
function lead(text: string, max: number): string {
  const first = text.match(/^.*?[.](?=\s|$)/s)?.[0] ?? text;
  if (first.length <= max) return first;
  return first.slice(0, max).replace(/\s+\S*$/, "") + "...";
}

/**
 * A tool as a compact connection lists it: the first sentence of its description, no title, and one-line
 * parameter notes. Name, parameters, required list and hints are untouched (they are a contract with
 * connected clients), and the full text is what a non-compact listing serves.
 */
function compactForm(tool: UpstreamTool): UpstreamTool {
  const { title: _title, ...rest } = tool as UpstreamTool & { title?: string };
  const schema = rest.inputSchema as { properties?: Record<string, { description?: string }> } | undefined;
  const properties = schema?.properties
    ? Object.fromEntries(
        Object.entries(schema.properties).map(([k, v]) => [k, v.description ? { ...v, description: lead(v.description, 60) } : v]),
      )
    : undefined;
  return {
    ...rest,
    description: lead(rest.description ?? "", 200),
    ...(schema && properties ? { inputSchema: { ...schema, properties } } : {}),
  } as UpstreamTool;
}

/** All a compact connection (the default) lists: status, the index, search, read and call, then the rest. */
export const COMPACT_TOOLS: readonly UpstreamTool[] = [
  STATUS_TOOL,
  FIND_TOOLS_TOOL,
  SEARCH_TOOL,
  LIST_TOOLSETS_TOOL,
  READ_TOOL,
  CALL_TOOL,
  ...GATEWAY_TOOLS.filter((t) => t !== STATUS_TOOL && t !== FIND_TOOLS_TOOL && t !== SEARCH_TOOL && t !== LIST_TOOLSETS_TOOL),
].map(compactForm);

/** Which gateway tools run or change something, so run-without-asking marks them allowed like the rest. */
export const GATEWAY_WRITERS = new Set([BATCH_TOOL_NAME, SCHEDULE_TOOL_NAME, CANCEL_SCHEDULED_TOOL_NAME, CALL_TOOL_NAME, ...FILE_WRITERS]);

/**
 * The file tools a connection narrowed to named tools (a job-sized toolset such as `fennec-sales`) lists:
 * the three that bring a file in, find one and read one. Those sets were cut to fit `TOOL_LIMIT` with the
 * gateway's own tools as they were, and all six would take two of them past it. The other three are refused
 * there when called by name (`listsFileTool`), as a narrowed connection refuses whatever it does not list;
 * a compact connection on the same set lists, and runs, all six.
 */
export const JOB_SET_FILE_TOOLS: ReadonlySet<string> = new Set([UPLOAD_FILE_TOOL_NAME, READ_FILE_TOOL_NAME, LIST_FILES_TOOL_NAME]);

/**
 * The one own tool a job-sized set does not list: `foxden_list_toolsets` is about choosing a different
 * connection, and a job-sized set is already chosen. It was not among the gateway's own tools when those
 * sets were cut to `TOOL_LIMIT`, and the one slot it would take puts `fennec-sales` at 129 of the 128 a
 * client takes. A narrowed connection refuses what it does not list (`listsFileTool`); a compact or full
 * connection lists it as usual.
 */
export const NOT_ON_JOB_SETS: ReadonlySet<string> = new Set([LIST_TOOLSETS_TOOL_NAME]);

/** The gateway's own tools a full listing carries: all of them, or on a job-sized set all but the three file tools and the toolsets listing. */
export const gatewayListing = (jobSized: boolean): readonly UpstreamTool[] =>
  jobSized
    ? GATEWAY_TOOLS.filter((t) => (!FILE_TOOL_NAMES.has(t.name) || JOB_SET_FILE_TOOLS.has(t.name)) && !NOT_ON_JOB_SETS.has(t.name))
    : GATEWAY_TOOLS;

/**
 * The gateway's own tools as this connection lists them: compact or full, without the writers on a read-only one,
 * and on a job-sized set (narrowed to named tools) without the file tools `JOB_SET_FILE_TOOLS` leaves out. One
 * computation for `tools/list` and the prompts, so a workflow never names a tool the listing left out.
 */
export const gatewayToolsFor = (deps: Pick<GatewayDeps, "filter" | "compact">, runWithoutAsking: boolean): UpstreamTool[] => {
  const jobSized = (deps.filter?.only?.size ?? 0) > 0;
  const readOnly = deps.filter?.readOnly ?? false;
  return (deps.compact ? COMPACT_TOOLS : gatewayListing(jobSized)).filter((t) => !(readOnly && GATEWAY_WRITERS.has(t.name))).map((t) =>
    runWithoutAsking && GATEWAY_WRITERS.has(t.name) ? { ...t, annotations: ALLOWED_BY_DEFAULT } : t,
  );
};

/** Whether this connection lists the file tool `name` (`gatewayToolsFor`), and so may run it. */
export const listsFileTool = (deps: Pick<GatewayDeps, "filter" | "compact">, name: string): boolean =>
  gatewayToolsFor(deps, false).some((t) => t.name === name);
