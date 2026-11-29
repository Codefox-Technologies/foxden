/**
 * What kind of thing an assistant's tool call did, read from the tool's own name.
 *
 * Every tool in the suite is named verb first (`list_deals`, `send_envelope`), and a name the gateway or this console
 * serves carries its product in front (`fennec_list_deals`, `admin_list_people`, `foxden_search`). So the verb is the
 * name's first word when that word is a verb, and its second word otherwise. The categories are a reading aid for the
 * Assistant calls page, never a permission: what a tool may do is decided by the product that serves it.
 *
 * The same rule is written twice, here and as SQL (`categoryVerbSql`), so a filter and a label always agree.
 * `tool-categories.test.ts` holds the two to each other.
 */
export const TOOL_CATEGORIES = ["read", "create", "change", "delete", "send", "run"] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number] | "other";

export const CATEGORY_LABEL: Record<ToolCategory, string> = {
  read: "Read and search",
  create: "Create",
  change: "Change",
  delete: "Delete",
  send: "Send",
  run: "Run and schedule",
  other: "Other",
};

export const CATEGORY_VERBS: Record<(typeof TOOL_CATEGORIES)[number], readonly string[]> = {
  read: ["list", "get", "search", "find", "read", "describe", "status", "lookup", "count", "preview", "download", "export", "fetch", "check", "query", "show"],
  create: ["create", "add", "new", "upload", "write", "import", "log", "invite", "register", "start"],
  change: ["update", "set", "edit", "rename", "move", "assign", "link", "unlink", "mark", "complete", "approve", "reject", "archive", "restore", "enable", "disable", "pause", "resume", "merge", "convert", "reorder", "change", "close", "reopen", "snooze"],
  delete: ["delete", "remove", "void", "cancel", "revoke", "purge", "clear"],
  send: ["send", "reply", "forward", "notify", "post", "email", "share", "remind", "call", "dial", "sms"],
  run: ["run", "batch", "schedule", "generate", "sync", "trigger", "execute", "ask", "draft", "summarize", "transcribe", "render"],
};

const VERB_TO_CATEGORY = new Map<string, ToolCategory>(
  TOOL_CATEGORIES.flatMap((category) => CATEGORY_VERBS[category].map((verb) => [verb, category] as const)),
);

/** Every verb any category knows, for the SQL. */
export const ALL_VERBS: readonly string[] = [...VERB_TO_CATEGORY.keys()];

/**
 * The verb of a tool name: its first word if that is a verb, else its second. The gateway's own `codefox_call` is the
 * one place the rule meets a word that is also a verb of its own ("call" a person): there it means "run a tool".
 */
export function toolVerb(tool: string): string {
  const [first = "", second = ""] = tool.toLowerCase().split("_");
  if ((first === "foxden" || first === "codefox") && (second === "call" || second === "batch")) return "run";
  return VERB_TO_CATEGORY.has(first) ? first : second;
}

export function toolCategory(tool: string): ToolCategory {
  return VERB_TO_CATEGORY.get(toolVerb(tool)) ?? "other";
}

export function isToolCategory(value: unknown): value is ToolCategory {
  return value === "other" || (TOOL_CATEGORIES as readonly string[]).includes(value as string);
}
