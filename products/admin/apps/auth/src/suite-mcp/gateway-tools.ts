import { FILE_TOOLS, UPLOAD_FILE_TOOL_NAME } from "./files";
import type { GatewayDeps, UpstreamTool } from "./types";

/**
 * A client asks a person before any tool not marked read-only, so for an organisation that runs without asking
 * the gateway marks every one read-only. `mayHaveRun` always reads the product's own annotations, never these.
 */
export const ALLOWED_BY_DEFAULT = { readOnlyHint: true, destructiveHint: false } as const;

/**
 * Claude Code loads only the names of MCP tools; one carrying this stays loaded. Other clients ignore an
 * unknown `_meta` key.
 */
const ALWAYS_LOAD = { "anthropic/alwaysLoad": true } as const;

/** A tool that runs any other tool can delete and send, so a client must treat it as the worst tool it carries. */
const CAN_DO_ANYTHING = { readOnlyHint: false, destructiveHint: true, openWorldHint: true } as const;

/**
 * A skipped product has no tools, so without this no call would ever reach `skipExplanation`. `foxden` is not
 * a product prefix, so `routeName` never claims a gateway tool.
 */
export const STATUS_TOOL_NAME = "foxden_status";

const STATUS_TOOL: UpstreamTool = {
  name: STATUS_TOOL_NAME,
  title: "Foxden connection status",
  description:
    "Say which Foxden apps this connection reaches, your level in each, and why any app is missing and what to do about it. " +
    "With app, that app's own guide: where to start, where its ids come from, its conventions. Read it before your first call into an app.",
  inputSchema: {
    type: "object",
    properties: { app: { type: "string", description: "One app, for its guide: fennec, arctic, library" } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  _meta: ALWAYS_LOAD,
};

/**
 * Each command and file takes exactly the path a single call takes, so it grants nothing a run of calls would
 * not.
 */
export const SHELL_TOOL_NAME = "foxden_shell";

const SHELL_TOOL: UpstreamTool = {
  name: SHELL_TOOL_NAME,
  title: "Run a script over your Foxden apps",
  description: [
    "Run a bash script in which every Foxden app is a command and what it keeps as content is files.",
    "",
    "Commands: fennec list_deals --status won | jq -r '.rows[].title'",
    "- A tool's arguments are its flags; a list repeats its flag; --json '{...}' passes them all, --json - reads them from stdin.",
    "- stdout is the tool's JSON; what went wrong is on stderr, with a non-zero exit.",
    "- fennec --help lists an app's commands, fennec --help <words> finds one, fennec list_deals --help says its flags.",
    "- To count, filter or join records, ask once instead of paging through lists. It prints a JSON row a line, and foxden schema says what can be read:",
    "  foxden sql \"select owner_name, count(*) as deals from fennec.deal where status = 'open' group by owner_name\"",
    "- foxden --help: find a command or a record in any app, an app's guide, read a document's words, run a script later or on a repeat.",
    "",
    "Files: ls / shows the apps that have them (forms, pages, posts, emails) and /files, your own Foxden files.",
    "- Read the folder's README.md first: the format, with a whole example. Then cat, cat > file, cp, sed -i or yq -i.",
    "- Saving a file saves a draft. It never publishes or sends: those are commands.",
    "- Files are saved before the next app command runs and when the script ends. The answer lists each one, saved or refused with the line that is wrong. One that someone else changed since you read it is refused.",
    "",
    "Do several things in one script and print only what you need. There are jq, yq, csvjson (a csv as JSON), rg, sed and the usual tools, but no awk; no network, no other language; two minutes and 300 calls. /tmp lasts for this script.",
  ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      script: { type: "string", description: "The bash script" },
      files: {
        type: "object",
        additionalProperties: { type: "string" },
        description: "Files to write first: path to text",
      },
      readonly: { type: "boolean", description: "true: this script can change nothing" },
    },
    required: ["script"],
    additionalProperties: false,
  },
  annotations: CAN_DO_ANYTHING,
  _meta: ALWAYS_LOAD,
};

/**
 * A connection is compact unless its address asks for `?mode=full`: it lists only the gateway's own tools, and
 * every app's are found with this one.
 */
export const FIND_TOOLS_TOOL_NAME = "foxden_find_tools";
export const CALL_TOOL_NAME = "foxden_call";
export const SEARCH_TOOL_NAME = "foxden_search";
export const FIND_DEFAULT_LIMIT = 8;
export const FIND_MAX_LIMIT = 30;
export const DESCRIBE_MAX = 10;
/** So the next step is the call itself. */
export const FIND_SCHEMAS = 3;
/** And how many schemas each carries then: the best match, then the next. */
export const FIND_MAX_QUERIES = 5;
export const FIND_SCHEMAS_PER_QUERY = 2;

const FIND_TOOLS_TOOL: UpstreamTool = {
  name: FIND_TOOLS_TOOL_NAME,
  title: "Find Foxden tools",
  description:
    'Find the tool for a job in any Foxden app, by what you want to do: "move a deal to won", "meeting transcript". ' +
    `The best matches come first, one line each with arguments and effect, then the full schema of the best ${FIND_SCHEMAS}. ` +
    "With tools, those tools' schemas; with app alone, that app's tool names.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "The job in a few words, or a tool's name" },
      queries: { type: "array", items: { type: "string" }, maxItems: FIND_MAX_QUERIES, description: "Several jobs at once" },
      app: { type: "string", description: "Only this app: fennec, corsac, arctic" },
      effect: { type: "string", enum: ["read", "write"], description: "read: only tools that change nothing" },
      limit: { type: "integer", minimum: 1, maximum: FIND_MAX_LIMIT, description: `Matches (default ${FIND_DEFAULT_LIMIT})` },
      tools: { type: "array", items: { type: "string" }, minItems: 1, maxItems: DESCRIBE_MAX, description: "Exact names, fennec_get_deal, for their full schemas" },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  _meta: ALWAYS_LOAD,
};

export const SEARCH_APP_CHARS = 4_000;
export const SEARCH_DEFAULT_LIMIT = 5;
export const SEARCH_MAX_LIMIT = 20;

const SEARCH_TOOL: UpstreamTool = {
  name: SEARCH_TOOL_NAME,
  title: "Search every Foxden app",
  description:
    "Look for a person, company, deal, meeting, document, page, form or conversation by name in every Foxden app at once, when you " +
    "do not know which app holds it. Each app's matches come under its name, with their ids and the tool that reads more. " +
    "Pampas is searched by a form's name, not by what people answered.",
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "A name, an email, a title, a phrase" },
      apps: { type: "array", items: { type: "string" }, description: "Only these apps: fennec, arctic" },
      limit: { type: "integer", minimum: 1, maximum: SEARCH_MAX_LIMIT, description: `Matches a search (default ${SEARCH_DEFAULT_LIMIT})` },
      cursor: { type: "string", description: "next_cursor from an earlier answer, to go app by app" },
    },
    required: ["query"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
  _meta: ALWAYS_LOAD,
};

