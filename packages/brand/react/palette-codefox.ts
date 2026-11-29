/**
 * The smart ⌘K's client: the ops of Admin's `POST /api/palette` it uses (a streamed query, warm, run). The palette
 * runs on a product's origin and calls Admin straight from the browser, with the person's Admin cookie
 * (`credentials: "include"`), never through the product's server. Nothing here throws: every call answers
 * `{ ok, data }` or `{ ok: false, error }` with one `kind`, so the palette decides from the kind, never from a
 * status number or a message. A reply is parsed defensively (it is another origin's JSON), dropping what is
 * malformed rather than failing the whole answer.
 */
import type { AskAgent } from "./palette-ask.ts";
import { safeHref } from "./palette-text.ts";

export type PaletteErrorKind =
  | "signed_out"
  | "no_app_access"
  | "rate_limited"
  | "unavailable"
  | "network"
  | "aborted"
  | "failed";

export type PaletteError = {
  kind: PaletteErrorKind;
  /** The server's own words, for a log; the palette draws its own sentence per kind. */
  message: string;
  /** `signed_out` only: where to sign in (an absolute http(s) URL). */
  signIn?: string;
};

export type PaletteResult<T> = { ok: true; data: T } | { ok: false; error: PaletteError };

export type SearchRow = { label: string; hint?: string; href: string };
export type SearchGroup = { app: string; appName: string; rows: SearchRow[]; text?: string };
export type SearchAnswer = { results: SearchGroup[]; failed: string[] };

export type ActionEffect = "read" | "write" | "destructive";
export type PaletteAction = {
  tool: string;
  app: string;
  appName: string;
  /** A person's name for it (the tool's MCP `title`); the model-facing description never reaches the palette. */
  title: string;
  /** The server's effect string as sent ("write, external" is possible). */
  effect: string;
  inputSchema: unknown;
};

export type RunOutcome =
  | { kind: "done"; text: string; isError: boolean }
  | { kind: "needsConfirm"; tool: string; effect: string };


/** Anything but a read changes something. Unknown reads as a write: the safe side. */
export function isWriteEffect(effect: string): boolean {
  return !/^\s*read\s*(,|$)/i.test(effect);
}

/** The endpoint for an Admin origin; "" is the current origin (Admin's own pages). */
export function paletteEndpoint(adminOrigin: string): string {
  return `${adminOrigin.replace(/\/+$/, "")}/api/palette`;
}

const KINDS: Record<string, PaletteErrorKind> = {
  signed_out: "signed_out",
  no_app_access: "no_app_access",
  rate_limited: "rate_limited",
  unavailable: "unavailable",
};
const BY_STATUS: Record<number, PaletteErrorKind> = { 401: "signed_out", 403: "no_app_access", 429: "rate_limited", 503: "unavailable" };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown) => (typeof value === "string" ? value : "");

/** One POST to Admin. `fetchImpl` is for tests. */
export async function paletteCall(
  adminOrigin: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<PaletteResult<unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(paletteEndpoint(adminOrigin), {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted || (error as { name?: string })?.name === "AbortError") return { ok: false, error: { kind: "aborted", message: "aborted" } };
    return { ok: false, error: { kind: "network", message: "network" } };
  }
  let json: unknown = null;
  try {
    json = await response.json();
  } catch {
    // An error page that is not JSON still has a status.
  }
  if (response.ok) return isObject(json) ? { ok: true, data: json } : { ok: false, error: { kind: "failed", message: "unreadable answer" } };
  return { ok: false, error: refusal(adminOrigin, response.status, json) };
}

/** A refusal's one kind, from its code, else its status; a signed-out one carries where to sign in. */
function refusal(adminOrigin: string, status: number, json: unknown): PaletteError {
  const code = isObject(json) ? str(json.error) : "";
  const kind = KINDS[code] ?? BY_STATUS[status] ?? "failed";
  const error: PaletteError = { kind, message: (isObject(json) && str(json.message)) || code || `HTTP ${status}` };
  if (kind === "signed_out") {
    error.signIn = (isObject(json) && safeHref(json.signIn)) || safeHref(`${adminOrigin.replace(/\/+$/, "")}/signin?next=/connections`) || undefined;
  }
  return error;
}

const wrong = (): PaletteResult<never> => ({ ok: false, error: { kind: "failed", message: "unexpected answer shape" } });

function parseSearch(data: unknown): PaletteResult<SearchAnswer> {
  if (!isObject(data) || !Array.isArray(data.results)) return wrong();
  const results: SearchGroup[] = [];
  for (const entry of data.results) {
    if (!isObject(entry) || !str(entry.app)) continue;
    const rows: SearchRow[] = [];
    for (const row of Array.isArray(entry.rows) ? entry.rows : []) {
      const href = isObject(row) ? safeHref(row.href) : null;
      if (!isObject(row) || !href || !str(row.label)) continue;
      rows.push({ label: str(row.label), hint: str(row.hint) || undefined, href });
    }
    results.push({ app: str(entry.app), appName: str(entry.appName) || str(entry.app), rows, text: str(entry.text) || undefined });
  }
  const failed = Array.isArray(data.failed) ? data.failed.filter((name): name is string => typeof name === "string") : [];
  return { ok: true, data: { results, failed } };
}

