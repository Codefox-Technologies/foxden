import { credentialsOf } from "@/lib/social/accounts";
import { SocialError } from "@/lib/social/errors";
import { socialRequest, type SocialResponse } from "@/lib/social/http";
import { Unreadable } from "@/lib/social/routes";
import { GRAPH, META_HOSTS, type MetaCredentials } from "@/lib/social/networks/meta.server";
import type { Outcome } from "@/lib/social/networks/types";
import { NeedsPermission, readFailure, sendFailure, type OwnReading } from "./reading";
import { OWN_WORDS } from "./words";

/**
 * Meta returns who wrote a tagged post only to its author, and may leave it out at Standard Access. Mentions in other
 * people's Instagram posts arrive only by Meta's webhook, which Growth does not use. Without the comment permissions
 * Meta refuses, the account says so, and its posts still publish.
 */

export const LOOK_BACK_MS = 14 * 86_400_000;

interface MetaError {
  error?: { code?: number; message?: string };
}

async function answer<T>(res: Awaited<ReturnType<typeof socialRequest>>): Promise<T> {
  if (res.status === 200) return res.json<T>();
  let code = 0;
  try {
    code = res.json<MetaError>().error?.code ?? 0;
  } catch {
  }
  // A missing permission (10, or 200 to 299) is the app's to mend, not a dead grant.
  if (code === 10 || (code >= 200 && code < 300)) throw new NeedsPermission(OWN_WORDS.metaPermissions);
  if (code === 190) throw new SocialError("auth", readFailure(res, "Meta").detail);
  throw readFailure(res, "Meta");
}

export async function graph<T>(path: string, token: string): Promise<T> {
  return answer<T>(await socialRequest({ method: "GET", url: `${GRAPH}${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`, allow: META_HOSTS }));
}

/** By Meta's own `paging.next`, on Meta's hosts only: it carries its token. */
export async function graphNext<T>(next: string): Promise<T> {
  return answer<T>(await socialRequest({ method: "GET", url: next, allow: META_HOSTS }));
}

const PAGES = 10;

/** Follows Meta's own `paging.next` on Meta's hosts only. */
export async function graphAll<T>(path: string, token: string): Promise<T[]> {
  const out: T[] = [];
  let page = await graph<{ data: T[]; paging?: { next?: string } }>(path, token);
  for (let n = 1; ; n++) {
    out.push(...page.data);
    const next = page.paging?.next;
    if (!next || n >= PAGES) return out;
    page = await answer(await socialRequest({ method: "GET", url: next, allow: META_HOSTS }));
  }
}

export const tokenOf = (account: Parameters<OwnReading["read"]>[1]): string => {
  const creds = credentialsOf<MetaCredentials>(account);
  if (!creds) throw new Unreadable();
  return creds.pageToken;
};
export const unix = (ms: number) => Math.floor(ms / 1000);


/** Meta has no key for an answer: one in doubt is found by its exact words. */
export async function graphSend(path: string, token: string, message: string): Promise<{ id: string } | Outcome> {
  const res = await socialRequest({
    method: "POST",
    url: `${GRAPH}${path}`,
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ message, access_token: token }).toString(),
    allow: META_HOSTS,
  });
  if (res.status === 200) return res.json<{ id: string }>();
  let code = 0;
  try {
    code = res.json<MetaError>().error?.code ?? 0;
  } catch {
  }
  if (code === 10 || (code >= 200 && code < 300)) return { kind: "forbidden", detail: OWN_WORDS.metaPermissions };
  if (code === 190) return { kind: "auth", detail: readFailure(res, "Meta").detail };
  return sendFailure(res, "Meta");
}
