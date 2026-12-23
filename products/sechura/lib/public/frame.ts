import { createHash } from "node:crypto";
import { pgClient } from "@/lib/db/client";

/**
 * For the proxy's frame-ancestors; the proxy imports it, so one indexed query and no access machinery. It
 * only ever NARROWS framing: anything but a live, embeddable, password-free link gets no ancestors. "Any
 * site" answers `*`. A form's link is looked up by its own token, only while its view and board are live.
 */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const FORM_TOKEN = /^[A-Za-z0-9_-]{32,64}$/;
const ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d+)?$/;

const ancestorsOf = (r: { origins: string[]; any: boolean } | undefined): string[] =>
  !r ? [] : r.any ? ["*"] : r.origins.filter((o) => ORIGIN.test(o));

export async function frameAncestors(token: string): Promise<string[]> {
  if (!TOKEN.test(token)) return [];
  const hash = createHash("sha256").update(token, "utf8").digest();
  const r = await pgClient()<Array<{ origins: string[]; any: boolean }>>`
    SELECT l.embed_origins AS origins, l.embed_any AS any FROM public_link l JOIN workspace w ON w.id = l.workspace_id
    WHERE l.token_hash = ${hash} AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > now())
      AND l.password_hash IS NULL AND w.public_links_enabled`;
  return ancestorsOf(r[0]);
}

export async function formFrameAncestors(token: string): Promise<string[]> {
  if (!FORM_TOKEN.test(token)) return [];
  const r = await pgClient()<Array<{ origins: string[]; any: boolean }>>`
    SELECT l.embed_origins AS origins, l.embed_any AS any
    FROM form_link l JOIN board_view v ON v.id = l.view_id JOIN board b ON b.id = v.board_id
    WHERE l.token = ${token} AND l.revoked_at IS NULL AND v.archived_at IS NULL AND b.archived_at IS NULL`;
  return ancestorsOf(r[0]);
}