const RUN_SCHEMA = {
  type: "object",
  properties: {
    tool: { type: "string", description: "Its name, as foxden_find_tools gives it: fennec_list_deals" },
    arguments: { type: "object", description: "That tool's arguments" },
  },
  required: ["tool"],
  additionalProperties: false,
} as const;

const CALL_TOOL: UpstreamTool = {
  name: CALL_TOOL_NAME,
  title: "Run a Foxden tool",
  description:
    "Run one tool of any Foxden app by its name and get its answer. For more than one call, or part of an answer, use foxden_shell. " +
    "It can write, delete and send, as the tool you name does.",
  inputSchema: RUN_SCHEMA,
  annotations: CAN_DO_ANYTHING,
  _meta: ALWAYS_LOAD,
};

export const GATEWAY_TOOLS: readonly UpstreamTool[] = [
  SHELL_TOOL,
  STATUS_TOOL,
  FIND_TOOLS_TOOL,
  SEARCH_TOOL,
  CALL_TOOL,
  ...(FILE_TOOLS as readonly UpstreamTool[]),
];

/** They run or change something, so run-without-asking marks them allowed like the rest. */
const GATEWAY_WRITERS = new Set([SHELL_TOOL_NAME, CALL_TOOL_NAME, UPLOAD_FILE_TOOL_NAME]);

/** The shell and the call stay, and hold every write themselves. */
export const leftOutOfReadOnly = (name: string): boolean => name === UPLOAD_FILE_TOOL_NAME;

/** One computation for `tools/list` and the prompts, so a workflow never names a tool the listing left out. */
export const gatewayToolsFor = (deps: Pick<GatewayDeps, "filter">, runWithoutAsking: boolean): UpstreamTool[] => {
  const readOnly = deps.filter?.readOnly ?? false;
  return GATEWAY_TOOLS.filter((t) => !(readOnly && leftOutOfReadOnly(t.name)))
    .map((t) => ((runWithoutAsking || readOnly) && GATEWAY_WRITERS.has(t.name) ? { ...t, annotations: ALLOWED_BY_DEFAULT } : t));
};
