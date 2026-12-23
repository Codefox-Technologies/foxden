import { sql } from "drizzle-orm";
import { inboundEmailV1Schema } from "@codefox/shared/contracts/intake.ts";
import { MAILGUN_WINDOW_S, verifyMailgunSignature } from "@codefox/shared/email/mailgun-inbound.ts";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import type { EndpointRow } from "../endpoints";
import { accepted, failed, invalid, notEnabled, overLimit, readRaw, rejectedNoRetry, unauthorized } from "../http";
import { receiveInbound } from "../receive";
import { mailgunVerifyKey } from "@/lib/cfg/secrets";
import { emailInput, parseEmail, TEXT_CAP, type ParsedEmail } from "./parse";

/**
 * Mailgun signs only (timestamp, token), NOT the body, so a token is accepted once: it is written in the
 * receiver's own transaction, and one already there is a replay, answered 406 ("rejected, don't retry"). A
 * stale timestamp fails anyway.
 */
const MAX_BYTES = 12 * 1024 * 1024;

class TokenReplay extends Error {}

async function claimToken(tx: Tx, token: string, timestamp: string): Promise<void> {
  const r = await rows(tx, sql`
    INSERT INTO mailgun_token (token, expires_at)
    VALUES (${token}, to_timestamp(${Number(timestamp)}) + make_interval(secs => ${2 * MAILGUN_WINDOW_S}))
    ON CONFLICT (token) DO NOTHING RETURNING token`);
  if (!r.length) throw new TokenReplay();
}

const str = (f: FormData, k: string): string | null => {
  const v = f.get(k);
  return typeof v === "string" ? v : null;
};

/** A `forward` without `/mime`. */
function fromFields(f: FormData, mailbox: string, fallbackId: string): ParsedEmail {
  const bare = (s: string | null) => (s ?? "").trim().replace(/^<|>$/g, "").trim() || null;
  const inReplyTo = bare(str(f, "In-Reply-To"));
  const references = (str(f, "References") ?? "").split(/\s+/).map(bare).filter((x): x is string => !!x).slice(0, 50);
  const fromRaw = str(f, "from") ?? str(f, "From") ?? "";
  const m = /^(.*?)\s*<([^>]+)>\s*$/.exec(fromRaw);
  const files = [...f.entries()].filter(([k, v]) => /^attachment-\d+$/.test(k) && typeof v !== "string").map(([, v]) => v as File);
  const payload = inboundEmailV1Schema.parse({
    v: 1, mailbox, via: "mailgun",
    messageId: bare(str(f, "Message-Id"))?.slice(0, 998) ?? fallbackId,
    inReplyTo: inReplyTo?.slice(0, 998) ?? null,
    references: references.map((r) => r.slice(0, 998)),
    from: fromRaw ? { address: (m ? m[2]! : fromRaw).trim().slice(0, 320), name: m?.[1]?.replace(/^"|"$/g, "").trim().slice(0, 320) || null } : null,
    to: (str(f, "recipient") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 100).map((s) => s.slice(0, 320)),
    subject: (str(f, "subject") ?? "").slice(0, 998),
    text: (str(f, "body-plain") ?? "").slice(0, TEXT_CAP),
    attachments: files.slice(0, 100).map((a) => ({ filename: a.name ? a.name.slice(0, 255) : null, contentType: (a.type || "application/octet-stream").slice(0, 255), size: a.size })),
    receivedAt: new Date().toISOString(),
  });
  const correlation = [...new Set([inReplyTo, ...references].filter((x): x is string => !!x))].map((id) => `email:${id}`);
  return { payload, correlation };
}

export async function handleMailgun(req: Request, endpointId: string): Promise<Response> {
  if (env().EMAIL_INTAKE !== "mailgun") return notEnabled();
  // The key an admin stored in the app, else the environment's.
  const verify = await mailgunVerifyKey(getDb() as never);
  if (!verify) return notEnabled();
  const key = verify.key;
  if (!isUuid(endpointId)) return unauthorized();
  const raw = await readRaw(req, MAX_BYTES);
  if (!raw.ok) return raw.res;
  let form: FormData;
  try {
    form = await new Response(new Uint8Array(raw.bytes), { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData();
  } catch {
    return unauthorized(); // Unsigned until proven otherwise: same answer as a bad signature
  }
  const sig = { timestamp: str(form, "timestamp"), token: str(form, "token"), signature: str(form, "signature") };
  if (!verifyMailgunSignature(sig, key)) return unauthorized();
  const ep = await one<EndpointRow>(getDb() as never, sql`
    SELECT * FROM inbound_endpoint WHERE id = ${endpointId} AND kind = 'mailbox' AND disabled_at IS NULL
      ${verify.workspaceId ? sql`AND workspace_id = ${verify.workspaceId}` : sql``}`);
  if (!ep) return unauthorized();
  const limited = overLimit(ep.id);
  if (limited) return limited;

  let parsed: ParsedEmail;
  const fallback = `mailgun.${sig.token}@${ep.id}`;
  try {
    const mime = str(form, "body-mime");
    parsed = mime !== null ? await parseEmail(Buffer.from(mime, "utf8"), ep.key, "mailgun", fallback) : fromFields(form, ep.key, fallback);
  } catch {
    return invalid("That message couldn't be read.");
  }
  try {
    const r = await receiveInbound({
      ...emailInput(ep.workspace_id, ep.id, ep.key, parsed),
      alsoInTx: (tx) => claimToken(tx, sig.token!, sig.timestamp!),
    });
    return accepted(r.status === "duplicate");
  } catch (e) {
    if (e instanceof TokenReplay) return rejectedNoRetry("replayed");
    return failed(e);
  }
}
