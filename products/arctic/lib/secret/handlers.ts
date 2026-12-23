import "server-only";
import { NextResponse } from "next/server";
import type { SessionCtx } from "../auth";
import { passkeyRpId } from "../deployment";
import { playgroundOn } from "../playground";
import {
  SECRET_ID,
  SECRET_MAX_BODY_BYTES,
  SECRET_MAX_MEETINGS,
  SECRET_MAX_PART_CHARS,
  SECRET_MAX_VAULT_BYTES,
  type PutSecretMeetingRequest,
  type SecretVaultResponse,
} from "./contract";
import {
  countSecretMeetings,
  deleteSecretMeeting,
  getSecretMeeting,
  getSecretVault,
  listSecretMeetings,
  putSecretMeeting,
  putSecretVault,
} from "./store";
import { isVaultRecord } from "./vault";

/**
 * The server checks only shape, size and ownership: it cannot open anything. Nothing here may log, publish,
 * record an activity entry or emit a suite event: any of those would be a trace of a meeting meant to leave
 * none.
 */

const PLAYGROUND = "Encrypted meetings are turned off on the playground.";
const NOT_FOUND = () => NextResponse.json({ error: "Not found" }, { status: 404 });
const BAD = (error: string, status = 400) => NextResponse.json({ error }, { status });
const noStore = { "Cache-Control": "no-store" };

async function readJson(req: Request, maxBytes: number): Promise<unknown | Response> {
  const text = await req.text().catch(() => null);
  if (text === null) return BAD("Couldn't read the request.");
  if (new TextEncoder().encode(text).length > maxBytes) return BAD("That is too large to save.", 413);
  try {
    return JSON.parse(text);
  } catch {
    return BAD("That isn't JSON.");
  }
}

const sealedShaped = (v: unknown): v is string =>
  typeof v === "string" && v.length > 16 && v.length <= SECRET_MAX_PART_CHARS && /^[A-Za-z0-9_-]+$/.test(v);

export async function getVaultRoute(ctx: SessionCtx): Promise<Response> {
  if (playgroundOn()) return BAD(PLAYGROUND, 403);
  const res: SecretVaultResponse = { vault: await getSecretVault(ctx.userId), userId: ctx.userId, rpId: passkeyRpId() };
  return NextResponse.json(res, { headers: noStore });
}

export async function putVaultRoute(ctx: SessionCtx, req: Request): Promise<Response> {
  if (playgroundOn()) return BAD(PLAYGROUND, 403);
  const body = await readJson(req, SECRET_MAX_VAULT_BYTES);
  if (body instanceof Response) return body;
  const vault = (body as { vault?: unknown })?.vault;
  if (!isVaultRecord(vault) || vault.passkeys.length === 0 || vault.passkeys.length > 20) return BAD("That isn't a vault.");
  await putSecretVault(ctx.userId, ctx.orgId, vault);
  return NextResponse.json({ ok: true });
}

export async function listMeetingsRoute(ctx: SessionCtx): Promise<Response> {
  if (playgroundOn()) return BAD(PLAYGROUND, 403);
  return NextResponse.json({ meetings: await listSecretMeetings(ctx.userId) }, { headers: noStore });
}

export async function getMeetingRoute(ctx: SessionCtx, id: string): Promise<Response> {
  if (playgroundOn()) return BAD(PLAYGROUND, 403);
  if (!SECRET_ID.test(id)) return NOT_FOUND();
  const meeting = await getSecretMeeting(ctx.userId, id);
  return meeting ? NextResponse.json({ meeting }, { headers: noStore }) : NOT_FOUND();
}

export async function putMeetingRoute(ctx: SessionCtx, req: Request, id: string): Promise<Response> {
  if (playgroundOn()) return BAD(PLAYGROUND, 403);
  if (!SECRET_ID.test(id)) return NOT_FOUND();
  const body = await readJson(req, SECRET_MAX_BODY_BYTES);
  if (body instanceof Response) return body;
  const { head, body: sealed } = (body ?? {}) as Partial<PutSecretMeetingRequest>;
  if (!sealedShaped(head) || !sealedShaped(sealed)) return BAD("That isn't a sealed meeting.");
  // Only for a new row: saving one that exists never fails for the cap.
  if (!(await getSecretMeeting(ctx.userId, id)) && (await countSecretMeetings(ctx.userId)) >= SECRET_MAX_MEETINGS) {
    return BAD(`You have ${SECRET_MAX_MEETINGS} encrypted meetings. Delete some before you start another.`, 409);
  }
  if (!(await getSecretVault(ctx.userId))) return BAD("Set up your encrypted meetings first.", 409);
  const saved = await putSecretMeeting(ctx.userId, ctx.orgId, id, head, sealed);
  if (saved === "taken") return NOT_FOUND();
  return NextResponse.json({ ok: true, updatedAt: saved.updatedAt });
}

export async function deleteMeetingRoute(ctx: SessionCtx, id: string): Promise<Response> {
  if (playgroundOn()) return BAD(PLAYGROUND, 403);
  if (!SECRET_ID.test(id)) return NOT_FOUND();
  return (await deleteSecretMeeting(ctx.userId, id)) ? NextResponse.json({ ok: true }) : NOT_FOUND();
}
