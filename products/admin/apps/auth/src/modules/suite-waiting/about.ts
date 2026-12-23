import { originFor } from "@codefox/shared/apps/registry.ts";
import type { Db } from "@/db/client";
import { suiteCallerByKeyId } from "@/modules/mcp-keys/service";
import { callTool } from "@/suite-mcp/call";
import { suiteGatewayDeps } from "@/suite-mcp/deps";
import { ToolCache } from "@/suite-mcp/listing";
import { routeName } from "@/suite-mcp/names";
import { READS } from "@/suite-mcp/outside";
import type { GatewayDeps } from "@/suite-mcp/types";
import type { WaitingRow } from "./service";

/**
 * Read when the page is drawn, not when the assistant asked: what goes out is the thing as it is now, and it
 * may have changed since.
 */

/** The page is not held up by an app that does not answer: the id stands alone then. */
const READ_MS = 4_000;
export const SHOWN_AT_ONCE = 25;

export interface About {
  title: string | null;
  url: string | null;
  to: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const word = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);

export function describe(answer: unknown, id: string, origin: string | null): About | null {
  const queue: unknown[] = [answer];
  for (let n = 0; queue.length && n < 5_000; n++) {
    const at = queue.shift();
    if (Array.isArray(at)) queue.push(...at);
    else if (isObj(at)) {
      if ([at.id, at.formId, at.page_id, at.displayId].includes(id)) {
        const person = word([word(at.firstName), word(at.lastName)].filter(Boolean).join(" "));
        const title = word(at.title) ?? word(at.name) ?? word(at.subject) ?? word(at.visitorName) ?? word(at.contactName) ?? person;
        const people = Array.isArray(at.recipients) ? at.recipients.filter(isObj) : person && word(at.email) ? [{ name: person, email: at.email }] : [];
        const to = people.flatMap((p) => { const [name, email] = [word(p.name), word(p.email)]; return name && email ? [`${name} <${email}>`] : (email ?? name) ? [(email ?? name)!] : []; });
        const link = word(at.url);
        if (title || to.length) return { title, url: link && origin && link.startsWith(`${origin}/`) ? link : null, to };
      }
      queue.push(...Object.values(at));
    }
  }
  return null;
}

function dataOf(result: unknown): unknown {
  const r = result as { isError?: unknown; structuredContent?: unknown; content?: Array<{ text?: unknown }> } | null;
  if (!r || r.isError === true) return null;
  if (r.structuredContent !== undefined) return r.structuredContent;
  try {
    return JSON.parse(String(r.content?.[0]?.text));
  } catch {
    return null;
  }
}

/** One text, so a click can be held to what the person read. */
export const seenOf = (about: Record<string, About> | undefined): string => JSON.stringify(Object.entries(about ?? {}).map(([arg, a]) => [arg, a.title, a.to]));

/** By row id, then by argument. Read as the person it was asked for, with their access, and only ever a read. */
export async function aboutWaiting(db: Db, rows: readonly WaitingRow[], over: Partial<GatewayDeps> = {}): Promise<Map<string, Record<string, About>>> {
  const cache = new ToolCache();
  const out = new Map<string, Record<string, About>>();
  await Promise.all(
    rows.map(async (row) => {
      const product = routeName(row.tool)?.product;
      const reads = product && READS[product.prefix];
      if (!reads) return;
      const who = await suiteCallerByKeyId(db, row.keyId, row.identityId);
      if (!who.ok) return;
      // Nobody asked for these reads but the page, so they are not in the assistant's log.
      const deps: GatewayDeps = { ...suiteGatewayDeps(who.caller, { cache }), onCall: undefined, callTimeoutMs: READ_MS, ...over };
      const origin = originFor(product.app, process.env)?.replace(/\/+$/, "") ?? null;
      for (const [arg, [tool, param]] of Object.entries(reads)) {
        const id = row.arguments[arg];
        if (typeof id !== "string") continue;
        const found = describe(dataOf(await callTool(`${product.prefix}_${tool}`, param ? { [param]: id } : {}, deps, Date.now).catch(() => null)), id, origin);
        if (found) out.set(row.id, { ...out.get(row.id), [arg]: found });
      }
    }),
  );
  return out;
}
