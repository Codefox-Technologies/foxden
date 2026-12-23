import type { Db } from "@/db/client";
import { suiteCallerByKeyId } from "@/modules/mcp-keys/service";
import { callTool } from "@/suite-mcp/call";
import { suiteGatewayDeps } from "@/suite-mcp/deps";
import { ToolCache } from "@/suite-mcp/listing";
import type { GatewayDeps } from "@/suite-mcp/types";
import { aboutWaiting, seenOf } from "./about";
import { decide, finish, waitingFor, type Decider } from "./service";

/**
 * Makes the kept call once, as whom it was asked for. Their access, the connection and an Owner's rules are
 * read again now.
 * The row is taken before the call is made. A process that dies in between leaves it `running`, and it is
 * never made a second time by itself.
 */
type Released = { ok: boolean; answer: string };

/** The thing changed since the page showed it. Nothing is decided, and the person looks again. */
export const CHANGED = "changed";

const GONE: Record<string, string> = {
  key_revoked: "The connection it was asked over has been disconnected, so nothing was sent.",
  identity_suspended: "Its person's account is suspended, so nothing was sent.",
  org_suspended: "The company's account is suspended, so nothing was sent.",
};

const words = (result: unknown): string => {
  const r = result as { content?: Array<{ text?: unknown }>; structuredContent?: unknown } | null;
  const text = (r?.content ?? []).flatMap((c) => (typeof c.text === "string" ? [c.text] : [])).join("\n").trim();
  return text || (r?.structuredContent === undefined ? "" : JSON.stringify(r.structuredContent));
};

/**
 * `seen` is what the page said when they clicked (`seenOf`). Null when there is nothing of that id for this
 * person to decide any more.
 */
export async function release(db: Db, id: string, by: Decider, seen: string, over: Partial<GatewayDeps> = {}): Promise<Released | typeof CHANGED | null> {
  const open = (await waitingFor(db, by)).waiting.find((r) => r.id === id);
  if (!open) return null;
  if (seenOf((await aboutWaiting(db, [open], over)).get(id)) !== seen) return CHANGED;
  const row = await decide(db, id, by, true);
  if (!row) return null;
  let out: Released;
  try {
    const who = await suiteCallerByKeyId(db, row.keyId, row.identityId);
    if (!who.ok) out = { ok: false, answer: GONE[who.code] ?? "Its access is gone, so nothing was sent." };
    else {
      let n = 0;
      // No `waiting` here, so it is not kept again; and the click is the confirmation a product may ask for.
      const deps: GatewayDeps = { ...suiteGatewayDeps(who.caller, { cache: new ToolCache(), requestId: () => `${row.id}:${++n}` }), runWithoutAsking: async () => true, ...over };
      const result = await callTool(row.tool, row.arguments, deps, Date.now);
      out = { ok: (result as { isError?: unknown } | null)?.isError !== true, answer: words(result) };
    }
  } catch (error) {
    console.warn(`[suite-waiting] release of ${id} threw: ${String(error).slice(0, 200)}`);
    out = { ok: false, answer: "It stopped part way. Look in the app before asking for it again: it may have gone out." };
  }
  await finish(db, id, out.ok, out.answer);
  return out;
}