function parseActions(data: unknown): PaletteResult<PaletteAction[]> {
  if (!isObject(data) || !Array.isArray(data.actions)) return wrong();
  const actions: PaletteAction[] = [];
  for (const entry of data.actions) {
    if (!isObject(entry) || !str(entry.tool)) continue;
    actions.push({
      tool: str(entry.tool),
      app: str(entry.app),
      appName: str(entry.appName) || str(entry.app),
      title: str(entry.title) || str(entry.tool),
      effect: str(entry.effect) || "write",
      inputSchema: entry.inputSchema,
    });
  }
  return { ok: true, data: actions };
}

function parseRun(data: unknown): PaletteResult<RunOutcome> {
  if (!isObject(data)) return wrong();
  if (data.needsConfirm === true) {
    return { ok: true, data: { kind: "needsConfirm", tool: str(data.tool), effect: str(data.effect) || "write" } };
  }
  if (data.ok === true) return { ok: true, data: { kind: "done", text: str(data.text), isError: data.isError === true } };
  return wrong();
}

async function call<T>(
  adminOrigin: string,
  body: Record<string, unknown>,
  parse: (data: unknown) => PaletteResult<T>,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
): Promise<PaletteResult<T>> {
  const raw = await paletteCall(adminOrigin, body, signal, fetchImpl);
  return raw.ok ? parse(raw.data) : raw;
}

/** One event of a streamed query, as the palette uses it. */
export type QueryEvent =
  | { type: "actions"; actions: PaletteAction[] }
  | { type: "app"; group: SearchGroup }
  | { type: "done"; failed: string[] };

/** One line of the query stream, or null when it is not a shape this client knows (dropped, never thrown). */
export function parseQueryEvent(line: string): QueryEvent | null {
  let data: unknown;
  try {
    data = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(data)) return null;
  if (data.type === "actions") {
    const parsed = parseActions(data);
    return parsed.ok ? { type: "actions", actions: parsed.data } : null;
  }
  if (data.type === "app") {
    const parsed = parseSearch({ results: [data.result] });
    const group = parsed.ok ? parsed.data.results[0] : undefined;
    return group ? { type: "app", group } : null;
  }
  if (data.type === "done") {
    const failed = Array.isArray(data.failed) ? data.failed.filter((name): name is string => typeof name === "string") : [];
    return { type: "done", failed };
  }
  return null;
}

/**
 * Every app's actions and records for `q`, in one request: Admin streams one JSON line per event as each is
 * ready (the actions first, then each app as its search lands, then `done`), and `onEvent` hears each one,
 * so the palette draws the fast apps without waiting for the slowest. Answers once the stream ends.
 */
export async function queryEverything(
  adminOrigin: string,
  q: string,
  onEvent: (event: QueryEvent) => void,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<PaletteResult<{ failed: string[] }>> {
  let response: Response;
  try {
    response = await fetchImpl(paletteEndpoint(adminOrigin), {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ op: "query", q: q.slice(0, 200) }),
      signal,
    });
  } catch (error) {
    if (signal?.aborted || (error as { name?: string })?.name === "AbortError") return { ok: false, error: { kind: "aborted", message: "aborted" } };
    return { ok: false, error: { kind: "network", message: "network" } };
  }
  // A refusal is one JSON body, read exactly as every other op's.
  if (!response.ok || !response.body) {
    const json = await response.json().catch(() => null);
    return { ok: false, error: response.ok ? { kind: "failed", message: "no stream" } : refusal(adminOrigin, response.status, json) };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let failed: string[] = [];
  const take = (line: string) => {
    const event = line.trim() ? parseQueryEvent(line) : null;
    if (!event || signal?.aborted) return;
    if (event.type === "done") failed = event.failed;
    onEvent(event);
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        take(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
      }
    }
    take(buffer + decoder.decode());
  } catch {
    return signal?.aborted ? { ok: false, error: { kind: "aborted", message: "aborted" } } : { ok: false, error: { kind: "network", message: "network" } };
  }
  return { ok: true, data: { failed } };
}

/** Asks Admin to list every reachable app's tools into its cache as the palette opens, so the first keystroke is fast. Fire and forget. */
export async function warmPalette(adminOrigin: string, fetchImpl?: typeof fetch): Promise<AskAgent | null> {
  const answer = await paletteCall(adminOrigin, { op: "warm" }, undefined, fetchImpl);
  return answer.ok && isObject(answer.data) ? parseAskAgent(answer.data.ask) : null;
}

/**
 * The agent Ask Codefox opens, as Admin's warm answer names it (its `PALETTE_ASK_URL`), or null: then the palette
 * offers no Ask row and nothing a person types is sent to an agent. Only an https origin and an inbox name pass.
 */
export function parseAskAgent(value: unknown): AskAgent | null {
  if (!isObject(value) || typeof value.origin !== "string" || typeof value.inbox !== "string") return null;
  if (!/^[A-Za-z0-9_-]+$/.test(value.inbox)) return null;
  try {
    const url = new URL(value.origin);
    return url.protocol === "https:" && url.origin === value.origin ? { origin: url.origin, inbox: value.inbox } : null;
  } catch {
    return null;
  }
}

/** Runs one tool. A write answers `needsConfirm` until it is sent again with `confirmed: true`. */
export const runAction = (
  adminOrigin: string,
  tool: string,
  args: Record<string, unknown>,
  confirmed = false,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch,
) => call(adminOrigin, { op: "run", tool, arguments: args, ...(confirmed ? { confirmed: true } : {}) }, parseRun, signal, fetchImpl);
