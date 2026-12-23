/**
 * What kind of thing an assistant's tool call did, read from the tool's own name.
 *
 * Every tool in the suite is named verb first (`list_deals`, `send_envelope`), and a name the gateway or this console
 * serves carries its product in front (`fennec_list_deals`, `admin_list_people`, `foxden_search`). So the verb is the
 * name's first word when that word is a verb, and its second word otherwise. The categories are a reading aid for the
 * Assistant calls page, never a permission: what a tool may do is decided by the product that serves it.
 *
 * The rule itself is SQL (`categorySql` in `modules/mcp-events/insights.ts`), over the verbs here: each `[a-z]+`, since
 * they are written into the statement, and in one category only.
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

export function isToolCategory(value: unknown): value is ToolCategory {
  return value === "other" || (TOOL_CATEGORIES as readonly string[]).includes(value as string);
}
